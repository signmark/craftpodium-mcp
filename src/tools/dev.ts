import type { z } from 'zod';
import { assertInputBudget, type contrastSchema, type cronSchema, type jsonTypesSchema, type utmSchema } from '../schemas.js';

type CronField = { values: number[]; wildcard: boolean };

function cronField(raw: string, min: number, max: number, label: string): CronField {
  const values = new Set<number>();
  for (const expression of raw.split(',')) {
    const match = /^(\*|\d{1,2}|\d{1,2}-\d{1,2})(?:\/(\d{1,2}))?$/.exec(expression);
    if (!match) throw new Error(`Invalid cron ${label} field`);
    const [, range, rawStep] = match;
    const step = rawStep === undefined ? 1 : Number(rawStep);
    const [rangeStart, rangeEnd] = range.split('-').map(Number);
    const start = range === '*' ? min : rangeStart;
    const end = range === '*' || (rangeEnd === undefined && rawStep) ? max : rangeEnd ?? start;
    if (start < min || end > max || start > end || step < 1 || step > max - min + 1) {
      throw new Error(`Out-of-range cron ${label} field`);
    }
    for (let value = start; value <= end; value += step) values.add(value);
  }
  return { values: [...values].sort((a, b) => a - b), wildcard: raw.startsWith('*') };
}

export function cron(args: z.output<typeof cronSchema>) {
  const fields = args.cron.trim().split(/\s+/);
  if (fields.length !== 5) throw new Error('Cron must have five fields');
  const minutes = cronField(fields[0], 0, 59, 'minute');
  const hours = cronField(fields[1], 0, 23, 'hour');
  const days = cronField(fields[2], 1, 31, 'day-of-month');
  const months = cronField(fields[3], 1, 12, 'month');
  const weekdays = cronField(fields[4], 0, 7, 'day-of-week');
  const start = args.from ? new Date(args.from) : new Date();
  if (Number.isNaN(start.getTime())) throw new Error('Invalid from timestamp');
  const day = new Date(start);
  day.setUTCHours(0, 0, 0, 0);
  const next: string[] = [];
  const minuteMs = 60_000;

  // Iterate eligible days directly to handle sparse dates without millions of minute checks.
  for (let daysAhead = 0; daysAhead < 8 * 366 && next.length < args.count; daysAhead++, day.setUTCDate(day.getUTCDate() + 1)) {
    if (!months.values.includes(day.getUTCMonth() + 1)) continue;
    const monthDay = days.values.includes(day.getUTCDate());
    const weekDay = weekdays.values.includes(day.getUTCDay()) ||
      (day.getUTCDay() === 0 && weekdays.values.includes(7));
    const matchesDay = days.wildcard || weekdays.wildcard ? monthDay && weekDay : monthDay || weekDay;
    if (!matchesDay) continue;
    for (const hour of hours.values) {
      for (const minute of minutes.values) {
        const time = new Date(day.getTime() + (hour * 60 + minute) * minuteMs);
        if (time > start) next.push(time.toISOString());
        if (next.length === args.count) break;
      }
      if (next.length === args.count) break;
    }
  }
  return { description: `UTC cron ${args.cron}`, next };
}

const reservedTypes = new Set([
  'abstract', 'any', 'as', 'asserts', 'await', 'bigint', 'boolean', 'break', 'case', 'catch', 'class',
  'const', 'constructor', 'continue', 'debugger', 'declare', 'default', 'delete', 'do', 'else', 'enum',
  'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'implements', 'import', 'in',
  'infer', 'instanceof', 'interface', 'let', 'module', 'namespace', 'never', 'new', 'null', 'number',
  'object', 'package', 'private', 'protected', 'public', 'return', 'static', 'string', 'super',
  'switch', 'symbol', 'this', 'throw', 'true', 'try', 'type', 'typeof', 'undefined', 'unique',
  'unknown', 'var', 'void', 'while', 'with', 'yield', '__proto__', 'prototype',
]);

function inferType(value: unknown, indent: string): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    if (!value.length) return 'unknown[]';
    const types = [...new Set(value.map(entry => inferType(entry, indent)))];
    return types.length === 1 ? `(${types[0]})[]` : `(${types.join(' | ')})[]`;
  }
  if (typeof value === 'object') {
    const childIndent = indent + '  ';
    const fields = Object.entries(value).map(([key, child]) =>
      `${childIndent}${JSON.stringify(key)}: ${inferType(child, childIndent)};`);
    return fields.length ? `{\n${fields.join('\n')}\n${indent}}` : '{}';
  }
  return typeof value;
}

export function jsonTypes(args: z.output<typeof jsonTypesSchema>) {
  if (reservedTypes.has(args.name)) throw new Error('Use a TypeScript identifier other than a reserved word');
  let sample: unknown;
  try {
    sample = JSON.parse(args.json);
  } catch {
    throw new Error('Invalid JSON sample');
  }
  assertInputBudget(sample);
  const type = inferType(sample, '');
  return {
    typescript: sample && typeof sample === 'object' && !Array.isArray(sample)
      ? `export interface ${args.name} ${type}\n`
      : `export type ${args.name} = ${type};\n`,
  };
}

export function utm(args: z.output<typeof utmSchema>) {
  let url: URL;
  try {
    url = new URL(args.url);
  } catch {
    throw new Error('Use an absolute HTTP or HTTPS URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Use an HTTP or HTTPS URL');
  if (url.username || url.password) throw new Error('URLs with embedded credentials are not supported');
  for (const [key, value] of Object.entries(args.params)) url.searchParams.set(key, String(value));
  return { url: url.toString() };
}

function luminance(color: string) {
  const hex = color.slice(1);
  const expanded = hex.length === 3 ? [...hex].map(digit => digit + digit).join('') : hex;
  const weights = [0.2126, 0.7152, 0.0722];
  return weights.reduce((sum, weight, index) => {
    const channel = Number.parseInt(expanded.slice(index * 2, index * 2 + 2), 16) / 255;
    const linear = channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    return sum + weight * linear;
  }, 0);
}

export function contrast(args: z.output<typeof contrastSchema>) {
  const foreground = luminance(args.foreground);
  const background = luminance(args.background);
  const ratio = (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
  return {
    ratio: Number(ratio.toFixed(2)),
    AA: ratio >= 4.5,
    AAA: ratio >= 7,
    largeTextAA: ratio >= 3,
    largeTextAAA: ratio >= 4.5,
  };
}
