const ibanLengths: Readonly<Record<string, number>> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22,
  BR: 29, BY: 28, CH: 21, CR: 22, CY: 28, CZ: 24, DE: 22, DK: 18, DO: 28,
  EE: 20, EG: 29, ES: 24, FI: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23,
  GL: 18, GR: 27, GT: 28, HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26,
  IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20, LU: 20,
  LV: 21, LY: 25, MC: 27, MD: 24, ME: 22, MK: 19, MR: 27, MT: 31, MU: 30,
  NL: 18, NO: 15, OM: 23, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24,
  RS: 22, SA: 24, SC: 31, SD: 18, SE: 24, SI: 19, SK: 24, SM: 27, ST: 25,
  SV: 28, TL: 23, TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20,
};

export function isoMod97(value: string): number {
  let remainder = 0;
  for (const character of value) {
    const code = character.charCodeAt(0);
    remainder = code >= 65
      ? (remainder * 100 + code - 55) % 97
      : (remainder * 10 + code - 48) % 97;
  }
  return remainder;
}

export function validateIban(raw: string) {
  const iban = raw.replace(/\s/gu, '').toUpperCase();
  const country = iban.slice(0, 2);
  const knownLength = ibanLengths[country];
  const valid = /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban) &&
    (knownLength === undefined || iban.length === knownLength) &&
    isoMod97(iban.slice(4) + iban.slice(0, 4)) === 1;
  return { valid, normalized: iban, formatted: iban.replace(/(.{4})(?=.)/g, '$1 ') };
}

const inn10Weights = [2, 4, 10, 3, 5, 9, 4, 6, 8];
const inn12FirstWeights = [7, 2, 4, 10, 3, 5, 9, 4, 6, 8];
const inn12SecondWeights = [3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8];

function weightedCheck(digits: string, weights: readonly number[]) {
  const sum = weights.reduce((sum, weight, index) => sum + Number(digits[index]) * weight, 0);
  return sum % 11 % 10 === Number(digits[weights.length]);
}

const vatFormats: Readonly<Record<string, RegExp>> = {
  AT: /^U\d{8}$/, BE: /^[01]\d{9}$/, BG: /^\d{9,10}$/, CY: /^\d{8}[A-Z]$/,
  CZ: /^\d{8,10}$/, DE: /^\d{9}$/, DK: /^\d{8}$/, EE: /^\d{9}$/, EL: /^\d{9}$/,
  ES: /^(?:\d{8}[A-Z]|[A-Z]\d{7}[A-Z\d])$/, FI: /^\d{8}$/, FR: /^[A-HJ-NP-Z\d]{2}\d{9}$/,
  HR: /^\d{11}$/, HU: /^\d{8}$/, IE: /^(?:\d{7}[A-W][AH]?|\d[A-Z+*]\d{5}[A-W])$/,
  IT: /^\d{11}$/, LT: /^(?:\d{9}|\d{12})$/, LU: /^\d{8}$/, LV: /^\d{11}$/,
  MT: /^\d{8}$/, NL: /^\d{9}B\d{2}$/, PL: /^\d{10}$/, PT: /^\d{9}$/, RO: /^\d{2,10}$/,
  SE: /^\d{10}01$/, SI: /^\d{8}$/, SK: /^\d{10}$/, XI: /^(?:\d{9}|\d{12}|(?:GD|HA)\d{3})$/,
};

export function validateTaxId(value: string, country = 'RU') {
  const normalized = value.replace(/\s/gu, '').toUpperCase();
  const code = country.toUpperCase() === 'GR' ? 'EL' : country.toUpperCase();
  if (code !== 'RU') {
    const hasPrefix = /^[A-Z]{2}/.test(normalized);
    const vat = hasPrefix ? normalized.slice(2) : normalized;
    const valid = (!hasPrefix || normalized.startsWith(code)) && (vatFormats[code]?.test(vat) ?? false);
    return { valid, kind: 'EU_VAT', normalized: hasPrefix ? normalized : code + vat };
  }

  let kind = 'unknown';
  let valid = false;
  if (/^\d{10}$/.test(normalized)) {
    kind = 'INN';
    valid = weightedCheck(normalized, inn10Weights);
  } else if (/^\d{12}$/.test(normalized)) {
    kind = 'INN';
    valid = weightedCheck(normalized, inn12FirstWeights) && weightedCheck(normalized, inn12SecondWeights);
  } else if (/^\d{13}$/.test(normalized)) {
    kind = 'OGRN';
    valid = /^[15]/.test(normalized) && BigInt(normalized.slice(0, 12)) % 11n % 10n === BigInt(normalized[12]);
  } else if (/^\d{15}$/.test(normalized)) {
    kind = 'OGRNIP';
    valid = normalized.startsWith('3') && BigInt(normalized.slice(0, 14)) % 13n % 10n === BigInt(normalized[14]);
  } else if (/^\d{4}[\dA-Z]{2}\d{3}$/.test(normalized)) {
    kind = 'KPP';
    valid = !normalized.startsWith('0000') && !normalized.endsWith('000');
  }
  return { valid: valid && !/^0+$/.test(normalized), kind, normalized };
}
