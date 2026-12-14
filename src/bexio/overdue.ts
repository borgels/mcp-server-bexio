import { BexioHttpError } from '../errors.js';
import type { UpstreamClient } from './client.js';
import { idPath, oneRecord, rows, type Condition, type Json } from './resources.js';
import { daysBetween, isIsoDate, isRecordId } from './values.js';

/**
 * overdue_by_customer: what customers owe on issued invoices that are past their due date, summed per customer, in
 * a fixed shape (the same shape as the other systems give, so a host can draw one card for all of them).
 *
 * From bexio (https://docs.bexio.com):
 * - The open invoices are those with kb_item_status_id pending (8), partly paid (16) or unpaid (31), searched with
 *   `POST /2.0/kb_invoice/search`, one search per status, due (`is_valid_to`) before today, and one for the unpaid
 *   invoices without a due date. What is left to pay is
 *   `total_remaining_payments`: payments and credit notes are taken off by bexio.
 * - An invoice has no amount in the company's base currency, only `currency_id`. The base currency is the one of the
 *   general ledger (`base_currency_id` on the journal, `GET /3.0/accounting/journal`; issuing an invoice books it
 *   there); an invoice in another currency is counted in notInBaseCurrency and left out of every sum, never converted.
 * - The customer is the invoice's contact (`contact_id`), given as customerId (the form's string id, not
 *   customerNumber: a contact's `nr` in bexio is free text that need not be a number, and the other tools take the
 *   contact id); its name is read for the customers
 *   listed only (`GET /2.0/contact/{id}`: the company name, or a person's first and last name).
 *
 * Only sums per customer and the oldest due date leave here: no invoice, line, text, address or e-mail.
 */

/** The most customers overdue_by_customer lists. */
export const OVERDUE_MAX_LIMIT = 50;
/** The number of customers listed when the input gives no limit. */
export const OVERDUE_DEFAULT_LIMIT = 10;
/** bexio's largest page in API 2.0. */
export const OVERDUE_PAGE_SIZE = 2000;
/** The most pages read per status in one call; past it the answer says complete: false. */
export const OVERDUE_PAGES = 5;
/** The time zone of "today" (bexio is a Swiss system). */
export const OVERDUE_TIME_ZONE = 'Europe/Zurich';
/** Journal entries read to find the base currency. */
const JOURNAL_SAMPLE = 20;

/** Open invoice statuses: pending (8), partly paid (16) and unpaid (31). */
export const OVERDUE_STATUSES = [8, 16, 31] as const;

export interface OverdueCustomerRow {
  customerId: string | null;
  name: string | null;
  overdueRemainder: number;
  invoiceCount: number;
  oldestDueDate: string | null;
  daysOverdue: number | null;
}

export interface OverdueAgeBracket {
  fromDays: number;
  toDays: number | null;
  overdueRemainder: number;
  invoiceCount: number;
}

/** The age brackets, in days since the due date: 1-30, 31-60, 61-90 and over 90. */
export const OVERDUE_AGE_BRACKETS: readonly { fromDays: number; toDays: number | null }[] = [
  { fromDays: 1, toDays: 30 },
  { fromDays: 31, toDays: 60 },
  { fromDays: 61, toDays: 90 },
  { fromDays: 91, toDays: null },
];

export interface OverdueByCustomer {
  currency: string | null;
  asOf: string;
  complete: boolean;
  notInBaseCurrency: number;
  totals: { overdueRemainder: number; invoiceCount: number; customerCount: number };
  byAge: OverdueAgeBracket[];
  ageUnknown: { overdueRemainder: number; invoiceCount: number };
  customers: OverdueCustomerRow[];
}

/** Today as YYYY-MM-DD in Switzerland. */
export function todayInSwitzerland(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: OVERDUE_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** The day before a date (YYYY-MM-DD). */
function dayBefore(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

/**
 * An amount from bexio (a decimal string such as "120.050000", or a number) in whole hundredths, or undefined.
 * Rounded once per invoice, so every sum adds up the same whichever way it is grouped.
 */
export function toCents(value: unknown): number | undefined {
  const number =
    typeof value === 'number' ? value : typeof value === 'string' && /^-?\d{1,15}(?:\.\d{1,8})?$/.test(value.trim()) ? Number(value) : NaN;
  if (!Number.isFinite(number) || Math.abs(number) > 1e13) return undefined;
  return Math.round(Number((number * 100).toFixed(6)));
}

const fromCents = (cents: number): number => (cents === 0 ? 0 : cents / 100);

function dueDateOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const day = value.slice(0, 10);
  return isIsoDate(day) ? day : null;
}

function ageBracket(days: number): number {
  const i = OVERDUE_AGE_BRACKETS.findIndex(b => b.toDays === null || days <= b.toDays);
  return i === -1 ? OVERDUE_AGE_BRACKETS.length - 1 : i;
}

interface Group {
  customerId: string | null;
  sum: number;
  count: number;
  oldest: string | null;
}

/**
 * Groups the overdue invoices per customer. An invoice counts when it has an open status, something left to pay
 * (not 0) and a due date before today; an unpaid invoice (31) without a due date counts in ageUnknown. An invoice in
 * another currency than the base currency (or when the base currency is not known) is counted in notInBaseCurrency.
 * An invoice whose remainder cannot be read makes the answer incomplete. Names are added by the caller.
 */
export function overdueByCustomer(
  invoices: readonly Json[],
  options: { today: string; baseCurrencyId: number | undefined; baseCurrency: string | null; complete: boolean; limit: number },
): { result: OverdueByCustomer; listed: Array<number | null> } {
  const groups = new Map<string, Group>();
  let notInBaseCurrency = 0;
  let complete = options.complete;
  const ages = OVERDUE_AGE_BRACKETS.map(() => ({ sum: 0, count: 0 }));
  const unknownAge = { sum: 0, count: 0 };
  const seen = new Set<unknown>();
  for (const invoice of invoices) {
    if (seen.has(invoice.id)) continue;
    seen.add(invoice.id);
    const status = invoice.kb_item_status_id;
    if (!OVERDUE_STATUSES.includes(status as 8)) continue;
    const dueDate = dueDateOf(invoice.is_valid_to);
    if (dueDate === null ? status !== 31 : daysBetween(dueDate, options.today) < 1) continue;
    const cents = toCents(invoice.total_remaining_payments);
    if (cents === undefined) {
      complete = false;
      continue;
    }
    if (cents === 0) continue;
    if (options.baseCurrencyId === undefined || invoice.currency_id !== options.baseCurrencyId) {
      notInBaseCurrency += 1;
      continue;
    }
    const customerId = isRecordId(invoice.contact_id) ? String(invoice.contact_id) : null;
    const key = customerId ?? 'none';
    const group = groups.get(key) ?? { customerId, sum: 0, count: 0, oldest: null };
    group.sum += cents;
    group.count += 1;
    if (dueDate !== null && (group.oldest === null || dueDate < group.oldest)) group.oldest = dueDate;
    const bracket = dueDate === null ? unknownAge : ages[ageBracket(daysBetween(dueDate, options.today))]!;
    bracket.sum += cents;
    bracket.count += 1;
    groups.set(key, group);
  }

  const sorted = [...groups.values()].sort(
    (a, b) =>
      b.sum - a.sum
      || (a.customerId === null ? Number.MAX_SAFE_INTEGER : Number(a.customerId)) - (b.customerId === null ? Number.MAX_SAFE_INTEGER : Number(b.customerId)),
  );
  const shown = sorted.slice(0, options.limit);
  return {
    result: {
      currency: options.baseCurrency,
      asOf: options.today,
      complete,
      notInBaseCurrency,
      totals: {
        overdueRemainder: fromCents(sorted.reduce((sum, group) => sum + group.sum, 0)),
        invoiceCount: sorted.reduce((sum, group) => sum + group.count, 0),
        customerCount: sorted.length,
      },
      byAge: OVERDUE_AGE_BRACKETS.map((b, i) => ({ ...b, overdueRemainder: fromCents(ages[i]!.sum), invoiceCount: ages[i]!.count })),
      ageUnknown: { overdueRemainder: fromCents(unknownAge.sum), invoiceCount: unknownAge.count },
      customers: shown.map(group => ({
        customerId: group.customerId,
        name: null,
        overdueRemainder: fromCents(group.sum),
        invoiceCount: group.count,
        oldestDueDate: group.oldest,
        daysOverdue: group.oldest === null ? null : daysBetween(group.oldest, options.today),
      })),
    },
    listed: shown.map(group => (group.customerId === null ? null : Number(group.customerId))),
  };
}

/** A contact's name as bexio shows it: a company's name (with its addition), or a person's first and last name. */
export function contactName(contact: Json): string | null {
  const part = (value: unknown) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined);
  const name1 = part(contact.name_1);
  const name2 = part(contact.name_2);
  // contact_type_id 2 is a person: name_1 is the last name, name_2 the first name.
  const parts = contact.contact_type_id === 2 ? [name2, name1] : [name1, name2];
  const name = parts.filter(Boolean).join(' ');
  return name === '' ? null : name.slice(0, 255);
}

/** The base currency: the one every sampled journal entry is booked in, as id and code, or undefined/null. */
async function baseCurrency(client: UpstreamClient): Promise<{ id: number | undefined; code: string | null }> {
  const entries = rows(await client.get('/3.0/accounting/journal', { limit: JOURNAL_SAMPLE, offset: 0 }));
  const ids = new Set(entries.map(entry => entry.base_currency_id).filter(isRecordId));
  if (ids.size !== 1) return { id: undefined, code: null };
  const id = [...ids][0]!;
  const currencies = rows(await client.get('/3.0/currencies', {}));
  const found = currencies.find(currency => currency.id === id);
  const code = typeof found?.name === 'string' && /^[A-Z]{3}$/.test(found.name.trim()) ? found.name.trim() : null;
  return { id, code };
}

/** One page-by-page search of open invoices: one status with a condition on the due date. */
type InvoiceSearch = { status: number; due: Condition };

/**
 * The open invoices due before today, per status, up to OVERDUE_PAGES pages each, and the unpaid ones without a due
 * date (`is_valid_to` is_null), which count in ageUnknown. Should bexio refuse that last search, the answer says
 * complete: false instead of failing.
 */
async function overdueInvoices(client: UpstreamClient, today: string): Promise<{ invoices: Json[]; complete: boolean }> {
  const invoices: Json[] = [];
  let complete = true;
  const searches: InvoiceSearch[] = [
    ...OVERDUE_STATUSES.map(status => ({ status, due: { field: 'is_valid_to', value: dayBefore(today), criteria: '<=' as const } })),
    { status: 31, due: { field: 'is_valid_to', value: '', criteria: 'is_null' as const } },
  ];
  for (const search of searches) {
    const conditions: Condition[] = [{ field: 'kb_item_status_id', value: String(search.status), criteria: '=' }, search.due];
    try {
      for (let page = 0; ; page += 1) {
        const found = rows(await client.search('/2.0/kb_invoice/search', conditions, { limit: OVERDUE_PAGE_SIZE, offset: page * OVERDUE_PAGE_SIZE, order_by: 'id' }));
        invoices.push(...found);
        if (found.length < OVERDUE_PAGE_SIZE) break;
        if (page + 1 >= OVERDUE_PAGES) {
          complete = false;
          break;
        }
      }
    } catch (error) {
      if (search.due.criteria === 'is_null' && error instanceof BexioHttpError && (error.status === 400 || error.status === 422)) {
        complete = false;
        continue;
      }
      throw error;
    }
  }
  return { invoices, complete };
}

/** A contact's name, or null when bexio has no such contact (deleted). */
async function nameOf(client: UpstreamClient, contactId: number): Promise<string | null> {
  try {
    return contactName(oneRecord(await client.get(idPath('/2.0/contact', contactId, 'contactId')), contactId));
  } catch (error) {
    if (error instanceof BexioHttpError && error.status === 404) return null;
    throw error;
  }
}

/** overdue_by_customer against bexio. */
export async function overdueByCustomerReport(client: UpstreamClient, input: { limit?: number }, today = todayInSwitzerland()): Promise<OverdueByCustomer> {
  const limit = input.limit ?? OVERDUE_DEFAULT_LIMIT;
  const [base, read] = await Promise.all([baseCurrency(client), overdueInvoices(client, today)]);
  const { result, listed } = overdueByCustomer(read.invoices, {
    today,
    baseCurrencyId: base.id,
    baseCurrency: base.code,
    complete: read.complete,
    limit,
  });
  const names = await Promise.all(listed.map(id => (id === null ? Promise.resolve(null) : nameOf(client, id))));
  result.customers.forEach((customer, i) => {
    customer.name = names[i] ?? null;
  });
  return result;
}
