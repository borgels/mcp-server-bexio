/**
 * Value rules shared by tool schemas, handlers and the change resolution.
 *
 * bexio names most records by a positive integer id (contacts, invoices,
 * quotes, orders, items, projects, timesheets, accounts, files), and the
 * purchase bills of API 4.0 by a UUID. Dates are written `YYYY-MM-DD`.
 * Amounts are decimal strings in the API 2.0 documents (`"12.40"`) and
 * numbers in API 3.0 and 4.0; this server takes every amount as a decimal
 * string with at most two decimals (Rappen) and sends it in the form the
 * endpoint documents, so no amount is ever rounded.
 */

/** A UUID: 8-4-4-4-12 hexadecimal digits. */
export const UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

/** A record id in bexio: a positive integer that fits in 32 bits. */
export function isRecordId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647;
}

/** A calendar date written YYYY-MM-DD that exists. */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Whole days from `from` to `to` (both YYYY-MM-DD). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** An amount: a decimal string with at most two decimals (Rappen), at most 13 digits before the point. */
export const AMOUNT_PATTERN = /^-?(?:0|[1-9]\d{0,12})(?:\.\d{1,2})?$/;

/** A quantity: a decimal string with at most six decimals, as bexio takes amounts on positions. */
export const QUANTITY_PATTERN = /^-?(?:0|[1-9]\d{0,9})(?:\.\d{1,6})?$/;

/** The amount in Rappen (hundredths), exact: "12.4" is 1240. Only for a string that matches AMOUNT_PATTERN. */
export function toRappen(amount: string): number {
  const negative = amount.startsWith('-');
  const [whole = '0', fraction = ''] = (negative ? amount.slice(1) : amount).split('.');
  const rappen = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return negative ? -rappen : rappen;
}

/** An amount in Rappen written as a decimal string with two decimals: 1240 is "12.40". */
export function fromRappen(rappen: number): string {
  const negative = rappen < 0;
  const value = Math.abs(rappen);
  return `${negative ? '-' : ''}${Math.floor(value / 100)}.${String(value % 100).padStart(2, '0')}`;
}

/** An amount as bexio's API 2.0 takes it: a decimal string with two decimals ("12.40"). */
export function amountString(amount: string): string {
  if (!AMOUNT_PATTERN.test(amount)) throw new Error('An amount must be a decimal with at most two decimals. Nothing was sent.');
  return fromRappen(toRappen(amount));
}

/**
 * An amount for an endpoint that takes a JSON number (API 3.0 and 4.0): the
 * number whose shortest form is the amount. A decimal with at most 15
 * significant digits survives as a double; the check proves it, so nothing is
 * rounded on the way.
 */
export function amountNumber(amount: string): number {
  const exact = amountString(amount);
  const value = Number(exact);
  if (!Number.isFinite(value) || fromRappen(Math.round(value * 100)) !== exact) {
    throw new Error('The amount cannot be sent exactly. Nothing was sent.');
  }
  return value;
}
