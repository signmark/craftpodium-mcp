import { decimalPattern } from '../schemas.js';

export function parseCents(value: unknown): bigint {
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error('Invalid decimal');
  const decimal = String(value).trim();
  if (!decimalPattern.test(decimal) || (typeof value === 'number' && value > 999_999_999_999)) {
    throw new Error('Use a non-negative decimal with up to two fractional digits');
  }
  const [whole, fraction = ''] = decimal.split(/[.,]/);
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}

export function formatMoney(cents: bigint): string {
  const absolute = cents < 0n ? -cents : cents;
  const sign = cents < 0n ? '-' : '';
  return `${sign}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
}

export function roundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (numerator < 0n) return -roundHalfUp(-numerator, denominator);
  return (numerator * 2n + denominator) / (denominator * 2n);
}
