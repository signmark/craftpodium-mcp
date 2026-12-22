import type { z } from 'zod';
import type { csvDiffSchema } from '../schemas.js';

function readCsv(source: string, delimiter: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let closed = false;
  function endField() {
    row.push(field);
    field = '';
    closed = false;
  }
  function endRow() {
    if (row.length !== 1 || row[0] !== '') rows.push(row);
    row = [];
  }

  for (let index = source.startsWith('\ufeff') ? 1 : 0; index < source.length; index++) {
    const character = source[index];
    if (quoted) {
      if (character !== '"') field += character;
      else if (source[index + 1] === '"') {
        field += '"';
        index++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (character === delimiter) {
      endField();
    } else if (character === '\n' || character === '\r') {
      endField();
      endRow();
      if (character === '\r' && source[index + 1] === '\n') index++;
    } else if (character === '"' && !field && !closed) {
      quoted = true;
    } else {
      if (closed || character === '"') throw new Error('Malformed CSV quoting');
      field += character;
    }
  }
  if (quoted) throw new Error('Unclosed quoted CSV field');
  endField();
  endRow();
  const [header, ...data] = rows;
  if (!header || header.some(name => !name.trim()) || new Set(header).size !== header.length) {
    throw new Error('CSV needs unique, non-empty column names');
  }
  if (data.some(row => row.length !== header.length)) throw new Error('CSV row length does not match the header');
  return { header, data };
}

type CsvRow = Record<string, string>;

function rowDifference(source: CsvRow[], other: CsvRow[]): CsvRow[] {
  const counts = new Map<string, number>();
  for (const row of other) {
    const value = JSON.stringify(row);
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return source.filter(row => {
    const value = JSON.stringify(row);
    const count = counts.get(value) ?? 0;
    if (!count) return true;
    counts.set(value, count - 1);
    return false;
  });
}

function byKey(rows: CsvRow[], key: string): Map<string, CsvRow> {
  const result = new Map<string, CsvRow>();
  for (const row of rows) {
    const value = row[key];
    if (value === '' || result.has(value)) throw new Error('CSV key values must be non-empty and unique');
    result.set(value, row);
  }
  return result;
}

export function csvDiff(args: z.output<typeof csvDiffSchema>) {
  const before = readCsv(args.before, args.delimiter);
  const after = readCsv(args.after, args.delimiter);
  const columnIndex = new Map(after.header.map((name, index) => [name, index]));
  if (before.header.length !== after.header.length || before.header.some(column => !columnIndex.has(column))) {
    throw new Error('CSV files must have the same columns');
  }
  const header = before.header;
  const oldRows = before.data.map(row => Object.fromEntries(header.map((name, index) => [name, row[index]])));
  const newRows = after.data.map(row => Object.fromEntries(header.map(name => [name, row[columnIndex.get(name)!]])));
  if (!args.key) return { added: rowDifference(newRows, oldRows), removed: rowDifference(oldRows, newRows), changed: [] };

  if (!header.includes(args.key)) throw new Error('CSV key column is missing');
  const oldMap = byKey(oldRows, args.key);
  const newMap = byKey(newRows, args.key);
  const added = [];
  const changed = [];
  for (const [key, row] of newMap) {
    const previous = oldMap.get(key);
    if (!previous) added.push(row);
    else {
      const fields = header.filter(column => previous[column] !== row[column]);
      if (fields.length) changed.push({ key, before: previous, after: row, fields });
    }
  }
  const removed = [...oldMap].filter(([key]) => !newMap.has(key)).map(([, row]) => row);
  return { added, removed, changed };
}
