import { z } from 'zod';

export const MAX_INPUT = 200_000;
const MAX_DEPTH = 32;
const MAX_NODES = 30_000;

export function assertInputBudget(value: unknown): void {
  const pending = [{ value, depth: 0 }];
  let bytes = 0;
  let nodes = 0;

  // Estimate the compact JSON size before serializing or traversing large/deep inputs in Zod.
  while (pending.length) {
    const item = pending.pop()!;
    const child = item.value;
    if (++nodes > MAX_NODES || item.depth > MAX_DEPTH) throw new Error('Input is too complex');
    if (typeof child === 'string') {
      if (child.length > MAX_INPUT) throw new Error('Input exceeds MAX_INPUT');
      if (child.includes('\u0000')) throw new Error('Input must not contain null bytes');
      bytes += Buffer.byteLength(JSON.stringify(child));
    } else if (child && typeof child === 'object') {
      const entries = Array.isArray(child)
        ? child.map((value: unknown) => ({ value, key: undefined }))
        : Object.entries(child).map(([key, value]) => ({ key, value }));
      if (entries.length + pending.length + nodes > MAX_NODES) throw new Error('Input is too complex');
      bytes += 2 + Math.max(0, entries.length - 1);
      for (const entry of entries) {
        if (entry.key !== undefined) {
          if (entry.key.length > MAX_INPUT) throw new Error('Input exceeds MAX_INPUT');
          if (entry.key.includes('\u0000')) throw new Error('Input must not contain null bytes');
          if (entry.key === '__proto__' || entry.key === 'constructor' || entry.key === 'prototype') {
            throw new Error('Forbidden object key');
          }
          bytes += Buffer.byteLength(JSON.stringify(entry.key)) + 1;
        }
        pending.push({ value: entry.value, depth: item.depth + 1 });
      }
    } else {
      bytes += JSON.stringify(child)?.length ?? 0;
    }
    if (bytes > MAX_INPUT) throw new Error('Input exceeds MAX_INPUT (200000 UTF-8 bytes)');
  }
}

export const decimalPattern = /^\d{1,15}(?:[.,]\d{1,2})?$/;
const decimal = z.union([
  z.string().regex(decimalPattern),
  z.number().finite().min(0).max(999_999_999_999).refine(value => decimalPattern.test(String(value))),
]);
const money = (description: string) => decimal.describe(description);
const label = (description: string, limit = 160) => z.string().trim().min(1).max(limit).describe(description);
const currency = z.string().regex(/^[A-Z]{3}$/).describe('Three-letter currency code, such as EUR');
const inputText = (description: string) => z.string().min(1).max(MAX_INPUT).describe(description);

const line = z.object({
  name: label('Line item name or SKU'),
  qty: money('Quantity with up to two decimal places'),
  unitPrice: money('Billed unit price'),
  lineTotal: money('Billed line total'),
  invoiceNo: label('Legacy per-record invoice number. Prefer invoiceNumbers for document-level duplicate detection').optional(),
}).strict();

export const auditSchema = z.object({
  lines: z.array(line).min(1).max(1_000).describe('Billed line items in one currency'),
  subtotal: money('Declared subtotal before tax'),
  tax: money('Declared tax'),
  taxRate: money('Optional tax rate in percent, applied to the declared subtotal').optional(),
  grandTotal: money('Declared total including tax'),
  currency: currency.optional(),
  priceList: z.record(
    z.string().min(1).max(160).refine(k => k.trim() === k && k.length > 0, 'Price list keys must not have leading or trailing whitespace'),
    money('Contracted unit price'),
  ).optional()
    .describe('Contract rates indexed by exact item name or SKU'),
  invoiceNumbers: z.array(z.union([
    label('Invoice number'),
    z.object({
      number: label('Invoice number'),
      grandTotal: money('Billed amount for this document'),
    }).strict(),
  ])).max(1_000).optional().describe('One entry per invoice to check for repeated document numbers'),
}).strict();

export const ibanSchema = z.object({ iban: label('IBAN, with optional spaces', 80) }).strict();
export const taxSchema = z.object({
  value: label('Russian identifier or EU VAT number', 40),
  country: z.string().regex(/^[A-Za-z]{2}$/).default('RU').describe('Country code such as RU, DE or EL'),
}).strict();

export const vatSchema = z.object({
  amount: money('Unit selling price before or after VAT, depending on mode'),
  rate: money('VAT rate in percent, such as 22'),
  mode: z.enum(['inclusive', 'exclusive']).describe('Whether amount includes VAT'),
  cost: money('Variable unit cost before VAT').optional(),
  fixedCosts: money('Fixed costs for break-even calculation').optional(),
}).strict();

export const invoiceSchema = z.object({
  number: label('Invoice number'),
  seller: label('Seller name', 300).optional(),
  buyer: label('Buyer name', 300).optional(),
  lines: z.array(z.object({
    name: label('Item description', 500),
    qty: money('Quantity'),
    price: money('Unit price before tax'),
  }).strict()).min(1).max(1_000).describe('Invoice items'),
  currency,
}).strict();

export const ndaSchema = z.object({
  partyA: label('First party, and discloser for a unilateral agreement', 300),
  partyB: label('Second party, and recipient for a unilateral agreement', 300),
  type: z.enum(['mutual', 'unilateral']).default('mutual').describe('Which parties owe confidentiality duties'),
  language: z.enum(['en', 'ru']).default('en').describe('Document language'),
  jurisdiction: label('Name of the selected governing jurisdiction').optional(),
  term: z.union([z.number().int().min(1).max(100), label('Written confidentiality term')]).optional()
    .describe('Confidentiality duration as whole years or text'),
  penalty: label('Optional contractual penalty with amount and currency', 250).optional(),
}).strict();

const singleLine = (description: string, limit: number) =>
  label(description, limit).regex(/^[^\x00-\x1f\x7f]+$/u);

export const paymentSchema = z.object({
  scheme: z.enum(['sepa', 'ru']).describe('EPC SEPA or Russian GOST payment payload'),
  name: singleLine('Payee name, at most 70 characters for SEPA', 160),
  account: label('SEPA IBAN or 20-digit Russian account', 80),
  amount: money('Payment amount in major currency units').optional(),
  currency: z.enum(['EUR', 'RUB']).optional().describe('Must match the payment scheme'),
  bic: label('SWIFT BIC for SEPA, or nine-digit BIC for GOST', 11).optional(),
  bankName: singleLine('Payee bank name, required for GOST', 45).optional(),
  correspAcc: z.string().regex(/^\d{20}$/).optional().describe('Correspondent account, required for GOST'),
  reference: singleLine('Unstructured payment reference or GOST purpose', 140).optional(),
  structuredReference: singleLine('Optional ISO 11649 RF reference for SEPA', 25).optional(),
  payeeInn: z.string().regex(/^(?:\d{10}|\d{12})$/).optional().describe('Optional Russian payee INN'),
  kpp: z.string().regex(/^\d{9}$/).optional().describe('Optional Russian KPP'),
}).strict().superRefine((args, context) => {
  const reject = (path: string, message: string) =>
    context.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
  if (args.scheme === 'sepa') {
    if (args.currency && args.currency !== 'EUR') reject('currency', 'SEPA requires EUR');
    if (args.name.length > 70) reject('name', 'SEPA payee name must be at most 70 characters');
    if (args.bic && !/^[A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?$/i.test(args.bic)) reject('bic', 'Invalid SWIFT BIC');
    if (args.reference && args.structuredReference) reject('reference', 'Use either an unstructured or a structured reference');
    for (const field of ['bankName', 'correspAcc', 'payeeInn', 'kpp'] as const) {
      if (args[field]) reject(field, 'This field applies to GOST only');
    }
  } else {
    if (args.currency && args.currency !== 'RUB') reject('currency', 'GOST requires RUB');
    if (!/^\d{20}$/.test(args.account)) reject('account', 'Use a 20-digit account');
    if (!args.bankName) reject('bankName', 'Bank name is required');
    if (!args.bic || !/^\d{9}$/.test(args.bic)) reject('bic', 'A nine-digit BIC is required');
    if (!args.correspAcc) reject('correspAcc', 'Correspondent account is required');
    if (args.structuredReference) reject('structuredReference', 'This field applies to SEPA only');
  }
});

export const cronSchema = z.object({
  cron: label('Five-field UTC expression: minute hour day-of-month month day-of-week', 160),
  count: z.number().int().min(1).max(100).default(5).describe('Maximum number of upcoming occurrences'),
  from: z.string().datetime({ offset: true }).optional().describe('Exclusive ISO 8601 start instant with timezone'),
}).strict();

export const jsonTypesSchema = z.object({
  json: inputText('JSON sample value used to infer TypeScript types'),
  name: z.string().regex(/^[A-Za-z_$][\w$]*$/).max(80).default('Root').describe('Name of the exported TypeScript declaration'),
}).strict();

export const csvDiffSchema = z.object({
  before: inputText('Original CSV, including header'),
  after: inputText('Updated CSV, including header'),
  key: label('Unique column to match rows for changed-cell reporting', 200).optional(),
  delimiter: z.enum([',', ';', '\t']).default(',').describe('CSV field separator'),
}).strict();

export const utmSchema = z.object({
  url: label('Absolute HTTP or HTTPS URL', 4_096),
  params: z.record(
    z.string().min(1).max(100).regex(/^[^\x00-\x1f\x7f]+$/u),
    z.union([z.string().max(800).regex(/^[^\x00-\x1f\x7f]*$/u), z.number().finite(), z.boolean()]),
  ).refine(obj => Object.keys(obj).length <= 200, 'Too many UTM parameters')
    .default({}).describe('Campaign parameters, such as utm_source and utm_campaign'),
}).strict();

const hex = (description: string) => z.string().regex(/^#(?:[\da-f]{3}|[\da-f]{6})$/i).describe(description);
export const contrastSchema = z.object({
  foreground: hex('Foreground color in #RGB or #RRGGBB'),
  background: hex('Background color in #RGB or #RRGGBB'),
}).strict();

export const clipsCreateSchema = z.object({
  youtubeUrl: z.string().min(10).max(500).describe('Public YouTube video URL (youtube.com or youtu.be).'),
  clipCount: z.number().int().min(1).max(10).optional().describe('Optional target number of clips (1-10).'),
  language: z.enum(['en', 'ru']).optional().describe('Optional language hint for captions (en or ru).'),
}).strict();

export const clipsJobStatusSchema = z.object({
  jobId: z.string().regex(/^[a-zA-Z0-9_-]{8,64}$/).describe('Clip job identifier returned by clips_create_job.'),
  token: z.string().min(1).max(256).regex(/^[^\x00-\x1f\x7f]+$/u).optional().describe('Optional job access token if required by the backend.'),
}).strict();
