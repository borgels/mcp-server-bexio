import type { QueryValue, UpstreamClient } from './client.js';
import { idPath, oneRecord, pagedRows, rows, type Json } from './resources.js';
import { todayInSwitzerland } from './overdue.js';
import { daysBetween, fromRappen, isIsoDate, isRecordId } from './values.js';

/**
 * Reports computed in this server from bexio's own data (read only). bexio's published API has no endpoint for a
 * trial balance, an income statement or an ageing list (https://docs.bexio.com: the journal is under "Reports";
 * `/3.0/accounting/balance_sheet` and `/3.0/accounting/profit_loss` are listed without any documented operation), so:
 *
 * - The trial balance and the income statement add up the bookings of the journal (`GET /3.0/accounting/journal`,
 *   from/to) per account of the chart of accounts (`GET /2.0/accounts`), in the currency of the general ledger
 *   (`base_currency_amount`). A period is given as dates or as a business year (`GET /3.0/accounting/business_years/{id}`),
 *   which need not be a calendar year. Without either, it is the business year that holds today in Switzerland
 *   (`GET /3.0/accounting/business_years`), or the calendar year until today when bexio has no such business year.
 * - The ageing lists bucket what is still open on issued invoices (`total_remaining_payments`, due `is_valid_to`) and
 *   on booked bills from suppliers (`pending_amount`, `due_date`) by days past due at a date.
 *
 * Every result has a fixed shape: totals per account or per bucket and currency, never the documents themselves.
 * Amounts are decimal strings with two decimals, added up exactly in hundredths.
 */

/** The most journal bookings one report reads (50 pages of bexio's largest page). */
const MAX_JOURNAL_ENTRIES = 100_000;
/** bexio's largest page in API 2.0 and 3.0. */
const PAGE = 2000;
/** bexio's largest page for bills (API 4.0). */
const BILL_PAGE = 500;
/** The most open documents one ageing list reads. */
const MAX_OPEN_DOCUMENTS = 20_000;
/** The most parties an ageing list names; the rest are counted. */
const MAX_PARTIES = 50;

/** bexio's account types (account_type in the chart of accounts) in words. */
const ACCOUNT_TYPES: Readonly<Record<number, string>> = { 1: 'earnings', 2: 'expenditures', 3: 'assets', 4: 'liabilities', 5: 'closing' };

/** Open invoice statuses: pending (8), partly paid (16) and unpaid (31). */
const OPEN_INVOICE_STATUSES = [8, 16, 31] as const;

/** An amount from an answer (a number or a decimal string) in hundredths, or undefined. */
export function hundredths(value: unknown): number | undefined {
  const number =
    typeof value === 'number' ? value : typeof value === 'string' && /^-?\d{1,15}(?:\.\d{1,8})?$/.test(value.trim()) ? Number(value) : NaN;
  if (!Number.isFinite(number) || Math.abs(number) > 1e15) return undefined;
  return Math.round(number * 100);
}

/** The first ten characters of a date or date-time when they are a date, else undefined. */
function dateOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const day = value.slice(0, 10);
  return isIsoDate(day) ? day : undefined;
}

function idOf(value: unknown): number | undefined {
  return isRecordId(value) ? value : undefined;
}

function currencyName(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Z]{3}$/.test(value.trim()) ? value.trim() : undefined;
}

async function allRows(client: UpstreamClient, path: string, query: Record<string, QueryValue>, max: number, what: string): Promise<Json[]> {
  const out: Json[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = rows(await client.get(path, { ...query, limit: PAGE, offset }));
    out.push(...page);
    if (out.length > max) throw new Error(`Refused: there are more than ${max} ${what}; choose a shorter period.`);
    if (page.length < PAGE) return out;
  }
}

/** Currency ids to codes (`GET /3.0/currencies`). */
async function currencies(client: UpstreamClient): Promise<Map<number, string>> {
  const map = new Map<number, string>();
  for (const row of await allRows(client, '/3.0/currencies', {}, 10_000, 'currencies')) {
    const id = idOf(row.id);
    const name = currencyName(row.name);
    if (id !== undefined && name !== undefined) map.set(id, name);
  }
  return map;
}

// ---------------------------------------------------------------------------
// Period

export interface PeriodInput {
  from?: string;
  to?: string;
  businessYearId?: number;
}

export interface Period {
  from: string;
  to: string;
  businessYearId?: number;
}

/** The dates of a report: given, or those of a business year in bexio. */
export async function resolvePeriod(client: UpstreamClient, input: PeriodInput): Promise<Period> {
  if (input.businessYearId !== undefined) {
    const year = oneRecord(
      await client.get(idPath('/3.0/accounting/business_years', input.businessYearId, 'businessYearId')),
      input.businessYearId,
    );
    const from = dateOf(year.start);
    const to = dateOf(year.end);
    if (!from || !to || daysBetween(from, to) < 0) throw new Error('bexio answered without the dates of the business year. Nothing in the answer was used.');
    return { from, to, businessYearId: input.businessYearId };
  }
  if (input.from === undefined && input.to === undefined) return currentPeriod(client);
  if (!input.from || !input.to) throw new Error('Give both from and to.');
  return { from: input.from, to: input.to };
}

/** The business year that holds today in Switzerland, or the calendar year until today when bexio has none that does. */
async function currentPeriod(client: UpstreamClient, today = todayInSwitzerland()): Promise<Period> {
  for (const year of await allRows(client, '/3.0/accounting/business_years', {}, 1000, 'business years')) {
    const id = idOf(year.id);
    const from = dateOf(year.start);
    const to = dateOf(year.end);
    if (id !== undefined && from && to && from <= today && today <= to) return { from, to, businessYearId: id };
  }
  return { from: `${today.slice(0, 4)}-01-01`, to: today };
}

// ---------------------------------------------------------------------------
// Trial balance and income statement

interface AccountInfo {
  accountNo?: string;
  name?: string;
  type?: string;
}

interface Movement {
  debit: number;
  credit: number;
}

interface Ledger {
  period: Period;
  currency?: string;
  accounts: Map<number, AccountInfo>;
  movements: Map<number, Movement>;
  entries: number;
  skippedEntries: number;
}

function chartNo(value: unknown): string | undefined {
  const text = typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? String(value) : value;
  return typeof text === 'string' && /^\d{1,10}(?:\.\d{1,4})?$/.test(text) ? text : undefined;
}

async function chartOfAccounts(client: UpstreamClient): Promise<Map<number, AccountInfo>> {
  // rows() leaves account_no out (elsewhere it is a bank account number); here it is the account's own number.
  const map = new Map<number, AccountInfo>();
  for (let offset = 0; ; offset += PAGE) {
    const answer = await client.get('/2.0/accounts', { limit: PAGE, offset });
    const page = rows(answer);
    page.forEach((account, index) => {
      const id = idOf(account.id);
      if (id === undefined) return;
      const name = typeof account.name === 'string' && account.name.trim() !== '' ? account.name.trim().slice(0, 120) : undefined;
      const type = typeof account.account_type === 'number' ? ACCOUNT_TYPES[account.account_type] : undefined;
      map.set(id, { accountNo: chartNo((answer as Json[])[index]?.account_no), name, type });
    });
    if (page.length < PAGE || offset > 20_000) return map;
  }
}

async function ledger(client: UpstreamClient, input: PeriodInput): Promise<Ledger> {
  const period = await resolvePeriod(client, input);
  const entries = await allRows(client, '/3.0/accounting/journal', { from: period.from, to: period.to }, MAX_JOURNAL_ENTRIES, 'bookings in the period');
  const [accounts, currencyMap] = await Promise.all([chartOfAccounts(client), currencies(client)]);
  const movements = new Map<number, Movement>();
  const baseCurrencies = new Set<number>();
  let skippedEntries = 0;
  const add = (accountId: number, side: keyof Movement, amount: number) => {
    const movement = movements.get(accountId) ?? { debit: 0, credit: 0 };
    movement[side] += amount;
    movements.set(accountId, movement);
  };
  for (const entry of entries) {
    const factor = entry.currency_factor;
    const amount = hundredths(entry.base_currency_amount) ?? (factor === undefined || factor === 1 ? hundredths(entry.amount) : undefined);
    const debit = idOf(entry.debit_account_id);
    const credit = idOf(entry.credit_account_id);
    if (amount === undefined || (debit === undefined && credit === undefined)) {
      skippedEntries += 1;
      continue;
    }
    const base = idOf(entry.base_currency_id);
    if (base !== undefined) baseCurrencies.add(base);
    if (debit !== undefined) add(debit, 'debit', amount);
    if (credit !== undefined) add(credit, 'credit', amount);
  }
  const currency = baseCurrencies.size === 1 ? currencyMap.get([...baseCurrencies][0]!) : undefined;
  return { period, currency, accounts, movements, entries: entries.length - skippedEntries, skippedEntries };
}

function byAccountNo(a: { accountNo?: string; accountId: number }, b: { accountNo?: string; accountId: number }): number {
  if (a.accountNo !== undefined && b.accountNo !== undefined) {
    const diff = Number(a.accountNo) - Number(b.accountNo);
    if (diff !== 0) return diff;
  }
  if (a.accountNo !== undefined && b.accountNo === undefined) return -1;
  if (a.accountNo === undefined && b.accountNo !== undefined) return 1;
  return a.accountId - b.accountId;
}

function head(book: Ledger): Json {
  return {
    period: book.period,
    ...(book.currency ? { currency: book.currency } : {}),
    entries: book.entries,
    ...(book.skippedEntries > 0 ? { skippedEntries: book.skippedEntries } : {}),
  };
}

/** Debit, credit and balance (debit minus credit) per account for the bookings in a period. */
export async function trialBalance(client: UpstreamClient, input: PeriodInput): Promise<Json> {
  const book = await ledger(client, input);
  let debit = 0;
  let credit = 0;
  const lines = [...book.movements.entries()]
    .map(([accountId, movement]) => ({ accountId, ...book.accounts.get(accountId), movement }))
    .sort(byAccountNo)
    .map(({ accountId, accountNo, name, type, movement }) => {
      debit += movement.debit;
      credit += movement.credit;
      return {
        accountId,
        ...(accountNo ? { accountNo } : {}),
        ...(name ? { name } : {}),
        ...(type ? { type } : {}),
        debit: fromRappen(movement.debit),
        credit: fromRappen(movement.credit),
        balance: fromRappen(movement.debit - movement.credit),
      };
    });
  return {
    trialBalance: {
      ...head(book),
      accounts: lines,
      totals: { debit: fromRappen(debit), credit: fromRappen(credit), difference: fromRappen(debit - credit) },
    },
  };
}

/** Earnings and expenditures per account for a period, and the result (earnings minus expenditures). */
export async function incomeStatement(client: UpstreamClient, input: PeriodInput): Promise<Json> {
  const book = await ledger(client, input);
  const sections = { earnings: { lines: [] as Json[], total: 0 }, expenditures: { lines: [] as Json[], total: 0 } };
  const ordered = [...book.movements.entries()].map(([accountId, movement]) => ({ accountId, ...book.accounts.get(accountId), movement })).sort(byAccountNo);
  for (const { accountId, accountNo, name, type, movement } of ordered) {
    if (type !== 'earnings' && type !== 'expenditures') continue;
    const amount = type === 'earnings' ? movement.credit - movement.debit : movement.debit - movement.credit;
    sections[type].total += amount;
    sections[type].lines.push({ accountId, ...(accountNo ? { accountNo } : {}), ...(name ? { name } : {}), amount: fromRappen(amount) });
  }
  return {
    incomeStatement: {
      ...head(book),
      earnings: { accounts: sections.earnings.lines, total: fromRappen(sections.earnings.total) },
      expenditures: { accounts: sections.expenditures.lines, total: fromRappen(sections.expenditures.total) },
      result: fromRappen(sections.earnings.total - sections.expenditures.total),
    },
  };
}

// ---------------------------------------------------------------------------
// Ageing

const BUCKETS = ['notDue', 'days0to30', 'days31to60', 'days61to90', 'over90'] as const;
type Bucket = (typeof BUCKETS)[number];

/** The bucket of a document due on `due`, at `asOf`: not due yet, or days past due (0 is due that day). */
export function ageBucket(due: string, asOf: string): Bucket {
  const days = daysBetween(due, asOf);
  if (days < 0) return 'notDue';
  if (days <= 30) return 'days0to30';
  if (days <= 60) return 'days31to60';
  if (days <= 90) return 'days61to90';
  return 'over90';
}

interface OpenDocument {
  party: string | number;
  currency: string;
  due: string;
  open: number;
}

interface Tally {
  buckets: Record<Bucket, number>;
  total: number;
  documents: number;
}

const emptyTally = (): Tally => ({ buckets: { notDue: 0, days0to30: 0, days31to60: 0, days61to90: 0, over90: 0 }, total: 0, documents: 0 });

function count(tally: Tally, bucket: Bucket, open: number): void {
  tally.buckets[bucket] += open;
  tally.total += open;
  tally.documents += 1;
}

function written(tally: Tally): Json {
  return {
    buckets: Object.fromEntries(BUCKETS.map(bucket => [bucket, fromRappen(tally.buckets[bucket])])),
    total: fromRappen(tally.total),
    documents: tally.documents,
  };
}

function ageing(asOf: string, partyKey: 'contactId' | 'supplier', documents: OpenDocument[], skippedDocuments: number): Json {
  const perCurrency = new Map<string, Tally>();
  const perParty = new Map<string, { party: string | number; currency: string; tally: Tally }>();
  for (const document of documents) {
    const bucket = ageBucket(document.due, asOf);
    const currencyTally = perCurrency.get(document.currency) ?? emptyTally();
    count(currencyTally, bucket, document.open);
    perCurrency.set(document.currency, currencyTally);
    const key = JSON.stringify([document.party, document.currency]);
    const party = perParty.get(key) ?? { party: document.party, currency: document.currency, tally: emptyTally() };
    count(party.tally, bucket, document.open);
    perParty.set(key, party);
  }
  const parties = [...perParty.values()].sort((a, b) => b.tally.total - a.tally.total);
  return {
    asOf,
    currencies: [...perCurrency.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([currency, tally]) => ({ currency, ...written(tally) })),
    parties: parties.slice(0, MAX_PARTIES).map(({ party, currency, tally }) => ({ [partyKey]: party, currency, ...written(tally) })),
    ...(parties.length > MAX_PARTIES ? { partiesOmitted: parties.length - MAX_PARTIES } : {}),
    ...(skippedDocuments > 0 ? { skippedDocuments } : {}),
  };
}

/** What customers owe on issued invoices dated on or before `asOf`, by days past due. */
export async function agedReceivables(client: UpstreamClient, input: { asOf: string; contactId?: number }): Promise<Json> {
  const found = new Map<unknown, Json>();
  for (const status of OPEN_INVOICE_STATUSES) {
    const conditions = [
      { field: 'kb_item_status_id', value: String(status), criteria: '=' as const },
      { field: 'is_valid_from', value: input.asOf, criteria: '<=' as const },
      ...(input.contactId !== undefined ? [{ field: 'contact_id', value: String(input.contactId), criteria: '=' as const }] : []),
    ];
    for (let offset = 0; ; offset += PAGE) {
      const page = rows(await client.search('/2.0/kb_invoice/search', conditions, { limit: PAGE, offset, order_by: 'id' }));
      for (const row of page) found.set(row.id, row);
      if (found.size > MAX_OPEN_DOCUMENTS) throw new Error(`Refused: there are more than ${MAX_OPEN_DOCUMENTS} open invoices; give a contactId.`);
      if (page.length < PAGE) break;
    }
  }
  const currencyMap = await currencies(client);
  const documents: OpenDocument[] = [];
  let skipped = 0;
  for (const invoice of found.values()) {
    const open = hundredths(invoice.total_remaining_payments);
    const due = dateOf(invoice.is_valid_to) ?? dateOf(invoice.is_valid_from);
    const currency = currencyMap.get(idOf(invoice.currency_id) ?? 0);
    const party = idOf(invoice.contact_id);
    if (open === undefined || !due || !currency || party === undefined) {
      skipped += 1;
      continue;
    }
    if (open <= 0) continue;
    documents.push({ party, currency, due, open });
  }
  return { agedReceivables: ageing(input.asOf, 'contactId', documents, skipped) };
}

/** What is owed to suppliers on booked bills dated on or before `asOf`, by days past due. */
export async function agedPayables(client: UpstreamClient, input: { asOf: string; supplierId?: number }): Promise<Json> {
  const bills: Json[] = [];
  for (let page = 1; ; page += 1) {
    const answer = pagedRows(
      await client.get('/4.0/purchase/bills', {
        status: 'TODO',
        bill_date_end: input.asOf,
        supplier_id: input.supplierId,
        page,
        limit: BILL_PAGE,
        sort: 'bill_date',
        order: 'asc',
      }),
    );
    bills.push(...answer.rows);
    if (bills.length > MAX_OPEN_DOCUMENTS) throw new Error(`Refused: there are more than ${MAX_OPEN_DOCUMENTS} open bills; give a supplierId.`);
    const pageCount = answer.paging?.page_count;
    if (answer.rows.length < BILL_PAGE || (typeof pageCount === 'number' && page >= pageCount)) break;
  }
  const documents: OpenDocument[] = [];
  let skipped = 0;
  for (const bill of bills) {
    const open = hundredths(bill.pending_amount);
    const due = dateOf(bill.due_date) ?? dateOf(bill.bill_date);
    const currency = currencyName(bill.currency_code);
    const party = typeof bill.vendor === 'string' && bill.vendor.trim() !== '' ? bill.vendor.trim().slice(0, 161) : undefined;
    if (open === undefined || !due || !currency || party === undefined) {
      skipped += 1;
      continue;
    }
    if (open <= 0) continue;
    documents.push({ party, currency, due, open });
  }
  return { agedPayables: ageing(input.asOf, 'supplier', documents, skipped) };
}
