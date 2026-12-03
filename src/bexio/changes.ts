import type { UpstreamClient } from './client.js';
import {
  answered,
  currentUserId,
  idPath,
  INVOICE_STATUS,
  oneRecord,
  ORDER_STATUS,
  QUOTE_STATUS,
  statusName,
  UnexpectedAnswerError,
  uuidPath,
  type Json,
} from './resources.js';
import { amountNumber, amountString, fromRappen, toRappen } from './values.js';

/**
 * Changes in the bexio API: the everyday work of a bookkeeper, a salesperson
 * and a project lead. After bexio's OpenAPI document (https://docs.bexio.com):
 *
 * - API 2.0 creates with `POST /2.0/<collection>` and changes one record with
 *   `POST /2.0/<collection>/{id}`; actions are `POST .../{id}/<action>`.
 * - An invoice is a draft (7) until it is issued; then pending (8), partly
 *   paid (16), paid (9), unpaid (31) or canceled (19). A quote is a draft (1),
 *   pending (2), confirmed (3) or declined (4). An order is pending (5),
 *   partly done (15), done (6) or canceled (21).
 * - A purchase bill (API 4.0) is a DRAFT until it is booked (BOOKED); then it
 *   is paid through outgoing payments.
 *
 * Every change to an existing record reads it first and checks its status;
 * a delete checks it right before the delete. Only a draft invoice, a draft
 * quote and a draft bill are ever deleted. No change takes bank details, and
 * no tool names a receiver of money or mail: a payment is registered in the
 * accounts, and a document is e-mailed to the contact's own address in bexio.
 */

/** Values left out of a body: undefined. */
function compact(value: Record<string, unknown>): Json {
  const out: Json = {};
  for (const [key, entry] of Object.entries(value)) if (entry !== undefined) out[key] = entry;
  return out;
}

/** The old values of the fields a change sets, for the answer. */
function before(record: Json, keys: readonly string[]): Json {
  const out: Json = {};
  for (const key of keys) out[key] = record[key] ?? null;
  return out;
}

function requireStatus(record: Json, table: Record<string, number>, allowed: readonly number[], what: string, action: string): void {
  const status = record.kb_item_status_id;
  if (typeof status !== 'number' || !allowed.includes(status)) {
    const names = allowed.map(id => statusName(table, id)).join(' or ');
    throw new Error(`Refused: the ${what} is ${statusName(table, status)}; only a ${what} that is ${names} can be ${action}. Nothing was changed.`);
  }
}

// ---------------------------------------------------------------------------
// Positions (lines) of sales documents

export interface PositionInput {
  type: 'custom' | 'item' | 'text';
  text?: string;
  quantity?: string;
  unitPrice?: string;
  itemId?: number;
  unitId?: number;
  accountId?: number;
  taxId?: number;
  discountPercent?: string;
}

function positions(lines: readonly PositionInput[]): Json[] {
  return lines.map(line => {
    if (line.type === 'text') return { type: 'KbPositionText', text: line.text ?? '', show_pos_nr: false };
    return compact({
      type: line.type === 'item' ? 'KbPositionArticle' : 'KbPositionCustom',
      article_id: line.type === 'item' ? line.itemId : undefined,
      text: line.text,
      amount: line.quantity ?? '1',
      unit_price: line.unitPrice === undefined ? undefined : amountString(line.unitPrice),
      unit_id: line.unitId,
      account_id: line.accountId,
      tax_id: line.taxId,
      discount_in_percent: line.discountPercent,
    });
  });
}

/** The fields of a sales document a tool may set. */
export interface DocumentInput {
  contactId?: number;
  contactSubId?: number | null;
  userId?: number;
  projectId?: number | null;
  title?: string | null;
  header?: string;
  footer?: string;
  currencyId?: number;
  languageId?: number;
  bankAccountId?: number;
  paymentTypeId?: number;
  taxMode?: 'including' | 'excluding' | 'exempt';
  validFrom?: string;
  validTo?: string;
  reference?: string | null;
  apiReference?: string | null;
  templateSlug?: string;
  lines?: PositionInput[];
}

const TAX_MODE = { including: 0, excluding: 1, exempt: 2 } as const;
/**
 * bexio's mwst_is_net for each tax mode. With mwst_type 0 ("including taxes") bexio still adds the tax to the prices
 * unless mwst_is_net is false, so a document made with including prices of 1.00 came to 1.10. It is sent with every
 * tax mode, so a mode set again never keeps the other mode's value.
 */
const TAX_IS_NET = { including: false, excluding: true, exempt: true } as const;

/** The bexio field each document input sets. */
const DOCUMENT_FIELDS: Record<string, string> = {
  contactId: 'contact_id',
  contactSubId: 'contact_sub_id',
  userId: 'user_id',
  projectId: 'pr_project_id',
  title: 'title',
  header: 'header',
  footer: 'footer',
  currencyId: 'currency_id',
  languageId: 'language_id',
  bankAccountId: 'bank_account_id',
  paymentTypeId: 'payment_type_id',
  taxMode: 'mwst_type',
  validFrom: 'is_valid_from',
  validTo: 'is_valid_to',
  reference: 'reference',
  apiReference: 'api_reference',
  templateSlug: 'template_slug',
};

function documentBody(input: DocumentInput, validToField: 'is_valid_to' | 'is_valid_until' | undefined): Json {
  return compact({
    contact_id: input.contactId,
    contact_sub_id: input.contactSubId,
    user_id: input.userId,
    pr_project_id: input.projectId,
    title: input.title,
    header: input.header,
    footer: input.footer,
    currency_id: input.currencyId,
    language_id: input.languageId,
    bank_account_id: input.bankAccountId,
    payment_type_id: input.paymentTypeId,
    mwst_type: input.taxMode === undefined ? undefined : TAX_MODE[input.taxMode],
    mwst_is_net: input.taxMode === undefined ? undefined : TAX_IS_NET[input.taxMode],
    is_valid_from: input.validFrom,
    ...(validToField ? { [validToField]: input.validTo } : {}),
    reference: input.reference,
    api_reference: input.apiReference,
    template_slug: input.templateSlug,
    positions: input.lines ? positions(input.lines) : undefined,
  });
}

function changedFields(input: Record<string, unknown>, validToField?: string): string[] {
  return Object.keys(input)
    .filter(key => input[key] !== undefined && Object.hasOwn(DOCUMENT_FIELDS, key))
    .map(key => (key === 'validTo' && validToField ? validToField : (DOCUMENT_FIELDS[key] as string)));
}

/**
 * The writable fields of a document (bexio's edit of an invoice, quote or order), sent again from the document as it
 * is unless the change sets them: bexio checks an edit against what is sent, so a field left out can be refused or
 * lost. The document number is not among them; bexio keeps it.
 */
const KEPT_ON_EDIT = [
  'title',
  'contact_id',
  'contact_sub_id',
  'user_id',
  'pr_project_id',
  'logopaper_id',
  'language_id',
  'bank_account_id',
  'currency_id',
  'payment_type_id',
  'header',
  'footer',
  'mwst_type',
  'mwst_is_net',
  'show_position_taxes',
  'is_valid_from',
  'is_valid_to',
  'is_valid_until',
  'reference',
  'api_reference',
  'template_slug',
];

/** The fields of a record to send again on an edit: those in `keys` that have a value (not null, not an empty text). */
function keptFrom(current: Json, keys: readonly string[]): Json {
  const out: Json = {};
  for (const key of keys) {
    const value = current[key];
    if (value !== undefined && value !== null && value !== '') out[key] = value;
  }
  return out;
}

function keptFields(current: Json): Json {
  return keptFrom(current, KEPT_ON_EDIT);
}

type DocumentKind = { path: string; name: string; table: Record<string, number>; validTo?: 'is_valid_to' | 'is_valid_until'; idName: string };

const INVOICE: DocumentKind = { path: '/2.0/kb_invoice', name: 'invoice', table: INVOICE_STATUS, validTo: 'is_valid_to', idName: 'invoiceId' };
const QUOTE: DocumentKind = { path: '/2.0/kb_offer', name: 'quote', table: QUOTE_STATUS, validTo: 'is_valid_until', idName: 'quoteId' };
const ORDER: DocumentKind = { path: '/2.0/kb_order', name: 'order', table: ORDER_STATUS, idName: 'orderId' };

async function current(client: UpstreamClient, kind: DocumentKind, id: number): Promise<Json> {
  return oneRecord(await client.get(idPath(kind.path, id, kind.idName)), id);
}

async function createDocument(client: UpstreamClient, kind: DocumentKind, input: DocumentInput): Promise<Json> {
  const userId = input.userId ?? (await currentUserId(client));
  return answered(await client.post(kind.path, documentBody({ ...input, userId }, kind.validTo)));
}

/** A sum bexio gave as a number or a decimal text, in Rappen; undefined for anything else. */
function sumRappen(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value * 100);
  if (typeof value === 'string' && /^-?\d{1,15}(?:\.\d{1,6})?$/.test(value.trim())) return Math.round(Number(value.trim()) * 100);
  return undefined;
}

/**
 * Our own note when a document with taxed lines has no tax: bexio adds VAT only when the company is registered for
 * VAT in bexio (a VAT number in the company's settings) and the document is not exempt (mwst_type 2).
 */
function taxNote(document: Json, lines: readonly PositionInput[] | undefined): Json {
  if (!lines?.some(line => line.taxId !== undefined)) return {};
  if (sumRappen(document.total_taxes) !== 0) return {};
  return {
    taxNote:
      document.mwst_type === TAX_MODE.exempt
        ? 'bexio added no VAT: the document is exempt from tax (taxMode exempt).'
        : "bexio added no VAT although lines have a tax: the company is most likely not registered for VAT in bexio (no VAT number in the company's settings, see get_company_profile mwst_nr), so bexio leaves VAT out. That is a setting in bexio, not something a tool here changes.",
  };
}

async function updateDocument(client: UpstreamClient, kind: DocumentKind, id: number, input: DocumentInput, editable: readonly number[]): Promise<Json> {
  const record = await current(client, kind, id);
  requireStatus(record, kind.table, editable, kind.name, 'changed');
  const body = { ...keptFields(record), ...documentBody(input, kind.validTo) };
  const answer = oneRecord(await client.post(idPath(kind.path, id, kind.idName), body), id);
  return { before: before(record, changedFields(input as Record<string, unknown>, kind.validTo)), [kind.name]: answer };
}

// ---------------------------------------------------------------------------
// Lines of a document that can still be changed (a draft invoice or quote, a pending order)

/** bexio's position types and the path of each on a document. Only custom, item and text lines are added or changed. */
const POSITION_PATHS: Readonly<Record<string, string>> = {
  KbPositionCustom: 'kb_position_custom',
  KbPositionArticle: 'kb_position_article',
  KbPositionText: 'kb_position_text',
  KbPositionDiscount: 'kb_position_discount',
  KbPositionSubtotal: 'kb_position_subtotal',
  KbPositionPagebreak: 'kb_position_pagebreak',
  KbPositionSubposition: 'kb_position_subposition',
};
const CHANGEABLE_POSITIONS = new Set(['KbPositionCustom', 'KbPositionArticle', 'KbPositionText']);
/** The writable fields of a line, sent again from the line as it is unless the change sets them. */
const POSITION_KEPT: Readonly<Record<string, readonly string[]>> = {
  KbPositionCustom: ['amount', 'unit_id', 'account_id', 'tax_id', 'text', 'unit_price', 'discount_in_percent', 'is_optional'],
  KbPositionArticle: ['amount', 'unit_id', 'account_id', 'tax_id', 'text', 'unit_price', 'discount_in_percent', 'is_optional', 'article_id'],
  KbPositionText: ['text', 'show_pos_nr'],
};
const LINE_TYPE: Readonly<Record<PositionInput['type'], string>> = { custom: 'KbPositionCustom', item: 'KbPositionArticle', text: 'KbPositionText' };

export interface LineChangeInput extends Partial<Omit<PositionInput, 'type'>> {
  action: 'add' | 'update' | 'remove';
  positionId?: number;
  type?: PositionInput['type'];
}

/** The line as bexio takes it, without its type (the type is in the path). */
function positionBody(line: PositionInput): Json {
  const { type: _type, ...body } = positions([line])[0] as Json;
  return body;
}

/** The fields an update of a line sets, as bexio names them. */
function positionChanges(change: LineChangeInput): Json {
  return compact({
    article_id: change.itemId,
    text: change.text,
    amount: change.quantity,
    unit_price: change.unitPrice === undefined ? undefined : amountString(change.unitPrice),
    unit_id: change.unitId,
    account_id: change.accountId,
    tax_id: change.taxId,
    discount_in_percent: change.discountPercent,
  });
}

/** Why a change of a line does not fit the line it names, or undefined. */
function lineRefusal(change: LineChangeInput, existing: Json | undefined, index: number): string | undefined {
  const at = `Line change ${index + 1}`;
  if (change.action === 'add') return undefined;
  if (!existing) return `${at}: the document has no line with positionId ${String(change.positionId)}. Read the document again (its positions) for the ids.`;
  const type = typeof existing.type === 'string' ? existing.type : '';
  if (change.action === 'remove') return Object.hasOwn(POSITION_PATHS, type) ? undefined : `${at}: that kind of line cannot be removed here.`;
  if (!CHANGEABLE_POSITIONS.has(type)) return `${at}: only a line with your own text and price, an item line or a text line can be changed here.`;
  if (type === 'KbPositionText' && Object.keys(positionChanges(change)).some(key => key !== 'text')) return `${at}: a text line only has a text.`;
  if (type !== 'KbPositionArticle' && change.itemId !== undefined) return `${at}: only an item line takes an itemId.`;
  return undefined;
}

async function changeLines(
  client: UpstreamClient,
  kind: DocumentKind,
  id: number,
  changes: readonly LineChangeInput[],
  editable: readonly number[],
): Promise<Json> {
  const record = await current(client, kind, id);
  requireStatus(record, kind.table, editable, kind.name, 'changed');
  const existing = new Map<number, Json>();
  for (const line of Array.isArray(record.positions) ? (record.positions as unknown[]) : []) {
    if (line && typeof line === 'object' && typeof (line as Json).id === 'number') existing.set((line as Json).id as number, line as Json);
  }
  // Every change is checked against the document before the first one is sent.
  changes.forEach((change, index) => {
    const refusal = lineRefusal(change, change.positionId === undefined ? undefined : existing.get(change.positionId), index);
    if (refusal) throw new Error(`Refused: ${refusal} Nothing was changed.`);
  });
  const base = idPath(kind.path, id, kind.idName);
  const done: Json[] = [];
  for (const [index, change] of changes.entries()) {
    try {
      if (change.action === 'add') {
        const line = { ...change, type: change.type as PositionInput['type'] } as PositionInput;
        const answer = answered(await client.post(`${base}/${POSITION_PATHS[LINE_TYPE[line.type]] as string}`, positionBody(line)));
        done.push({ line: index + 1, action: 'add', positionId: answer.id ?? null });
        continue;
      }
      const line = existing.get(change.positionId as number) as Json;
      const path = `${base}/${POSITION_PATHS[line.type as string] as string}/${change.positionId as number}`;
      if (change.action === 'remove') {
        await client.delete(path);
        done.push({ line: index + 1, action: 'remove', positionId: change.positionId as number });
        continue;
      }
      const body = { ...keptFrom(line, POSITION_KEPT[line.type as string] ?? []), ...positionChanges(change) };
      answered(await client.post(path, body));
      done.push({ line: index + 1, action: 'update', positionId: change.positionId as number, before: before(line, Object.keys(positionChanges(change))) });
    } catch (error) {
      // Nothing was sent yet: the call failed as a whole. Later on, what was done stays done, and the rest is not sent.
      if (index === 0) throw error;
      return {
        complete: false,
        [kind.idName]: id,
        done,
        stoppedAtLine: index + 1,
        why: error instanceof Error ? error.message : 'bexio API request failed.',
        notSent: changes.length - index - 1,
        hint: 'The lines under done were changed in bexio. The line at stoppedAtLine was not changed, and the lines after it were not sent. Read the document again before asking for the rest.',
      };
    }
  }
  // Every change was sent: a failed read of the new totals must not hide that, or a retry would add the lines twice.
  let totals: Json | null = null;
  try {
    const after = await current(client, kind, id);
    totals = { total_net: after.total_net ?? null, total_taxes: after.total_taxes ?? null, total: after.total ?? null };
  } catch {
    totals = null;
  }
  return { complete: true, [kind.idName]: id, done, totals };
}

async function deleteDraft(client: UpstreamClient, kind: DocumentKind, id: number, draft: number): Promise<Json> {
  const record = await current(client, kind, id);
  requireStatus(record, kind.table, [draft], kind.name, 'deleted');
  const answer = await client.delete(idPath(kind.path, id, kind.idName));
  const success = answer && typeof answer === 'object' && (answer as Json).success === true;
  return { deleted: success, before: before(record, ['document_nr', 'title', 'contact_id', 'total', 'kb_item_status_id']) };
}

async function documentAction(
  client: UpstreamClient,
  kind: DocumentKind,
  id: number,
  action: string,
  allowed: readonly number[],
  verb: string,
  body: unknown = {},
): Promise<Json> {
  const record = await current(client, kind, id);
  requireStatus(record, kind.table, allowed, kind.name, verb);
  const answer = await client.post(idPath(kind.path, id, kind.idName, `/${action}`), body);
  return { [kind.name]: answer && typeof answer === 'object' && !Array.isArray(answer) ? answered(answer) : { id }, documentNr: record.document_nr ?? null };
}

/** A text with bexio's link placeholder, which bexio requires in every e-mail it sends. */
function withNetworkLink(message: string | undefined, fallback: string): string {
  const text = message ?? fallback;
  return text.includes('[Network Link]') ? text : `${text}\n\n[Network Link]`;
}

/** The contact's own e-mail address in bexio: the only receiver a document is ever e-mailed to. */
async function contactEmail(client: UpstreamClient, contactId: unknown): Promise<string> {
  if (typeof contactId !== 'number') throw new Error('Refused: the document has no contact, so there is no address to send it to. Nothing was sent.');
  const contact = oneRecord(await client.get(idPath('/2.0/contact', contactId, 'contactId')), contactId);
  const mail = contact.mail;
  if (typeof mail !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail.trim())) {
    throw new Error('Refused: the contact has no e-mail address in bexio. Add it to the contact first. Nothing was sent.');
  }
  return mail.trim();
}

interface SendInput {
  subject?: string;
  message?: string;
  attachPdf?: boolean;
}

async function sendDocument(client: UpstreamClient, kind: DocumentKind, id: number, allowed: readonly number[], input: SendInput): Promise<Json> {
  const record = await current(client, kind, id);
  requireStatus(record, kind.table, allowed, kind.name, 'sent');
  const recipient = await contactEmail(client, record.contact_id);
  const title = typeof record.document_nr === 'string' ? record.document_nr : kind.name;
  await client.post(idPath(kind.path, id, kind.idName, '/send'), {
    recipient_email: recipient,
    subject: input.subject ?? title,
    message: withNetworkLink(input.message, `Please find ${kind.name} ${title} here:`),
    mark_as_open: false,
    attach_pdf: input.attachPdf ?? true,
  });
  return { sent: true, [kind.idName]: id, documentNr: record.document_nr ?? null, sentToContactAddress: true };
}

// ---------------------------------------------------------------------------
// Invoices

const OPEN_INVOICE = [INVOICE_STATUS.pending, INVOICE_STATUS.partial, INVOICE_STATUS.unpaid];

export async function createInvoice(client: UpstreamClient, input: DocumentInput): Promise<Json> {
  const invoice = await createDocument(client, INVOICE, input);
  return { invoice, ...taxNote(invoice, input.lines) };
}

export async function changeInvoiceLines(client: UpstreamClient, input: { invoiceId: number; changes: LineChangeInput[] }): Promise<Json> {
  return changeLines(client, INVOICE, input.invoiceId, input.changes, [INVOICE_STATUS.draft]);
}

/**
 * Cancel an issued invoice that is not paid (bexio's cancel): it stays in bexio with its number and history, marked
 * canceled, and its booking is reversed. Nothing is deleted.
 */
export async function cancelInvoice(client: UpstreamClient, input: { invoiceId: number }): Promise<Json> {
  const record = await current(client, INVOICE, input.invoiceId);
  requireStatus(record, INVOICE_STATUS, OPEN_INVOICE, 'invoice', 'canceled');
  await client.post(idPath(INVOICE.path, input.invoiceId, 'invoiceId', '/cancel'), {});
  const after = await current(client, INVOICE, input.invoiceId);
  return {
    canceled: after.kb_item_status_id === INVOICE_STATUS.canceled,
    invoiceId: input.invoiceId,
    documentNr: record.document_nr ?? null,
    status: statusName(INVOICE_STATUS, after.kb_item_status_id),
    before: before(record, ['kb_item_status_id', 'total', 'total_remaining_payments']),
  };
}

export async function updateInvoiceDraft(client: UpstreamClient, input: DocumentInput & { invoiceId: number }): Promise<Json> {
  const { invoiceId, ...fields } = input;
  return updateDocument(client, INVOICE, invoiceId, fields, [INVOICE_STATUS.draft]);
}

export async function deleteInvoiceDraft(client: UpstreamClient, input: { invoiceId: number }): Promise<Json> {
  return deleteDraft(client, INVOICE, input.invoiceId, INVOICE_STATUS.draft);
}

export async function issueInvoice(client: UpstreamClient, input: { invoiceId: number }): Promise<Json> {
  return documentAction(client, INVOICE, input.invoiceId, 'issue', [INVOICE_STATUS.draft], 'issued');
}

export async function markInvoiceSent(client: UpstreamClient, input: { invoiceId: number }): Promise<Json> {
  return documentAction(client, INVOICE, input.invoiceId, 'mark_as_sent', OPEN_INVOICE, 'marked as sent');
}

export async function sendInvoice(client: UpstreamClient, input: SendInput & { invoiceId: number }): Promise<Json> {
  return sendDocument(client, INVOICE, input.invoiceId, [...OPEN_INVOICE, INVOICE_STATUS.paid], input);
}

/** Register a payment received on an issued invoice: an entry in the accounts, no money moves. */
export async function registerInvoicePayment(
  client: UpstreamClient,
  input: { invoiceId: number; amount: string; date: string; bankAccountId?: number },
): Promise<Json> {
  const record = await current(client, INVOICE, input.invoiceId);
  requireStatus(record, INVOICE_STATUS, OPEN_INVOICE, 'invoice', 'given a payment');
  const answer = await client.post(
    idPath(INVOICE.path, input.invoiceId, 'invoiceId', '/payment'),
    compact({ value: amountString(input.amount), date: input.date, bank_account_id: input.bankAccountId }),
  );
  return { payment: answered(answer) };
}

export async function createReminder(client: UpstreamClient, input: { invoiceId: number }): Promise<Json> {
  const record = await current(client, INVOICE, input.invoiceId);
  requireStatus(record, INVOICE_STATUS, OPEN_INVOICE, 'invoice', 'reminded');
  return { reminder: answered(await client.post(idPath(INVOICE.path, input.invoiceId, 'invoiceId', '/kb_reminder'), {})) };
}

async function currentReminder(client: UpstreamClient, invoiceId: number, reminderId: number): Promise<Json> {
  return oneRecord(await client.get(idPath(INVOICE.path, invoiceId, 'invoiceId', `/kb_reminder/${reminderId}`)), reminderId);
}

export async function sendReminder(client: UpstreamClient, input: SendInput & { invoiceId: number; reminderId: number }): Promise<Json> {
  const invoice = await current(client, INVOICE, input.invoiceId);
  requireStatus(invoice, INVOICE_STATUS, OPEN_INVOICE, 'invoice', 'reminded');
  await currentReminder(client, input.invoiceId, input.reminderId);
  const recipient = await contactEmail(client, invoice.contact_id);
  const title = typeof invoice.document_nr === 'string' ? invoice.document_nr : 'invoice';
  await client.post(idPath(INVOICE.path, input.invoiceId, 'invoiceId', `/kb_reminder/${input.reminderId}/send`), {
    recipient_email: recipient,
    subject: input.subject ?? `Reminder: ${title}`,
    message: withNetworkLink(input.message, `A reminder for invoice ${title}:`),
  });
  return { sent: true, invoiceId: input.invoiceId, reminderId: input.reminderId, sentToContactAddress: true };
}

export async function markReminderSent(client: UpstreamClient, input: { invoiceId: number; reminderId: number }): Promise<Json> {
  await currentReminder(client, input.invoiceId, input.reminderId);
  await client.post(idPath(INVOICE.path, input.invoiceId, 'invoiceId', `/kb_reminder/${input.reminderId}/mark_as_sent`), {});
  return { markedAsSent: true, invoiceId: input.invoiceId, reminderId: input.reminderId };
}

// ---------------------------------------------------------------------------
// Quotes

export async function createQuote(client: UpstreamClient, input: DocumentInput): Promise<Json> {
  const quote = await createDocument(client, QUOTE, input);
  return { quote, ...taxNote(quote, input.lines) };
}

export async function changeQuoteLines(client: UpstreamClient, input: { quoteId: number; changes: LineChangeInput[] }): Promise<Json> {
  return changeLines(client, QUOTE, input.quoteId, input.changes, [QUOTE_STATUS.draft]);
}

export async function updateQuoteDraft(client: UpstreamClient, input: DocumentInput & { quoteId: number }): Promise<Json> {
  const { quoteId, ...fields } = input;
  return updateDocument(client, QUOTE, quoteId, fields, [QUOTE_STATUS.draft]);
}

export async function deleteQuoteDraft(client: UpstreamClient, input: { quoteId: number }): Promise<Json> {
  return deleteDraft(client, QUOTE, input.quoteId, QUOTE_STATUS.draft);
}

export async function issueQuote(client: UpstreamClient, input: { quoteId: number }): Promise<Json> {
  return documentAction(client, QUOTE, input.quoteId, 'issue', [QUOTE_STATUS.draft], 'issued');
}

export async function acceptQuote(client: UpstreamClient, input: { quoteId: number }): Promise<Json> {
  return documentAction(client, QUOTE, input.quoteId, 'accept', [QUOTE_STATUS.pending], 'accepted');
}

export async function declineQuote(client: UpstreamClient, input: { quoteId: number }): Promise<Json> {
  return documentAction(client, QUOTE, input.quoteId, 'reject', [QUOTE_STATUS.pending], 'declined');
}

export async function markQuoteSent(client: UpstreamClient, input: { quoteId: number }): Promise<Json> {
  return documentAction(client, QUOTE, input.quoteId, 'mark_as_sent', [QUOTE_STATUS.pending], 'marked as sent');
}

export async function sendQuote(client: UpstreamClient, input: SendInput & { quoteId: number }): Promise<Json> {
  return sendDocument(client, QUOTE, input.quoteId, [QUOTE_STATUS.pending, QUOTE_STATUS.confirmed], input);
}

export async function createOrderFromQuote(client: UpstreamClient, input: { quoteId: number }): Promise<Json> {
  const result = await documentAction(client, QUOTE, input.quoteId, 'order', [QUOTE_STATUS.pending, QUOTE_STATUS.confirmed], 'turned into an order');
  return { order: result.quote, fromQuote: input.quoteId };
}

export async function createInvoiceFromQuote(client: UpstreamClient, input: { quoteId: number }): Promise<Json> {
  const result = await documentAction(client, QUOTE, input.quoteId, 'invoice', [QUOTE_STATUS.pending, QUOTE_STATUS.confirmed], 'invoiced');
  return { invoice: result.quote, fromQuote: input.quoteId };
}

// ---------------------------------------------------------------------------
// Orders

export async function createOrder(client: UpstreamClient, input: DocumentInput): Promise<Json> {
  const order = await createDocument(client, ORDER, input);
  return { order, ...taxNote(order, input.lines) };
}

export async function changeOrderLines(client: UpstreamClient, input: { orderId: number; changes: LineChangeInput[] }): Promise<Json> {
  return changeLines(client, ORDER, input.orderId, input.changes, [ORDER_STATUS.pending]);
}

export async function updateOrder(client: UpstreamClient, input: DocumentInput & { orderId: number }): Promise<Json> {
  const { orderId, ...fields } = input;
  return updateDocument(client, ORDER, orderId, fields, [ORDER_STATUS.pending]);
}

export async function createInvoiceFromOrder(client: UpstreamClient, input: { orderId: number }): Promise<Json> {
  const result = await documentAction(client, ORDER, input.orderId, 'invoice', [ORDER_STATUS.pending, ORDER_STATUS.partial], 'invoiced');
  return { invoice: result.order, fromOrder: input.orderId };
}

// ---------------------------------------------------------------------------
// Contacts (no bank details exist on a contact in bexio's API)

export interface ContactInput {
  kind?: 'company' | 'person';
  name?: string;
  nameAddition?: string | null;
  number?: string | null;
  street?: string | null;
  houseNumber?: string | null;
  addressAddition?: string | null;
  postcode?: string | null;
  city?: string | null;
  countryId?: number | null;
  email?: string | null;
  emailSecond?: string | null;
  phone?: string | null;
  mobile?: string | null;
  website?: string | null;
  remarks?: string | null;
  languageId?: number | null;
  salutationId?: number | null;
  contactGroupIds?: number[];
  userId?: number;
  ownerId?: number;
}

const CONTACT_FIELDS: Record<keyof ContactInput, string> = {
  kind: 'contact_type_id',
  name: 'name_1',
  nameAddition: 'name_2',
  number: 'nr',
  street: 'street_name',
  houseNumber: 'house_number',
  addressAddition: 'address_addition',
  postcode: 'postcode',
  city: 'city',
  countryId: 'country_id',
  email: 'mail',
  emailSecond: 'mail_second',
  phone: 'phone_fixed',
  mobile: 'phone_mobile',
  website: 'url',
  remarks: 'remarks',
  languageId: 'language_id',
  salutationId: 'salutation_id',
  contactGroupIds: 'contact_group_ids',
  userId: 'user_id',
  ownerId: 'owner_id',
};

function contactBody(input: ContactInput): Json {
  const out: Json = {};
  for (const [key, field] of Object.entries(CONTACT_FIELDS)) {
    const value = (input as Record<string, unknown>)[key];
    if (value === undefined) continue;
    if (key === 'kind') out[field] = value === 'company' ? 1 : 2;
    else if (key === 'contactGroupIds') out[field] = (value as number[]).join(',');
    else out[field] = value;
  }
  return out;
}

export async function createContact(client: UpstreamClient, input: ContactInput & { kind: 'company' | 'person'; name: string }): Promise<Json> {
  const me = input.userId === undefined || input.ownerId === undefined ? await currentUserId(client) : undefined;
  const body = contactBody({ ...input, userId: input.userId ?? me, ownerId: input.ownerId ?? me });
  return { contact: answered(await client.post('/2.0/contact', body)) };
}

/**
 * bexio's edit of a contact changes only the fields sent, so only the fields the change gives are sent. One rule is
 * checked against what is sent: a house number or an address addition needs the street in the same edit, so the
 * contact's street goes with them when the change does not give one. Sending the whole contact again was refused
 * (HTTP 422) for a contact made through the API, even for a change of the street alone.
 */
const NEEDS_STREET = ['house_number', 'address_addition'];

export async function updateContact(client: UpstreamClient, input: ContactInput & { contactId: number }): Promise<Json> {
  const { contactId, ...fields } = input;
  const record = oneRecord(await client.get(idPath('/2.0/contact', contactId, 'contactId')), contactId);
  const keys = Object.keys(fields)
    .filter(key => (fields as Record<string, unknown>)[key] !== undefined && Object.hasOwn(CONTACT_FIELDS, key))
    .map(key => CONTACT_FIELDS[key as keyof ContactInput]);
  const changed = contactBody(fields);
  const needsStreet = !('street_name' in changed) && NEEDS_STREET.some(key => changed[key] !== undefined && changed[key] !== null);
  const body = needsStreet ? { ...keptFrom(record, ['street_name']), ...changed } : changed;
  const answer = oneRecord(await client.post(idPath('/2.0/contact', contactId, 'contactId'), body), contactId);
  return { before: before(record, keys), contact: answer };
}

// ---------------------------------------------------------------------------
// Items

export interface ItemInput {
  kind?: 'product' | 'service';
  code?: string;
  name?: string;
  description?: string | null;
  salePrice?: string | null;
  purchasePrice?: string | null;
  unitId?: number | null;
  salesTaxId?: number | null;
  purchaseTaxId?: number | null;
  salesAccountId?: number | null;
  purchaseAccountId?: number | null;
  supplierId?: number | null;
  remarks?: string | null;
}

const ITEM_FIELDS: Record<keyof ItemInput, string> = {
  kind: 'article_type_id',
  code: 'intern_code',
  name: 'intern_name',
  description: 'intern_description',
  salePrice: 'sale_price',
  purchasePrice: 'purchase_price',
  unitId: 'unit_id',
  salesTaxId: 'tax_income_id',
  purchaseTaxId: 'tax_expense_id',
  salesAccountId: 'account_id',
  purchaseAccountId: 'expense_account_id',
  supplierId: 'contact_id',
  remarks: 'remarks',
};

function itemBody(input: ItemInput): Json {
  const out: Json = {};
  for (const [key, field] of Object.entries(ITEM_FIELDS)) {
    const value = (input as Record<string, unknown>)[key];
    if (value === undefined) continue;
    if (key === 'kind') out[field] = value === 'product' ? 1 : 2;
    else if ((key === 'salePrice' || key === 'purchasePrice') && typeof value === 'string') out[field] = amountString(value);
    else out[field] = value;
  }
  return out;
}

export async function createItem(client: UpstreamClient, input: ItemInput & { code: string; name: string }): Promise<Json> {
  return { item: answered(await client.post('/2.0/article', { article_type_id: 2, ...itemBody(input) })) };
}

export async function updateItem(client: UpstreamClient, input: ItemInput & { itemId: number }): Promise<Json> {
  const { itemId, ...fields } = input;
  const record = oneRecord(await client.get(idPath('/2.0/article', itemId, 'itemId')), itemId);
  const keys = Object.keys(fields)
    .filter(key => (fields as Record<string, unknown>)[key] !== undefined && Object.hasOwn(ITEM_FIELDS, key))
    .map(key => ITEM_FIELDS[key as keyof ItemInput]);
  const answer = oneRecord(await client.post(idPath('/2.0/article', itemId, 'itemId'), itemBody(fields)), itemId);
  return { before: before(record, keys), item: answer };
}

// ---------------------------------------------------------------------------
// Projects

export interface ProjectInput {
  name?: string;
  contactId?: number;
  statusId?: number;
  typeId?: number;
  userId?: number;
  startDate?: string | null;
  endDate?: string | null;
  comment?: string;
}

const PROJECT_FIELDS: Record<keyof ProjectInput, string> = {
  name: 'name',
  contactId: 'contact_id',
  statusId: 'pr_state_id',
  typeId: 'pr_project_type_id',
  userId: 'user_id',
  startDate: 'start_date',
  endDate: 'end_date',
  comment: 'comment',
};

function projectBody(input: ProjectInput): Json {
  const out: Json = {};
  for (const [key, field] of Object.entries(PROJECT_FIELDS)) {
    const value = (input as Record<string, unknown>)[key];
    if (value === undefined) continue;
    // bexio takes project dates as date-times.
    out[field] = (key === 'startDate' || key === 'endDate') && typeof value === 'string' ? `${value} 00:00:00` : value;
  }
  return out;
}

export async function createProject(
  client: UpstreamClient,
  input: ProjectInput & { name: string; contactId: number; statusId: number; typeId: number },
): Promise<Json> {
  const userId = input.userId ?? (await currentUserId(client));
  return { project: answered(await client.post('/2.0/pr_project', projectBody({ ...input, userId }))) };
}

export async function updateProject(client: UpstreamClient, input: ProjectInput & { projectId: number }): Promise<Json> {
  const { projectId, ...fields } = input;
  const record = oneRecord(await client.get(idPath('/2.0/pr_project', projectId, 'projectId')), projectId);
  const keys = Object.keys(fields)
    .filter(key => (fields as Record<string, unknown>)[key] !== undefined && Object.hasOwn(PROJECT_FIELDS, key))
    .map(key => PROJECT_FIELDS[key as keyof ProjectInput]);
  // bexio needs the name, status, type, contact and user on every change of a project.
  const kept = compact({
    name: record.name,
    pr_state_id: record.pr_state_id,
    pr_project_type_id: record.pr_project_type_id,
    contact_id: record.contact_id,
    user_id: record.user_id,
  });
  const answer = oneRecord(await client.post(idPath('/2.0/pr_project', projectId, 'projectId'), { ...kept, ...projectBody(fields) }), projectId);
  return { before: before(record, keys), project: answer };
}

export async function archiveProject(client: UpstreamClient, input: { projectId: number; archive: boolean }): Promise<Json> {
  oneRecord(await client.get(idPath('/2.0/pr_project', input.projectId, 'projectId')), input.projectId);
  await client.post(idPath('/2.0/pr_project', input.projectId, 'projectId', input.archive ? '/archive' : '/reactivate'), {});
  return { projectId: input.projectId, archived: input.archive };
}

// ---------------------------------------------------------------------------
// Timesheets

export interface TimesheetInput {
  userId?: number;
  businessActivityId?: number;
  text?: string;
  billable?: boolean;
  date?: string;
  duration?: string;
  contactId?: number | null;
  projectId?: number | null;
  statusId?: number;
}

function timesheetBody(input: TimesheetInput): Json {
  return compact({
    user_id: input.userId,
    client_service_id: input.businessActivityId,
    text: input.text,
    allowable_bill: input.billable,
    contact_id: input.contactId,
    pr_project_id: input.projectId,
    status_id: input.statusId,
    tracking: input.date !== undefined && input.duration !== undefined ? { type: 'duration', date: input.date, duration: input.duration } : undefined,
  });
}

const TIMESHEET_FIELDS: Record<string, string> = {
  userId: 'user_id',
  businessActivityId: 'client_service_id',
  text: 'text',
  billable: 'allowable_bill',
  date: 'date',
  duration: 'duration',
  contactId: 'contact_id',
  projectId: 'pr_project_id',
  statusId: 'status_id',
};

export async function createTimesheet(
  client: UpstreamClient,
  input: TimesheetInput & { businessActivityId: number; date: string; duration: string },
): Promise<Json> {
  const userId = input.userId ?? (await currentUserId(client));
  return { timesheet: answered(await client.post('/2.0/timesheet', timesheetBody({ billable: true, ...input, userId }))) };
}

export async function updateTimesheet(client: UpstreamClient, input: TimesheetInput & { timesheetId: number }): Promise<Json> {
  const { timesheetId, ...fields } = input;
  const record = oneRecord(await client.get(idPath('/2.0/timesheet', timesheetId, 'timesheetId')), timesheetId);
  const keys = Object.keys(fields)
    .filter(key => (fields as Record<string, unknown>)[key] !== undefined && Object.hasOwn(TIMESHEET_FIELDS, key))
    .map(key => TIMESHEET_FIELDS[key] as string);
  // bexio needs the user, the activity and whether it is billable on every change, and the date with a duration.
  const date = fields.date ?? (typeof record.date === 'string' ? record.date : undefined);
  const duration = fields.duration ?? (typeof record.duration === 'string' ? record.duration : undefined);
  const body = {
    ...compact({ user_id: record.user_id, client_service_id: record.client_service_id, allowable_bill: record.allowable_bill }),
    ...timesheetBody({ ...fields, date, duration }),
  };
  const answer = oneRecord(await client.post(idPath('/2.0/timesheet', timesheetId, 'timesheetId'), body), timesheetId);
  return { before: before(record, keys), timesheet: answer };
}

// ---------------------------------------------------------------------------
// Manual entries (booked at once; never changed or deleted here)

export interface EntryLineInput {
  debitAccountId?: number;
  creditAccountId?: number;
  amount: string;
  description?: string;
  taxId?: number;
  taxAccountId?: number;
  currencyId?: number;
  currencyFactor?: number;
}

export async function createManualEntry(
  client: UpstreamClient,
  input: { type: 'single' | 'compound' | 'group'; date: string; referenceNr?: string; lines: EntryLineInput[] },
): Promise<Json> {
  const body = {
    type: `manual_${input.type}_entry`,
    date: input.date,
    ...compact({ reference_nr: input.referenceNr }),
    entries: input.lines.map(line =>
      compact({
        debit_account_id: line.debitAccountId,
        credit_account_id: line.creditAccountId,
        amount: amountNumber(line.amount),
        description: line.description,
        tax_id: line.taxId,
        tax_account_id: line.taxAccountId,
        currency_id: line.currencyId,
        currency_factor: line.currencyFactor,
      }),
    ),
  };
  return { manualEntry: answered(await client.post('/3.0/accounting/manual_entries', body)) };
}

/** Why the lines of a manual entry do not fit its type, or undefined. */
export function manualEntryRefusal(input: Record<string, unknown>): string | undefined {
  const lines = Array.isArray(input.lines) ? (input.lines as EntryLineInput[]) : [];
  const type = input.type;
  if (type === 'single') {
    if (lines.length !== 1) return 'A single entry has exactly one line.';
    const [line] = lines;
    if (!line?.debitAccountId || !line.creditAccountId) return 'A single entry needs both a debit and a credit account.';
    return toRappen(line.amount) > 0 ? undefined : 'The amount must be more than 0.';
  }
  if (type === 'group') {
    if (lines.length < 2) return 'A group entry needs at least two lines.';
    if (lines.some(line => !line.debitAccountId || !line.creditAccountId)) return 'Every line of a group entry needs both a debit and a credit account.';
    return lines.some(line => toRappen(line.amount) <= 0) ? 'Every amount must be more than 0.' : undefined;
  }
  if (type === 'compound') {
    if (lines.length < 2) return 'A compound entry needs at least two lines.';
    if (lines.some(line => !line.debitAccountId === !line.creditAccountId)) return 'Every line of a compound entry has either a debit or a credit account, not both.';
    if (lines.some(line => toRappen(line.amount) <= 0)) return 'Every amount must be more than 0.';
    const currencies = new Set(lines.map(line => `${line.currencyId ?? ''}:${line.currencyFactor ?? ''}`));
    if (currencies.size > 1) return 'Every line of a compound entry has the same currency and exchange rate, so the lines can be balanced.';
    const debit = lines.filter(line => line.debitAccountId).reduce((sum, line) => sum + toRappen(line.amount), 0);
    const credit = lines.filter(line => line.creditAccountId).reduce((sum, line) => sum + toRappen(line.amount), 0);
    return debit === credit ? undefined : 'The debit lines and the credit lines must add up to the same amount.';
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Purchase bills (API 4.0)

export interface BillLineInput {
  amount: string;
  title?: string;
  taxId?: number;
  accountId?: number;
}

export interface BillInput {
  supplierId?: number;
  responsibleUserId?: number;
  vendorRef?: string;
  title?: string;
  billDate?: string;
  dueDate?: string;
  currencyCode?: string;
  exchangeRate?: number;
  baseCurrencyAmount?: string;
  amountsIncludeTax?: boolean;
  total?: string;
  lines?: BillLineInput[];
  attachmentIds?: string[];
}

/** The supplier's address as a bill takes it, from the contact in bexio (never typed in by a caller). */
async function supplierAddress(client: UpstreamClient, supplierId: number): Promise<Json> {
  const contact = oneRecord(await client.get(idPath('/2.0/contact', supplierId, 'supplierId')), supplierId);
  const street = [contact.street_name, contact.house_number].filter(value => typeof value === 'string' && value !== '').join(' ');
  return compact({
    lastname_company: contact.name_1,
    firstname_suffix: typeof contact.name_2 === 'string' && contact.name_2 !== '' ? contact.name_2 : undefined,
    address_line: street || undefined,
    postcode: typeof contact.postcode === 'string' && contact.postcode !== '' ? contact.postcode : undefined,
    city: typeof contact.city === 'string' && contact.city !== '' ? contact.city : undefined,
    main_contact_id: supplierId,
    type: contact.contact_type_id === 2 ? 'PRIVATE' : 'COMPANY',
  });
}

function billLines(lines: readonly BillLineInput[]): Json[] {
  return lines.map((line, index) =>
    compact({ position: index, amount: amountNumber(line.amount), title: line.title, tax_id: line.taxId, booking_account_id: line.accountId }),
  );
}

async function currentBill(client: UpstreamClient, billId: string): Promise<Json> {
  return oneRecord(await client.get(uuidPath('/4.0/purchase/bills', billId, 'billId')), billId);
}

function requireBillStatus(bill: Json, allowed: readonly string[], action: string): void {
  const status = typeof bill.status === 'string' ? bill.status : 'another status';
  if (!allowed.includes(status)) {
    throw new Error(`Refused: the bill is ${status}; only a bill that is ${allowed.join(' or ')} can be ${action}. Nothing was changed.`);
  }
}

/** A sum in Rappen as the number a bill's amount takes, proven exact. */
function billAmount(rappen: number): number {
  return amountNumber(fromRappen(rappen));
}

/** An amount bexio returned on a bill (a number with at most two decimals) in Rappen. */
function returnedRappen(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 100) : 0;
}

const NET_NEEDS_TOTAL =
  "Refused: when the amounts on the lines are without tax, give the bill's total with tax (total); this server does not work out the tax. Nothing was changed.";

export async function createBill(
  client: UpstreamClient,
  input: BillInput & { supplierId: number; billDate: string; dueDate: string; currencyCode: string; lines: BillLineInput[] },
): Promise<Json> {
  const manual = input.total !== undefined;
  // Net lines do not add up to the bill's amount (which includes tax), so the total is asked for.
  if (input.amountsIncludeTax === false && !manual) throw new Error(NET_NEEDS_TOTAL);
  const responsible = input.responsibleUserId ?? (await currentUserId(client));
  const lineTotal = input.lines.reduce((sum, line) => sum + toRappen(line.amount), 0);
  const body = compact({
    supplier_id: input.supplierId,
    contact_partner_id: responsible,
    vendor_ref: input.vendorRef,
    title: input.title,
    bill_date: input.billDate,
    due_date: input.dueDate,
    manual_amount: manual,
    amount_man: manual ? amountNumber(input.total as string) : undefined,
    amount_calc: manual ? undefined : billAmount(lineTotal),
    currency_code: input.currencyCode,
    exchange_rate: input.exchangeRate,
    base_currency_amount: input.baseCurrencyAmount === undefined ? undefined : amountNumber(input.baseCurrencyAmount),
    item_net: !(input.amountsIncludeTax ?? true),
    attachment_ids: input.attachmentIds ?? [],
    address: await supplierAddress(client, input.supplierId),
    line_items: billLines(input.lines),
    discounts: [],
  });
  return { bill: answered(await client.post('/4.0/purchase/bills', body)) };
}

/** The fields of a bill as a full update (PUT) takes them, from the bill as it is. */
const BILL_KEPT = [
  'document_no',
  'supplier_id',
  'vendor_ref',
  'title',
  'contact_partner_id',
  'bill_date',
  'due_date',
  'amount_man',
  'amount_calc',
  'manual_amount',
  'currency_code',
  'exchange_rate',
  'base_currency_amount',
  'item_net',
  'split_into_line_items',
  'purchase_order_id',
  'attachment_ids',
  'address',
];

export async function updateBillDraft(client: UpstreamClient, input: BillInput & { billId: string }): Promise<Json> {
  const { billId, ...fields } = input;
  const bill = await currentBill(client, billId);
  requireBillStatus(bill, ['DRAFT'], 'changed');
  // The payment details of a bill hold a receiver's bank account; this server never sends them, so a full update
  // would drop them. Such a bill is changed in bexio.
  if (bill.payment !== undefined && bill.payment !== null) {
    throw new Error('Refused: the bill has payment details, which this server never sends. Change it in bexio. Nothing was changed.');
  }
  const kept: Json = {};
  for (const key of BILL_KEPT) if (bill[key] !== undefined && bill[key] !== null) kept[key] = bill[key];
  // Lines and discounts that stay keep their id, so bexio changes them instead of making new ones.
  const lines = Array.isArray(bill.line_items)
    ? (bill.line_items as Json[]).map(line =>
        compact({ id: line.id, position: line.position, amount: line.amount, title: line.title, tax_id: line.tax_id, booking_account_id: line.booking_account_id }),
      )
    : [];
  const discounts = Array.isArray(bill.discounts) ? (bill.discounts as Json[]).map(entry => compact({ id: entry.id, position: entry.position, amount: entry.amount })) : [];
  const newLines = fields.lines ? billLines(fields.lines) : undefined;
  const finalLines = newLines ?? lines;
  const manual = fields.total !== undefined ? true : fields.lines !== undefined ? false : undefined;
  const finalManual = manual ?? bill.manual_amount === true;
  const finalNet = fields.amountsIncludeTax !== undefined ? !fields.amountsIncludeTax : bill.item_net === true;
  // The bill's amount is worked out from the lines only when it is not given; that needs lines with tax and no
  // discounts, and it is worked out again whenever the lines or their kind change.
  let amountCalc: number | undefined;
  if (!finalManual && (newLines !== undefined || fields.amountsIncludeTax !== undefined)) {
    if (finalNet) throw new Error(NET_NEEDS_TOTAL);
    if (discounts.length > 0) {
      throw new Error("Refused: the bill has discounts, so give the bill's total (total). Nothing was changed.");
    }
    amountCalc = billAmount(
      newLines !== undefined
        ? (fields.lines as BillLineInput[]).reduce((sum, line) => sum + toRappen(line.amount), 0)
        : lines.reduce((sum, line) => sum + returnedRappen(line.amount), 0),
    );
  }
  const body = {
    ...kept,
    split_into_line_items: finalLines.length > 1 || discounts.length > 0,
    line_items: finalLines,
    discounts,
    attachment_ids: fields.attachmentIds ?? kept.attachment_ids ?? [],
    ...(fields.supplierId !== undefined ? { address: await supplierAddress(client, fields.supplierId) } : {}),
    ...compact({
      supplier_id: fields.supplierId,
      contact_partner_id: fields.responsibleUserId,
      vendor_ref: fields.vendorRef,
      title: fields.title,
      bill_date: fields.billDate,
      due_date: fields.dueDate,
      currency_code: fields.currencyCode,
      exchange_rate: fields.exchangeRate,
      base_currency_amount: fields.baseCurrencyAmount === undefined ? undefined : amountNumber(fields.baseCurrencyAmount),
      item_net: fields.amountsIncludeTax === undefined ? undefined : !fields.amountsIncludeTax,
      manual_amount: manual,
      amount_man: fields.total === undefined ? undefined : amountNumber(fields.total),
      amount_calc: amountCalc,
    }),
  };
  const changed = Object.keys(fields).filter(key => (fields as Record<string, unknown>)[key] !== undefined);
  const answer = oneRecord(await client.put(uuidPath('/4.0/purchase/bills', billId, 'billId'), body), billId);
  return { before: before(bill, changed.map(key => BILL_FIELD_NAMES[key] ?? key)), bill: answer };
}

const BILL_FIELD_NAMES: Record<string, string> = {
  supplierId: 'supplier_id',
  responsibleUserId: 'contact_partner_id',
  vendorRef: 'vendor_ref',
  title: 'title',
  billDate: 'bill_date',
  dueDate: 'due_date',
  currencyCode: 'currency_code',
  exchangeRate: 'exchange_rate',
  baseCurrencyAmount: 'base_currency_amount',
  amountsIncludeTax: 'item_net',
  total: 'amount_man',
  lines: 'line_items',
  attachmentIds: 'attachment_ids',
};

export async function deleteBillDraft(client: UpstreamClient, input: { billId: string }): Promise<Json> {
  const bill = await currentBill(client, input.billId);
  requireBillStatus(bill, ['DRAFT'], 'deleted');
  await client.delete(uuidPath('/4.0/purchase/bills', input.billId, 'billId'));
  return { deleted: true, before: before(bill, ['document_no', 'title', 'supplier_id', 'status', 'currency_code']) };
}

/** Why bexio would refuse to book the bill, from its documented rules that can be seen on the bill, or undefined. */
export function bookingRefusal(bill: Json): string | undefined {
  if (typeof bill.document_no !== 'string' || bill.document_no.trim() === '') {
    return 'the bill has no document number (document_no), and bexio books only a bill with one. Give it one in bexio';
  }
  const lines = Array.isArray(bill.line_items) ? (bill.line_items as Json[]) : [];
  if (lines.length === 0) return 'the bill has no lines';
  const missing = lines.findIndex(line => typeof line.booking_account_id !== 'number');
  if (missing >= 0) return `line ${missing + 1} has no expense account; give every line an accountId with update_bill_draft (list_accounts)`;
  if (typeof bill.bill_date === 'string' && typeof bill.due_date === 'string' && bill.due_date < bill.bill_date) return 'the due date is before the bill date';
  return undefined;
}

export async function bookBill(client: UpstreamClient, input: { billId: string }): Promise<Json> {
  const bill = await currentBill(client, input.billId);
  requireBillStatus(bill, ['DRAFT'], 'booked');
  const refusal = bookingRefusal(bill);
  if (refusal) throw new Error(`Refused: ${refusal}. Nothing was changed.`);
  const answer = await client.put(uuidPath('/4.0/purchase/bills', input.billId, 'billId', '/bookings/BOOKED'), {});
  return { bill: answer && typeof answer === 'object' && !Array.isArray(answer) ? answered(answer) : { id: input.billId.toLowerCase(), status: 'BOOKED' } };
}

/**
 * Register on a booked bill a payment that was made outside bexio (MANUAL):
 * an entry in the accounts against one of the company's own bank or cash
 * accounts. No payment is ordered and no receiver is named.
 */
export async function registerBillPayment(
  client: UpstreamClient,
  input: { billId: string; amount: string; date: string; bankAccountId: number; note?: string },
): Promise<Json> {
  const bill = await currentBill(client, input.billId);
  if (bill.status === 'DRAFT' || bill.status === 'PAID') {
    throw new Error(`Refused: the bill is ${String(bill.status)}; a payment can only be registered on a booked bill that is not paid. Nothing was changed.`);
  }
  if (typeof bill.currency_code !== 'string') throw new UnexpectedAnswerError();
  const rate = typeof bill.exchange_rate === 'number' && bill.exchange_rate > 0 ? bill.exchange_rate : 1;
  const answer = await client.post(
    '/4.0/purchase/outgoing-payments',
    compact({
      bill_id: input.billId.toLowerCase(),
      payment_type: 'MANUAL',
      execution_date: input.date,
      amount: amountNumber(input.amount),
      currency_code: bill.currency_code,
      exchange_rate: rate,
      sender_bank_account_id: input.bankAccountId,
      is_salary_payment: false,
      note: input.note,
    }),
  );
  return { payment: answered(answer) };
}

// ---------------------------------------------------------------------------
// Files

/** The file types a file may be uploaded as. */
export const FILE_TYPES = {
  'application/pdf': ['pdf'],
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/gif': ['gif'],
  'image/tiff': ['tif', 'tiff'],
  'text/plain': ['txt'],
  'text/csv': ['csv'],
  'application/xml': ['xml'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['xlsx'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['docx'],
} as const satisfies Record<string, readonly string[]>;

export type FileType = keyof typeof FILE_TYPES;

/** Standard base64 (with padding), decoded strictly: anything that does not encode back to the same text is refused. */
export function decodeBase64(value: string): Uint8Array | undefined {
  const text = value.replace(/\s+/g, '');
  if (text.length === 0 || text.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return undefined;
  const bytes = Buffer.from(text, 'base64');
  return bytes.toString('base64') === text ? new Uint8Array(bytes) : undefined;
}

export async function uploadFile(
  client: UpstreamClient,
  input: { fileName: string; contentType: FileType; contentBase64: string },
): Promise<Json> {
  const bytes = decodeBase64(input.contentBase64);
  if (!bytes) throw new Error('contentBase64 is not valid base64. Nothing was sent.');
  const extension = input.fileName.split('.').pop()?.toLowerCase() ?? '';
  if (!(FILE_TYPES[input.contentType] as readonly string[]).includes(extension)) {
    throw new Error('The file name must end in an extension that matches contentType. Nothing was sent.');
  }
  const answer = await client.postFile('/3.0/files', bytes, input.fileName, input.contentType);
  const files = Array.isArray(answer) ? answer : [answer];
  const first = files[0];
  if (!first || typeof first !== 'object') throw new UnexpectedAnswerError();
  return { file: answered(first) };
}
