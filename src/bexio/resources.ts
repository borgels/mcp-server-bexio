import { BexioHttpError, BexioTokenError } from '../errors.js';
import type { QueryValue, UpstreamClient } from './client.js';
import { isRecordId, isUuid } from './values.js';

/**
 * Reads from the bexio API, after bexio's published OpenAPI document
 * (https://docs.bexio.com, API 2.0, 3.0 and 4.0). From that:
 *
 * - The access token belongs to one company; no request names a company.
 * - API 2.0 and 3.0 lists answer with a bare array and take `limit` (at most
 *   2000) and `offset`; a list in API 2.0 can also be searched with
 *   `POST /2.0/<list>/search`, a body of `{field, value, criteria}` entries
 *   that all must match. Search fields here are only ever fixed names with
 *   validated values.
 * - API 4.0 lists (purchase bills, outgoing payments) answer with
 *   `{ data, paging }` and take `page` and `limit`.
 * - Records are named by a positive integer id; a purchase bill by a UUID.
 *
 * Every answer is cleaned the same way before it is given on: the bank
 * details of a third party (the IBAN or account number of a supplier on a
 * bill or a payment, every `receiver_*` field), the full account numbers of
 * the company's own bank accounts and large embedded images are left out,
 * and a record must have the id that was asked for.
 */

export type Json = Record<string, unknown>;

/** An answer that is not shaped as documented: our own text, nothing of the answer. */
export class UnexpectedAnswerError extends Error {
  constructor() {
    super('bexio answered without the expected data. Nothing in the answer was used.');
    this.name = 'UnexpectedAnswerError';
  }
}

/**
 * Keys never given on from an answer, at any depth: a third party's bank details, the full account numbers of the
 * company's own bank accounts (IBAN, QR-IBAN, account number, postal account and ESR participant number), the
 * sender account of a payment (sender IBAN, clearing and bank number), and embedded images. Any other key that names an
 * IBAN is left out too (see isHiddenKey).
 */
export const HIDDEN_KEYS: ReadonlySet<string> = new Set([
  'iban',
  'account_no',
  'iban_nr',
  'qr_invoice_iban',
  'bank_account_nr',
  'esr_post_account_no',
  'esr_besr_id',
  'sender_iban',
  'sender_bc_no',
  'sender_bank_no',
  'bank_nr',
  'bc_nr',
  'bc_no',
  'logo_base64',
  'profile_image',
]);

/**
 * Lists in which an API can report a problem inside a successful answer
 * (`errors`, `warnings`, `failures`, `ValidationErrors`, ...). Only their
 * number is given on (`errorsCount`, ...): their text is the vendor's, and may
 * quote input.
 */
const VENDOR_MESSAGE_LISTS: ReadonlySet<string> = new Set(['errors', 'warnings', 'failures', 'validationerrors']);

/** Whether a key is never given on: a listed key, anything about a receiver, or any key that names an IBAN. */
export function isHiddenKey(key: string): boolean {
  return HIDDEN_KEYS.has(key) || key.startsWith('receiver_') || key.toLowerCase().includes('iban');
}

/** Clean one value from an answer (see the module comment). Depth-limited. */
export function clean(value: unknown, depth = 0): unknown {
  if (depth > 30) return null;
  if (Array.isArray(value)) return value.map(entry => clean(entry, depth + 1));
  if (value && typeof value === 'object') {
    const out: Json = {};
    for (const [key, entry] of Object.entries(value)) {
      if (isHiddenKey(key)) continue;
      if (VENDOR_MESSAGE_LISTS.has(key.toLowerCase())) {
        out[`${key}Count`] = Array.isArray(entry) ? entry.length : 1;
        continue;
      }
      out[key] = clean(entry, depth + 1);
    }
    return out;
  }
  return value;
}

function isObject(value: unknown): value is Json {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** The records of a bare list answer, cleaned. */
export function rows(answer: unknown): Json[] {
  if (!Array.isArray(answer) || answer.some(row => !isObject(row))) throw new UnexpectedAnswerError();
  return answer.map(row => clean(row) as Json);
}

/** The records of an API 4.0 list answer (`{ data, paging }`), cleaned, with the paging. */
export function pagedRows(answer: unknown): { rows: Json[]; paging?: Json } {
  if (!isObject(answer)) throw new UnexpectedAnswerError();
  const data = answer.data;
  if (!Array.isArray(data) || data.some(row => !isObject(row))) throw new UnexpectedAnswerError();
  return {
    rows: data.map(row => clean(row) as Json),
    ...(isObject(answer.paging) ? { paging: clean(answer.paging) as Json } : {}),
  };
}

/** One record with the id that was asked for, cleaned; anything else is refused. */
export function oneRecord(answer: unknown, id: number | string): Json {
  if (!isObject(answer)) throw new UnexpectedAnswerError();
  const own = answer.id;
  const matches = typeof id === 'number' ? own === id : typeof own === 'string' && own.toLowerCase() === id.toLowerCase();
  if (!matches) throw new UnexpectedAnswerError();
  return clean(answer) as Json;
}

/** One record a create or an action answered with, cleaned. */
export function answered(answer: unknown): Json {
  if (!isObject(answer)) throw new UnexpectedAnswerError();
  return clean(answer) as Json;
}

/** A path to one record named by its id: `/2.0/kb_invoice/12`. */
export function idPath(collection: string, id: number, name: string, rest = ''): string {
  if (!isRecordId(id)) throw new Error(`${name} must be a positive whole number.`);
  return `${collection}/${id}${rest}`;
}

/** A path to one record named by a UUID. */
export function uuidPath(collection: string, id: string, name: string, rest = ''): string {
  if (!isUuid(id)) throw new Error(`${name} must be a UUID.`);
  return `${collection}/${id.toLowerCase()}${rest}`;
}

export interface PageInput {
  limit?: number;
  offset?: number;
}

function paging(input: PageInput): Record<string, QueryValue> {
  return { limit: input.limit ?? 50, offset: input.offset ?? 0 };
}

/** One search condition: a fixed field name, a validated value and a criterion. */
export type Condition = { field: string; value: string; criteria: '=' | 'like' | '>=' | '<=' | 'in' | 'is_null' };

/** A list in API 2.0: a search when there are conditions, else the plain list. */
async function listOrSearch(
  client: UpstreamClient,
  path: string,
  conditions: Array<Condition | undefined>,
  input: PageInput,
  orderBy?: string,
): Promise<Json[]> {
  const given = conditions.filter((entry): entry is Condition => entry !== undefined);
  const query = { ...paging(input), order_by: orderBy };
  return rows(given.length > 0 ? await client.search(`${path}/search`, given, query) : await client.get(path, query));
}

const equals = (field: string, value: number | string | undefined): Condition | undefined =>
  value === undefined ? undefined : { field, value: String(value), criteria: '=' };
const like = (field: string, value: string | undefined): Condition | undefined =>
  value === undefined ? undefined : { field, value, criteria: 'like' };
const from = (field: string, value: string | undefined): Condition | undefined =>
  value === undefined ? undefined : { field, value, criteria: '>=' };
const to = (field: string, value: string | undefined): Condition | undefined =>
  value === undefined ? undefined : { field, value, criteria: '<=' };

// ---------------------------------------------------------------------------
// Fixed lists from the OpenAPI document

/** Invoice statuses (kb_item_status_id). */
export const INVOICE_STATUS = { draft: 7, pending: 8, paid: 9, partial: 16, canceled: 19, unpaid: 31 } as const;
/** Quote statuses. */
export const QUOTE_STATUS = { draft: 1, pending: 2, confirmed: 3, declined: 4 } as const;
/** Order statuses. */
export const ORDER_STATUS = { pending: 5, done: 6, partial: 15, canceled: 21 } as const;
export const BILL_STATUS_FILTERS = ['DRAFTS', 'TODO', 'PAID', 'OVERDUE'] as const;

export type InvoiceStatusName = keyof typeof INVOICE_STATUS;
export type QuoteStatusName = keyof typeof QUOTE_STATUS;
export type OrderStatusName = keyof typeof ORDER_STATUS;

/** The name of a status id, for our own text; another value is "another status". */
export function statusName(table: Record<string, number>, id: unknown): string {
  const found = Object.entries(table).find(([, value]) => value === id);
  return found ? found[0] : 'another status';
}

// ---------------------------------------------------------------------------
// Connection, company and users

/** Why the connection check failed: a fixed code, with our own text. */
const CONNECTION_REASONS = {
  access_refused:
    "bexio refused the app's access: the connection was withdrawn, or it was not used for a year. Connect the company again.",
  no_permission:
    'bexio refused to show the company: the connection does not have the access it needs, or the person who connected it may not see it. Connect it again with all permissions.',
  throttled: "bexio is throttling this company's calls. Retry later.",
  unavailable: 'bexio is not available right now. Retry later.',
  failed: 'The check could not reach bexio. Retry later.',
} as const;

export type ConnectionReason = keyof typeof CONNECTION_REASONS;

function connectionFailure(error: unknown): { reason: ConnectionReason; httpStatus?: number } {
  if (error instanceof BexioTokenError) return { reason: 'access_refused', httpStatus: error.status };
  if (error instanceof BexioHttpError) {
    const status = error.status;
    if (status === 401) return { reason: 'access_refused', httpStatus: status };
    if (status === 403) return { reason: 'no_permission', httpStatus: status };
    if (status === 429) return { reason: 'throttled', httpStatus: status };
    if (status >= 500) return { reason: 'unavailable', httpStatus: status };
    return { reason: 'failed', httpStatus: status };
  }
  return { reason: 'failed' };
}

/**
 * Whether the connection works: bexio accepts the token, shows the person who
 * connected it, and shows the company. On failure the answer has `connected:
 * false`, a fixed `reason` code and our own `message`, never bexio's text.
 */
export async function checkConnection(client: UpstreamClient): Promise<Json> {
  try {
    const me = await client.get('/3.0/users/me');
    if (!isObject(me) || !isRecordId(me.id)) throw new UnexpectedAnswerError();
    const profiles = rows(await client.get('/2.0/company_profile'));
    const company = profiles[0];
    if (!company) throw new UnexpectedAnswerError();
    return {
      connected: true,
      company: {
        name: company.name ?? null,
        legal_form: company.legal_form ?? null,
        country_name: company.country_name ?? null,
        mwst_nr: company.mwst_nr ?? null,
      },
      userId: me.id,
    };
  } catch (error) {
    if (error instanceof UnexpectedAnswerError) throw error;
    const failure = connectionFailure(error);
    return { connected: false, ...failure, message: CONNECTION_REASONS[failure.reason] };
  }
}

/** The id of the person who connected bexio: the default user and owner of what a tool creates. */
export async function currentUserId(client: UpstreamClient): Promise<number> {
  const me = await client.get('/3.0/users/me');
  if (!isObject(me) || !isRecordId(me.id)) throw new UnexpectedAnswerError();
  return me.id;
}

export async function getCompanyProfile(client: UpstreamClient): Promise<Json> {
  const company = rows(await client.get('/2.0/company_profile'))[0];
  if (!company) throw new UnexpectedAnswerError();
  return { company };
}

export async function listUsers(client: UpstreamClient, input: PageInput): Promise<Json> {
  return { users: rows(await client.get('/3.0/users', paging(input))) };
}

// ---------------------------------------------------------------------------
// Simple lookups (settings read to fill in documents)

export const LOOKUPS = {
  units: '/2.0/unit',
  payment_types: '/2.0/payment_type',
  countries: '/2.0/country',
  languages: '/2.0/language',
  contact_groups: '/2.0/contact_group',
  project_statuses: '/2.0/pr_project_state',
  project_types: '/2.0/pr_project_type',
  business_activities: '/2.0/client_service',
  timesheet_statuses: '/2.0/timesheet_status',
  account_groups: '/2.0/account_groups',
  business_years: '/3.0/accounting/business_years',
  vat_periods: '/3.0/accounting/vat_periods',
  currencies: '/3.0/currencies',
  document_templates: '/3.0/document_templates',
} as const;

export type LookupName = keyof typeof LOOKUPS;

export async function listLookup(client: UpstreamClient, input: { list: LookupName } & PageInput): Promise<Json> {
  const path = LOOKUPS[input.list];
  return { list: input.list, rows: rows(await client.get(path, paging(input))) };
}

// ---------------------------------------------------------------------------
// Contacts

export async function listContacts(
  client: UpstreamClient,
  input: { search?: string; email?: string; city?: string; kind?: 'company' | 'person' } & PageInput,
): Promise<Json> {
  return {
    contacts: await listOrSearch(
      client,
      '/2.0/contact',
      [
        like('name_1', input.search),
        like('mail', input.email),
        like('city', input.city),
        equals('contact_type_id', input.kind === 'company' ? 1 : input.kind === 'person' ? 2 : undefined),
      ],
      input,
      'name_1',
    ),
  };
}

export async function getContact(client: UpstreamClient, input: { contactId: number }): Promise<Json> {
  return { contact: oneRecord(await client.get(idPath('/2.0/contact', input.contactId, 'contactId')), input.contactId) };
}

// ---------------------------------------------------------------------------
// Sales documents: invoices, quotes, orders

export interface DocumentListInput extends PageInput {
  contactId?: number;
  from?: string;
  to?: string;
  search?: string;
}

function documentConditions(input: DocumentListInput, status?: number): Array<Condition | undefined> {
  return [
    equals('kb_item_status_id', status),
    equals('contact_id', input.contactId),
    from('is_valid_from', input.from),
    to('is_valid_from', input.to),
    like('title', input.search),
  ];
}

/**
 * The statuses a status filter of list_invoices finds. `unpaid` is every issued invoice not paid yet: bexio's pending
 * (8) and partly paid (16) as well as its own unpaid (31). Asked for unpaid invoices, bexio's 31 alone left out the
 * invoices a person means, an overdue pending invoice among them.
 */
export const INVOICE_STATUS_FILTER: Readonly<Record<InvoiceStatusName, readonly number[]>> = {
  draft: [INVOICE_STATUS.draft],
  pending: [INVOICE_STATUS.pending],
  paid: [INVOICE_STATUS.paid],
  partial: [INVOICE_STATUS.partial],
  canceled: [INVOICE_STATUS.canceled],
  unpaid: [INVOICE_STATUS.pending, INVOICE_STATUS.partial, INVOICE_STATUS.unpaid],
};

/** The most rows one search may give (bexio's largest limit), so the deepest page a filter over several statuses reaches. */
const MAX_MERGED_ROWS = 2000;

export async function listInvoices(client: UpstreamClient, input: DocumentListInput & { status?: InvoiceStatusName }): Promise<Json> {
  const statuses = input.status ? INVOICE_STATUS_FILTER[input.status] : [undefined];
  if (statuses.length === 1) {
    return { invoices: await listOrSearch(client, '/2.0/kb_invoice', documentConditions(input, statuses[0]), input, 'id_desc') };
  }
  // One search per status (bexio's search takes one value per condition), each from the start up to the end of the
  // page asked for; the newest first across them, and then the page.
  const offset = input.offset ?? 0;
  const limit = input.limit ?? 50;
  if (offset + limit > MAX_MERGED_ROWS) {
    throw new Error(`Refused: with status ${input.status}, offset and limit together may be at most ${MAX_MERGED_ROWS}; narrow the list with from, to or contactId. Nothing was sent.`);
  }
  const found = new Map<unknown, Json>();
  for (const status of statuses) {
    for (const row of await listOrSearch(client, '/2.0/kb_invoice', documentConditions(input, status), { offset: 0, limit: offset + limit }, 'id_desc')) {
      found.set(row.id, row);
    }
  }
  const newestFirst = [...found.values()].sort((a, b) => Number(b.id) - Number(a.id));
  return { invoices: newestFirst.slice(offset, offset + limit) };
}

export async function getInvoice(client: UpstreamClient, input: { invoiceId: number }): Promise<Json> {
  return { invoice: oneRecord(await client.get(idPath('/2.0/kb_invoice', input.invoiceId, 'invoiceId')), input.invoiceId) };
}

export async function listInvoicePayments(client: UpstreamClient, input: { invoiceId: number }): Promise<Json> {
  return { payments: rows(await client.get(idPath('/2.0/kb_invoice', input.invoiceId, 'invoiceId', '/payment'))) };
}

export async function listReminders(client: UpstreamClient, input: { invoiceId: number }): Promise<Json> {
  return { reminders: rows(await client.get(idPath('/2.0/kb_invoice', input.invoiceId, 'invoiceId', '/kb_reminder'))) };
}

export async function listQuotes(client: UpstreamClient, input: DocumentListInput & { status?: QuoteStatusName }): Promise<Json> {
  const status = input.status ? QUOTE_STATUS[input.status] : undefined;
  return { quotes: await listOrSearch(client, '/2.0/kb_offer', documentConditions(input, status), input, 'id_desc') };
}

export async function getQuote(client: UpstreamClient, input: { quoteId: number }): Promise<Json> {
  return { quote: oneRecord(await client.get(idPath('/2.0/kb_offer', input.quoteId, 'quoteId')), input.quoteId) };
}

export async function listOrders(client: UpstreamClient, input: DocumentListInput & { status?: OrderStatusName }): Promise<Json> {
  const status = input.status ? ORDER_STATUS[input.status] : undefined;
  return { orders: await listOrSearch(client, '/2.0/kb_order', documentConditions(input, status), input, 'id_desc') };
}

export async function getOrder(client: UpstreamClient, input: { orderId: number }): Promise<Json> {
  return { order: oneRecord(await client.get(idPath('/2.0/kb_order', input.orderId, 'orderId')), input.orderId) };
}

// ---------------------------------------------------------------------------
// Purchase bills (API 4.0)

export async function listBills(
  client: UpstreamClient,
  input: {
    status?: (typeof BILL_STATUS_FILTERS)[number];
    supplierId?: number;
    from?: string;
    to?: string;
    dueFrom?: string;
    dueTo?: string;
    search?: string;
    page?: number;
    limit?: number;
  },
): Promise<Json> {
  const { rows: bills, paging: page } = pagedRows(
    await client.get('/4.0/purchase/bills', {
      status: input.status,
      supplier_id: input.supplierId,
      bill_date_start: input.from,
      bill_date_end: input.to,
      due_date_start: input.dueFrom,
      due_date_end: input.dueTo,
      search_term: input.search,
      page: input.page ?? 1,
      limit: input.limit ?? 50,
      order: 'desc',
      sort: 'bill_date',
    }),
  );
  return { bills, ...(page ? { paging: page } : {}) };
}

export async function getBill(client: UpstreamClient, input: { billId: string }): Promise<Json> {
  return { bill: oneRecord(await client.get(uuidPath('/4.0/purchase/bills', input.billId, 'billId')), input.billId) };
}

export async function listBillPayments(client: UpstreamClient, input: { billId: string; page?: number }): Promise<Json> {
  if (!isUuid(input.billId)) throw new Error('billId must be a UUID.');
  const answer = await client.get('/4.0/purchase/outgoing-payments', { bill_id: input.billId.toLowerCase(), page: input.page ?? 1, limit: 100 });
  const { rows: payments, paging: page } = pagedRows(answer);
  return { payments, ...(page ? { paging: page } : {}) };
}

// ---------------------------------------------------------------------------
// Items

export async function listItems(client: UpstreamClient, input: { search?: string; code?: string } & PageInput): Promise<Json> {
  return { items: await listOrSearch(client, '/2.0/article', [like('intern_name', input.search), like('intern_code', input.code)], input) };
}

export async function getItem(client: UpstreamClient, input: { itemId: number }): Promise<Json> {
  return { item: oneRecord(await client.get(idPath('/2.0/article', input.itemId, 'itemId')), input.itemId) };
}

// ---------------------------------------------------------------------------
// Projects and time

export async function listProjects(client: UpstreamClient, input: { search?: string; contactId?: number } & PageInput): Promise<Json> {
  return { projects: await listOrSearch(client, '/2.0/pr_project', [like('name', input.search), equals('contact_id', input.contactId)], input) };
}

export async function getProject(client: UpstreamClient, input: { projectId: number }): Promise<Json> {
  return { project: oneRecord(await client.get(idPath('/2.0/pr_project', input.projectId, 'projectId')), input.projectId) };
}

export async function listTimesheets(
  client: UpstreamClient,
  input: { projectId?: number; userId?: number; contactId?: number } & PageInput,
): Promise<Json> {
  return {
    timesheets: await listOrSearch(
      client,
      '/2.0/timesheet',
      [equals('pr_project_id', input.projectId), equals('user_id', input.userId), equals('contact_id', input.contactId)],
      input,
      'date_desc',
    ),
  };
}

export async function getTimesheet(client: UpstreamClient, input: { timesheetId: number }): Promise<Json> {
  return { timesheet: oneRecord(await client.get(idPath('/2.0/timesheet', input.timesheetId, 'timesheetId')), input.timesheetId) };
}

// ---------------------------------------------------------------------------
// Accounting (read only, except manual entries in changes.ts)

/** An account's own number in the chart of accounts ("1020", "3200.1"), or undefined for anything else. */
export function chartNumber(value: unknown): string | undefined {
  const text = typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? String(value) : value;
  return typeof text === 'string' && /^\d{1,10}(?:\.\d{1,4})?$/.test(text) ? text : undefined;
}

/**
 * The chart of accounts. `account_no` is left out of every answer, because elsewhere it is a bank account number; in
 * the chart of accounts it is the account's own number ("1020"), so it is given on here, and only in that form.
 */
export async function listAccounts(client: UpstreamClient, input: PageInput & { limit?: number }): Promise<Json> {
  const answer = await client.get('/2.0/accounts', { limit: input.limit ?? 2000, offset: input.offset ?? 0 });
  const accounts = rows(answer);
  return {
    accounts: accounts.map((account, index) => {
      const number = chartNumber((answer as Json[])[index]?.account_no);
      return number === undefined ? account : { ...account, account_no: number };
    }),
  };
}

export async function getJournal(
  client: UpstreamClient,
  input: { from?: string; to?: string; accountUuid?: string } & PageInput,
): Promise<Json> {
  if (input.accountUuid !== undefined && !isUuid(input.accountUuid)) throw new Error('accountUuid must be a UUID.');
  return {
    entries: rows(
      await client.get('/3.0/accounting/journal', {
        from: input.from,
        to: input.to,
        account_uuid: input.accountUuid?.toLowerCase(),
        limit: input.limit ?? 100,
        offset: input.offset ?? 0,
      }),
    ),
  };
}

export async function listManualEntries(client: UpstreamClient, input: PageInput): Promise<Json> {
  return { manualEntries: rows(await client.get('/3.0/accounting/manual_entries', paging(input))) };
}

export async function listTaxes(
  client: UpstreamClient,
  input: { scope?: 'active' | 'inactive'; types?: 'sales_tax' | 'pre_tax'; date?: string } & PageInput,
): Promise<Json> {
  const taxes = rows(await client.get('/3.0/taxes', { scope: input.scope, types: input.types, date: input.date, ...paging({ ...input, limit: input.limit ?? 500 }) }));
  return {
    taxes: taxes.map(tax => {
      // None of bexio's names is given on when it is an internal key ("lib.model.tax.ch.sales_tax_303.code").
      const { name: _internal, display_name: shown, code, ...rest } = tax;
      const name = taxName(tax);
      const display = typeof shown === 'string' && INTERNAL_NAME.test(shown.trim()) ? {} : shown === undefined ? {} : { display_name: shown };
      const ownCode = typeof code === 'string' && INTERNAL_NAME.test(code.trim()) ? {} : code === undefined ? {} : { code };
      return name === undefined ? { ...rest, ...ownCode, ...display } : { ...rest, ...ownCode, ...display, name };
    }),
  };
}

/** bexio's tax types in words. Another type is given with its underscores as spaces. */
const TAX_TYPE_WORDS: Readonly<Record<string, string>> = {
  sales_tax: 'sales tax',
  pre_tax_material: 'input tax on material and services',
  pre_tax_investment: 'input tax on investments and operating costs',
  pre_customs_tax_material: 'import tax on material and services',
  pre_customs_tax_investment: 'import tax on investments and operating costs',
  pre_regards_tax_material: 'acquisition tax on material and services',
  pre_regards_tax_investment: 'acquisition tax on investments and operating costs',
  net_tax: 'net tax rate',
  opted_net_tax: 'opted net tax rate',
  opted_sales_tax: 'opted sales tax',
  non_consideration_sales_tax: 'sales tax without consideration',
  not_taxable_turnover: 'turnover not subject to tax',
};

/** An internal name in bexio, such as "lib.model.tax.ch.sales_7_7.name": dotted words, no spaces. */
const INTERNAL_NAME = /^[a-z0-9_]+(?:\.[a-z0-9_]+){2,}$/i;

/**
 * A tax's name a person can read. bexio's `name` is an internal key ("lib.model.tax.ch.…"), and bexio documents
 * `display_name` as the name to show. When neither can be read, the name is built from the rate, the type and the
 * digit on the VAT form: "8.1% sales tax (303)".
 */
export function taxName(tax: Json): string | undefined {
  for (const candidate of [tax.display_name, tax.name]) {
    if (typeof candidate === 'string' && candidate.trim() !== '' && !INTERNAL_NAME.test(candidate.trim())) return candidate.trim();
  }
  const value = typeof tax.value === 'number' && Number.isFinite(tax.value) && tax.value >= 0 ? String(tax.value) : tax.value;
  const rate = typeof value === 'string' && /^\d{1,3}(?:\.\d{1,4})?$/.test(value) ? `${value}%` : undefined;
  const type = typeof tax.type === 'string' && /^[a-z_]{1,60}$/.test(tax.type) ? (TAX_TYPE_WORDS[tax.type] ?? tax.type.replace(/_/g, ' ')) : undefined;
  const digit = typeof tax.digit === 'number' && Number.isSafeInteger(tax.digit) ? String(tax.digit) : tax.digit;
  const form = typeof digit === 'string' && /^\d{3}(?:\.\d{3})?$/.test(digit) ? digit : undefined;
  const code = typeof tax.code === 'string' && /^[A-Za-z0-9]{1,20}$/.test(tax.code) ? tax.code : undefined;
  // Without a rate, type or code, the digit on the VAT form alone still names the tax.
  const label = [rate, type].filter(Boolean).join(' ') || code || (form ? 'tax' : undefined);
  if (!label) return undefined;
  return form ? `${label} (${form})` : label;
}

// ---------------------------------------------------------------------------
// Banking (read only)

/** bexio's kinds of bank account in words. */
const BANK_TYPE_WORDS: Readonly<Record<string, string>> = { bank: 'Bank account', cash: 'Cash' };

/**
 * A bank account with a name a person can read. bexio gives some accounts an internal key as their name
 * ("lib.model.bank_account.cash.name"); such a name is replaced by the kind of account and its currency
 * ("Cash CHF"), or left out when neither is known.
 */
export function readableBankAccount(account: Json): Json {
  const name = account.name;
  if (typeof name !== 'string' || !INTERNAL_NAME.test(name.trim())) return account;
  const { name: _internal, ...rest } = account;
  const type = typeof account.type === 'string' ? BANK_TYPE_WORDS[account.type.toLowerCase()] : undefined;
  const currency = typeof account.currency_code === 'string' && /^[A-Z]{3}$/.test(account.currency_code) ? account.currency_code : undefined;
  const readable = [type ?? (currency ? 'Account' : undefined), currency].filter(Boolean).join(' ');
  return readable === '' ? rest : { ...rest, name: readable };
}

export async function listBankAccounts(client: UpstreamClient, input: PageInput): Promise<Json> {
  return { bankAccounts: rows(await client.get('/3.0/banking/accounts', paging(input))).map(readableBankAccount) };
}

export async function getBankAccount(client: UpstreamClient, input: { bankAccountId: number }): Promise<Json> {
  return {
    bankAccount: readableBankAccount(
      oneRecord(await client.get(idPath('/3.0/banking/accounts', input.bankAccountId, 'bankAccountId')), input.bankAccountId),
    ),
  };
}

// ---------------------------------------------------------------------------
// Files

export async function listFiles(
  client: UpstreamClient,
  input: { archived?: 'all' | 'archived' | 'not_archived' } & PageInput,
): Promise<Json> {
  return {
    files: rows(await client.get('/3.0/files', { archived_state: input.archived ?? 'not_archived', offset: input.offset ?? 0, order_by: 'id_desc' })),
  };
}

export async function getFile(client: UpstreamClient, input: { fileId: number }): Promise<Json> {
  return { file: oneRecord(await client.get(idPath('/3.0/files', input.fileId, 'fileId')), input.fileId) };
}

export async function getFileUsage(client: UpstreamClient, input: { fileId: number }): Promise<Json> {
  return { usage: answered(await client.get(idPath('/3.0/files', input.fileId, 'fileId', '/usage'))) };
}
