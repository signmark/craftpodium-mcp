export const MAX_INPUT = 200_000;
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function parseCents(v) { const s = String(v ?? '').trim().replace(',', '.'); if (!/^\d+(?:\.\d{1,2})?$/.test(s))
    throw new Error(`Invalid decimal: ${s}`); const [a, b = ''] = s.split('.'); return BigInt(a) * 100n + BigInt((b + '00').slice(0, 2)); }
export const money = (n) => `${n / 100n}.${String(n % 100n).padStart(2, '0')}`;
export function roundHalfUp(n, d) { return (n * 2n + d) / (d * 2n); }
export function mod97(s) { let r = 0; for (const c of s) {
    r = (r * 10 + Number(c)) % 97;
} return r; }
export function validateIban(raw) { const iban = raw.replace(/\s/g, '').toUpperCase(); const rearr = (iban.slice(4) + iban.slice(0, 4)).replace(/[A-Z]/g, c => String(c.charCodeAt(0) - 55)); return { valid: /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban) && mod97(rearr) === 1, normalized: iban, formatted: iban.replace(/(.{4})/g, '$1 ').trim() }; }
const check = (digits, w, expected) => { const sum = digits.split('').reduce((s, c, i) => s + Number(c) * w[i], 0); return sum % 11 % 10 === Number(expected); };
export function validateTaxId(value, country = 'RU') { const v = value.replace(/\s/g, '').toUpperCase(); if (country !== 'RU')
    return { valid: /^[A-Z]{2}[A-Z0-9]{8,12}$/.test(v), kind: 'EU_VAT', normalized: v }; const d = v.replace(/\D/g, ''); let valid = false, kind = 'unknown'; if (d.length === 10) {
    valid = check(d.slice(0, 9), [2, 4, 10, 3, 5, 9, 4, 6, 8], d[9]);
    kind = 'INN';
}
else if (d.length === 12) {
    valid = check(d.slice(0, 10), [7, 2, 4, 10, 3, 5, 9, 4, 6, 8], d[10]) && check(d.slice(0, 11), [3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8], d[11]);
    kind = 'INN';
}
else if (d.length === 13) {
    valid = BigInt(d.slice(0, 12)) % 11n % 10n === BigInt(d[12]);
    kind = 'OGRN';
}
else if (d.length === 15) {
    valid = BigInt(d.slice(0, 14)) % 13n % 10n === BigInt(d[14]);
    kind = 'OGRNIP';
}
else if (d.length === 9) {
    valid = /^\d{9}$/.test(d);
    kind = 'KPP';
} return { valid, kind, normalized: d }; }
export function auditInvoice(a) { const issues = []; let subtotal = 0n; const seen = new Set(); const numbers = []; const rows = a.lines.map((l, i) => { const expected = roundHalfUp(parseCents(l.qty) * parseCents(l.unitPrice), 100n); const actual = parseCents(l.lineTotal); subtotal += actual; if (expected !== actual)
    issues.push({ type: 'line_total', index: i, expected: money(expected), actual: money(actual) }); if (l.name && seen.has(l.name))
    issues.push({ type: 'duplicate_line', index: i, name: l.name }); if (l.name)
    seen.add(l.name); if (l.invoiceNo)
    numbers.push(l.invoiceNo); const listed = a.priceList?.[l.name]; if (listed !== undefined) {
    const rate = parseCents(l.unitPrice) - parseCents(listed);
    if (rate !== 0n)
        issues.push({ type: 'rate_variance', index: i, expected: money(parseCents(listed)), actual: money(parseCents(l.unitPrice)), overcharge: money(rate * parseCents(l.qty) / 100n) });
} return { index: i, expected: money(expected), actual: money(actual) }; }); numbers.forEach((n, i) => { if (numbers.indexOf(n) !== i)
    issues.push({ type: 'duplicate_invoice_number', invoiceNo: n }); }); const tax = parseCents(a.tax); const grand = parseCents(a.grandTotal); if (subtotal !== parseCents(a.subtotal))
    issues.push({ type: 'subtotal', expected: money(subtotal), actual: a.subtotal }); if (subtotal + tax !== grand)
    issues.push({ type: 'grand_total', expected: money(subtotal + tax), actual: a.grandTotal }); return { rows, issues, totalDiscrepancy: money(issues.reduce((s, i) => s + ('overcharge' in i ? parseCents(i.overcharge) : 0n), 0n)), subtotal: money(subtotal), grandTotal: money(grand) }; }
export function vatMargin(a) { const rate = parseCents(a.rate), amount = parseCents(a.amount), cost = parseCents(a.cost || '0'); const base = a.mode === 'inclusive' ? roundHalfUp(amount * 10000n, 10000n + rate) : amount; const vat = a.mode === 'inclusive' ? amount - base : roundHalfUp(base * rate, 10000n); const profit = base - cost; const marginPercent = base ? Number(profit * 10000n / base) / 100 : 0; const markupPercent = cost ? Number(profit * 10000n / cost) / 100 : 0; const fixed = parseCents(a.fixedCosts || '0'); return { base: money(base), vat: money(vat), gross: money(base + vat), profit: money(profit), marginPercent, markupPercent, breakEvenUnits: cost ? Math.ceil(Number(fixed) / Number(profit || 1n)) : null }; }
export function invoice(a) { let total = 0n; const rows = a.lines.map((l) => { const x = parseCents(l.qty) * parseCents(l.price) / 100n; total += x; return `<tr><td>${esc(l.name)}</td><td>${esc(l.qty)}</td><td>${esc(l.price)}</td><td>${money(x)}</td></tr>`; }).join(''); return { totalCents: total.toString(), json: { number: a.number, total: money(total) }, markdown: `# Invoice ${a.number}\n\nTotal ${money(total)} ${a.currency}`, html: `<h1>Invoice ${esc(a.number)}</h1><table>${rows}</table><strong>${money(total)} ${esc(a.currency)}</strong>` }; }
export function nda(a) { return { title: `${a.type === 'unilateral' ? 'Unilateral' : 'Mutual'} NDA`, html: `<h1>${esc(a.type)} NDA</h1><p>${esc(a.partyA)} — ${esc(a.partyB)}</p>` }; }
export function paymentQr(a) { if (a.scheme === 'sepa')
    return { payload: ['BCD', '002', '1', 'SCT', a.bic || '', a.name, a.account, a.amount, a.currency, a.reference || ''].join('\n') }; return { payload: `ST00012|Name=${a.name}|PersonalAcc=${a.account}|BankName=${a.bankName || ''}|BIC=${a.bic || ''}|CorrespAcc=${a.correspAcc || ''}` }; }
function cronMatch(v, n) { return v === '*' || v.split(',').some(x => x.startsWith('*/') ? n % Number(x.slice(2)) === 0 : x.includes('-') ? n >= Number(x.split('-')[0]) && n <= Number(x.split('-')[1]) : Number(x) === n); }
export function cron(a) { const p = a.cron.trim().split(/\s+/); if (p.length !== 5)
    throw new Error('cron must have five fields'); const out = []; let d = new Date(); d.setUTCSeconds(0, 0); d.setUTCMinutes(d.getUTCMinutes() + 1); for (let guard = 0; out.length < a.count && guard < 600000; guard++, d.setUTCMinutes(d.getUTCMinutes() + 1)) {
    if (cronMatch(p[0], d.getUTCHours()) && cronMatch(p[1], d.getUTCMinutes()) && cronMatch(p[2], d.getUTCDate()) && cronMatch(p[3], d.getUTCMonth() + 1) && cronMatch(p[4], d.getUTCDay()))
        out.push(d.toISOString());
} return { description: `UTC cron ${a.cron}`, next: out }; }
function tsType(v, name, defs) { if (v === null)
    return 'null'; if (Array.isArray(v)) {
    const types = [...new Set(v.map(x => tsType(x, name + 'Item', defs)))];
    return `(${types.join(' | ')})[]`;
} if (typeof v === 'object') {
    const child = `${name}Nested`;
    defs.push(`export interface ${child} {\n${Object.entries(v).map(([k, x]) => `  ${k}: ${tsType(x, child + k[0].toUpperCase() + k.slice(1), defs)};`).join('\n')}\n}`);
    return child;
} return typeof v; }
export function jsonTypes(a) { const o = JSON.parse(a.json), defs = []; const body = Object.entries(o).map(([k, v]) => `  ${k}: ${tsType(v, a.name + k[0].toUpperCase() + k.slice(1), defs)};`).join('\n'); return { typescript: [`export interface ${a.name} {${body}\n}`, ...defs].join('\n\n') }; }
export function csvDiff(a) { const b = a.before.trim().split(/\r?\n/), n = a.after.trim().split(/\r?\n/); return { added: n.filter((x) => !b.includes(x)), removed: b.filter((x) => !n.includes(x)), changed: [] }; }
export function utm(a) { const u = new URL(a.url); if (!['http:', 'https:'].includes(u.protocol))
    throw new Error('only http(s) URLs'); Object.entries(a.params || {}).forEach(([k, v]) => u.searchParams.set(k, String(v))); return { url: u.toString() }; }
export function contrast(a) { const lum = (x) => { const c = x.match(/^#([0-9a-f]{6})$/i); if (!c)
    throw new Error('hex required'); return [0, 2, 4].map(i => parseInt(c[1].slice(i, i + 2), 16) / 255).map(v => v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((s, v, i) => s + [.2126, .7152, .0722][i] * v, 0); }; const x = lum(a.foreground), y = lum(a.background), ratio = (Math.max(x, y) + .05) / (Math.min(x, y) + .05); return { ratio: Number(ratio.toFixed(2)), AA: ratio >= 4.5, AAA: ratio >= 7 }; }
