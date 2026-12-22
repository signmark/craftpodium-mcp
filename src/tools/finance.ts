import type { z } from 'zod';
import type { auditSchema, vatSchema } from '../schemas.js';
import { formatMoney, parseCents, roundHalfUp } from './money.js';

type IssueType = 'line_total' | 'subtotal' | 'tax' | 'grand_total' |
  'duplicate_line' | 'duplicate_invoice_number' | 'rate_variance';
type IssueContext = { index?: number; name?: string; invoiceNo?: string; overcharge?: string; unitDelta?: string };
type Issue = IssueContext & { type: IssueType; expected: string | null; actual: string | null; delta: string | null };
type Bucket = { count: number; subtotal: bigint };

export function auditInvoice(args: z.output<typeof auditSchema>) {
  const issues: Issue[] = [];
  const buckets = new Map<IssueType, Bucket>();
  const seenLines = new Set<string>();
  const seenInvoices = new Set<string>();
  let billedSubtotal = 0n;
  let totalDiscrepancy = 0n;

  function addIssue(type: IssueType, expected: bigint | null, actual: bigint | null, context: IssueContext = {}) {
    const delta = expected === null || actual === null ? null : actual - expected;
    const magnitude = delta === null ? 0n : delta < 0n ? -delta : delta;
    const bucket = buckets.get(type) ?? { count: 0, subtotal: 0n };
    buckets.set(type, { count: bucket.count + 1, subtotal: bucket.subtotal + magnitude });
    totalDiscrepancy += magnitude;
    issues.push({
      type, ...context,
      expected: expected === null ? null : formatMoney(expected),
      actual: actual === null ? null : formatMoney(actual),
      delta: delta === null ? null : formatMoney(delta),
    });
  }

  function checkNumber(invoiceNo: string, amount: bigint | null, index?: number) {
    const normalized = invoiceNo.trim().toUpperCase();
    if (seenInvoices.has(normalized)) {
      addIssue('duplicate_invoice_number', amount === null ? null : 0n, amount, { index, invoiceNo });
    }
    seenInvoices.add(normalized);
  }

  const rows = args.lines.map((line, index) => {
    const qty = parseCents(line.qty);
    const rate = parseCents(line.unitPrice);
    const expected = roundHalfUp(qty * rate, 100n);
    const actual = parseCents(line.lineTotal);
    billedSubtotal += actual;
    if (expected !== actual) addIssue('line_total', expected, actual, { index, name: line.name });

    const fingerprint = JSON.stringify([line.name.trim().toLowerCase(), String(qty), String(rate), String(actual)]);
    if (seenLines.has(fingerprint)) addIssue('duplicate_line', 0n, actual, { index, name: line.name });
    seenLines.add(fingerprint);

    if (!args.invoiceNumbers && line.invoiceNo) checkNumber(line.invoiceNo, actual, index);
    if (args.priceList && Object.hasOwn(args.priceList, line.name)) {
      const contractedRate = parseCents(args.priceList[line.name]);
      if (contractedRate !== rate) {
        const contractedTotal = roundHalfUp(qty * contractedRate, 100n);
        const delta = expected - contractedTotal;
        addIssue('rate_variance', contractedTotal, expected, {
          index, name: line.name, unitDelta: formatMoney(rate - contractedRate),
          overcharge: formatMoney(delta > 0n ? delta : 0n),
        });
      }
    }
    return { index, expected: formatMoney(expected), actual: formatMoney(actual) };
  });

  args.invoiceNumbers?.forEach((invoice, index) => {
    if (typeof invoice === 'string') checkNumber(invoice, null, index);
    else checkNumber(invoice.number, parseCents(invoice.grandTotal), index);
  });

  const declaredSubtotal = parseCents(args.subtotal);
  const declaredTax = parseCents(args.tax);
  const grandTotal = parseCents(args.grandTotal);
  if (billedSubtotal !== declaredSubtotal) addIssue('subtotal', billedSubtotal, declaredSubtotal);
  if (args.taxRate !== undefined) {
    const expectedTax = roundHalfUp(declaredSubtotal * parseCents(args.taxRate), 10_000n);
    if (expectedTax !== declaredTax) addIssue('tax', expectedTax, declaredTax);
  }
  const expectedGrand = declaredSubtotal + declaredTax;
  if (expectedGrand !== grandTotal) addIssue('grand_total', expectedGrand, grandTotal);

  return {
    rows, issues, currency: args.currency, subtotal: formatMoney(billedSubtotal), grandTotal: formatMoney(grandTotal),
    totalDiscrepancy: formatMoney(totalDiscrepancy),
    breakdown: Object.fromEntries([...buckets].map(([type, bucket]) => [
      type, { count: bucket.count, total: formatMoney(bucket.subtotal) },
    ])),
  };
}

export function vatMargin(args: z.output<typeof vatSchema>) {
  const rate = parseCents(args.rate);
  const amount = parseCents(args.amount);
  const cost = parseCents(args.cost ?? '0');
  const fixedCosts = parseCents(args.fixedCosts ?? '0');
  const inclusive = args.mode === 'inclusive';
  const base = inclusive ? roundHalfUp(amount * 10_000n, 10_000n + rate) : amount;
  const vat = inclusive ? amount - base : roundHalfUp(base * rate, 10_000n);
  const profit = base - cost;
  const units = profit > 0n ? (fixedCosts + profit - 1n) / profit : null;
  const toPercent = (amount: bigint) => Number(roundHalfUp(profit * 10_000n, amount)) / 100;
  return {
    base: formatMoney(base), vat: formatMoney(vat), gross: formatMoney(base + vat), profit: formatMoney(profit),
    marginPercent: base ? toPercent(base) : 0,
    markupPercent: cost ? toPercent(cost) : 0,
    breakEvenUnits: units === null ? null : units <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(units) : String(units),
  };
}
