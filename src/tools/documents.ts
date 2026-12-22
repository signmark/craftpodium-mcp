import type { z } from 'zod';
import type { invoiceSchema, ndaSchema, paymentSchema } from '../schemas.js';
import { isoMod97, validateIban } from './identifiers.js';
import { formatMoney, parseCents, roundHalfUp } from './money.js';

const entities: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => entities[character]);
}

function escapeMarkdown(value: string): string {
  return escapeHtml(value).replace(/[\\`*_[\]{}()#+.!|]/g, '\\$&').replace(/\r?\n/g, ' ');
}

export function invoice(args: z.output<typeof invoiceSchema>) {
  const rows = args.lines.map(line => {
    const total = roundHalfUp(parseCents(line.qty) * parseCents(line.price), 100n);
    return { name: line.name, qty: String(line.qty), price: formatMoney(parseCents(line.price)), total };
  });
  const total = rows.reduce((sum, row) => sum + row.total, 0n);
  const parties = [['Seller', args.seller], ['Buyer', args.buyer]] as const;
  const htmlRows = rows.map(row =>
    `<tr><td>${escapeHtml(row.name)}</td><td>${escapeHtml(row.qty)}</td><td>${row.price}</td><td>${formatMoney(row.total)}</td></tr>`).join('\n');
  const htmlParties = parties.filter(([, value]) => value).map(([role, value]) => `<p>${role}: ${escapeHtml(value ?? '')}</p>`).join('\n');
  const markdownRows = rows.map(row => `| ${escapeMarkdown(row.name)} | ${escapeMarkdown(row.qty)} | ${row.price} | ${formatMoney(row.total)} |`);
  return {
    totalCents: String(total),
    json: {
      number: args.number, seller: args.seller, buyer: args.buyer, currency: args.currency,
      lines: rows.map(row => ({ ...row, total: formatMoney(row.total) })), total: formatMoney(total),
    },
    markdown: [
      `# Invoice ${escapeMarkdown(args.number)}`, '',
      ...parties.filter(([, value]) => value).map(([role, value]) => `${role}: ${escapeMarkdown(value ?? '')}`), '',
      '| Item | Quantity | Unit price | Total |', '| --- | ---: | ---: | ---: |', ...markdownRows, '',
      `Total: ${formatMoney(total)} ${args.currency}`,
    ].join('\n'),
    html: [
      `<h1>Invoice ${escapeHtml(args.number)}</h1>`, htmlParties,
      '<table><thead><tr><th>Item</th><th>Quantity</th><th>Unit price</th><th>Total</th></tr></thead><tbody>',
      htmlRows, '</tbody></table>',
      `<p><strong>Total: ${formatMoney(total)} ${escapeHtml(args.currency)}</strong></p>`,
    ].join('\n'),
  };
}

function ndaSections(args: z.output<typeof ndaSchema>): { title: string; sections: string[] } {
  const mutual = args.type === 'mutual';
  if (args.language === 'ru') {
    const term = typeof args.term === 'number' ? `${args.term} г.` : args.term ?? '[указать срок]';
    return {
      title: mutual ? 'Взаимное соглашение о конфиденциальности' : 'Одностороннее соглашение о конфиденциальности',
      sections: [
        `Стороны: ${args.partyA} и ${args.partyB}.`,
        mutual ? 'Каждая сторона соблюдает обязанности получателя для сведений, которые ей передала другая сторона.'
          : `${args.partyA} раскрывает сведения, а ${args.partyB} обязуется соблюдать их конфиденциальность.`,
        'Получатель использует конфиденциальные сведения для согласованной цели, ограничивает доступ сотрудниками и подрядчиками, которым сведения необходимы, и обязуется обеспечить соблюдение ими конфиденциальности.',
        'Обязанности не распространяются на общедоступные сведения, сведения, известные получателю ранее, или сведения, независимо разработанные либо законно полученные от третьего лица. При обязательном раскрытии получатель уведомляет раскрывающую сторону, если это разрешено.',
        `Срок конфиденциальности с даты раскрытия: ${term}. Применимое право: ${args.jurisdiction ?? '[указать юрисдикцию]'}.`,
        ...(args.penalty ? [`Договорная неустойка за нарушение: ${args.penalty}.`] : []),
        'По запросу получатель возвращает или удаляет конфиденциальные материалы, кроме копий, которые требуется хранить по закону.',
        'Подписи сторон: ____________________ / ____________________',
      ],
    };
  }
  const term = typeof args.term === 'number' ? `${args.term} ${args.term === 1 ? 'year' : 'years'}` : args.term ?? '[specify term]';
  return {
    title: mutual ? 'Mutual Non-Disclosure Agreement' : 'Unilateral Non-Disclosure Agreement',
    sections: [
      `Parties: ${args.partyA} and ${args.partyB}.`,
      mutual ? 'Each party acts as recipient for information it receives from the other party.'
        : `${args.partyA} is the disclosing party and ${args.partyB} is the recipient.`,
      'The recipient uses confidential information for the agreed purpose, restricts access to personnel and contractors who need it, and ensures they are bound by confidentiality obligations.',
      'The duties do not apply to public information, information already held by the recipient, independently developed information, or information lawfully received from a third party. For required disclosure, the recipient gives prior notice when legally permitted.',
      `Confidentiality term from disclosure: ${term}. Governing law: ${args.jurisdiction ?? '[specify jurisdiction]'}.`,
      ...(args.penalty ? [`Contractual penalty for breach: ${args.penalty}.`] : []),
      'On request, the recipient returns or deletes confidential material, subject to mandatory retention.',
      'Signatures: ____________________ / ____________________',
    ],
  };
}

export function nda(args: z.output<typeof ndaSchema>) {
  const { title, sections } = ndaSections(args);
  return {
    title,
    language: args.language,
    markdown: [`# ${title}`, ...sections.map(escapeMarkdown)].join('\n\n'),
    html: `<article lang="${args.language}"><h1>${title}</h1>\n${sections.map(section => `<p>${escapeHtml(section)}</p>`).join('\n')}</article>`,
  };
}

const eeaCountries = new Set(
  'AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IS IT LI LT LU LV MT NL NO PL PT RO SE SI SK'.split(' '),
);
const otherSepaCountries = new Set('AD AL CH GB GI MC MD ME MK RS SM VA'.split(' '));

export function paymentQr(args: z.output<typeof paymentSchema>) {
  const amount = args.amount === undefined ? 0n : parseCents(args.amount);
  if (args.scheme === 'sepa') {
    const iban = validateIban(args.account);
    if (!iban.valid) throw new Error('Invalid beneficiary IBAN');
    const country = iban.normalized.slice(0, 2);
    if (!eeaCountries.has(country) && !otherSepaCountries.has(country)) {
      throw new Error('Beneficiary IBAN is outside the SEPA scheme area');
    }
    if (!eeaCountries.has(country) && !args.bic) throw new Error('SWIFT BIC is required for a non-EEA beneficiary');
    if (amount > 99_999_999_999n) throw new Error('SEPA amount exceeds EUR 999999999.99');
    const rf = args.structuredReference?.replace(/\s/g, '').toUpperCase() ?? '';
    if (rf && (!/^RF\d{2}[A-Z0-9]{1,21}$/.test(rf) || isoMod97(rf.slice(4) + rf.slice(0, 4)) !== 1)) {
      throw new Error('Invalid ISO 11649 RF reference');
    }
    const lines = [
      'BCD', '002', '1', 'SCT', args.bic?.toUpperCase() ?? '', args.name, iban.normalized,
      amount ? 'EUR' + formatMoney(amount) : '', '', rf, args.reference ?? '',
    ];
    while (lines.at(-1) === '') lines.pop();
    const payload = lines.join('\n');
    if (Buffer.byteLength(payload, 'utf8') > 331) throw new Error('SEPA payload exceeds the 331-byte limit');
    return { payload };
  }

  if (amount > 999_999_999_999_999_999n) throw new Error('GOST sum exceeds 18 digits in kopecks');
  const fields = [
    `Name=${args.name}`,
    `PersonalAcc=${args.account}`,
    `BankName=${args.bankName}`,
    `BIC=${args.bic}`,
    `CorrespAcc=${args.correspAcc}`,
  ];
  if (args.payeeInn) fields.push(`PayeeINN=${args.payeeInn}`);
  if (args.kpp) fields.push(`KPP=${args.kpp}`);
  if (args.reference) fields.push(`Purpose=${args.reference}`);
  if (amount) fields.push(`Sum=${amount}`);
  const delimiter = ['|', ';', '^', '~', '#', '$', '%', '&', '*', '_', '+', '-', ':']
    .find(character => fields.every(field => !field.includes(character)));
  if (!delimiter) throw new Error('No unused GOST field separator is available');
  return { payload: ['ST00012', ...fields].join(delimiter) };
}
