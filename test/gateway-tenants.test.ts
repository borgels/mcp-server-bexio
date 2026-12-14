import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API_KEY_HEADER, BexioClient } from '../src/bexio/client.js';
import { createBexioGateway, bexioGatewayTools, bexioToolCatalog, type GatewayJsonObject } from '../src/gateway.js';
import { BEXIO_TOOLS, pseudonym } from '../src/tools/bexio.js';
import { accessTokenFor, rotatedFor, BASE, CLIENT_ID, CLIENT_SECRET, TOKEN_URL, auditLines, connect, stubFetch, texts, testGateway, testClient, withToken, CONTACT_CREATED, API, ME, g } from './helpers.js';

const originalEnv = { ...process.env };
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bexio-mcp-'));
  for (const name of Object.keys(process.env)) {
    if (name.startsWith('BEXIO_')) {
      delete process.env[name];
    }
  }
});

afterEach(() => {
  process.env = { ...originalEnv };
  rmSync(dir, { recursive: true, force: true });
});

/** Placeholder credentials, built at runtime: long enough to be redacted by value. */
const fakeKey = (label: string) => `${label}-${'x'.repeat(12)}`;
// Keys with no piece of six characters in common: an audit record also has any such piece of its own key redacted.
const KEY_A = 'omega-0123456789-kq'; // gitleaks:allow (a test value, not a key)
const KEY_B = 'bravo-zyxwvutsrq-MP';
const ENV_KEY = 'envkey-ABCDEFGHIJ-77'; // gitleaks:allow (a test value, not a key)

/** Upstream that answers every request with an error body echoing `echo`. */
function echoingFetch(echo: string) {
  return vi.fn(
    async () =>
      new Response(`upstream rejected credentials ${echo}`, { status: 400, headers: { 'content-type': 'text/plain' } }),
  ) as unknown as typeof fetch;
}

function headersOf(init?: RequestInit): Record<string, string> {
  return (init?.headers ?? {}) as Record<string, string>;
}

describe('explicit gateway credentials', () => {
  const base = { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET };
  it('requires the client id and secret and the refresh token, and ignores the environment', () => {
    process.env.BEXIO_CLIENT_ID = CLIENT_ID;
    process.env.BEXIO_CLIENT_SECRET = CLIENT_SECRET;
    process.env.BEXIO_REFRESH_TOKEN = ENV_KEY;

    expect(() => createBexioGateway({ ...base } as never)).toThrow(/requires options\.refreshToken/);
    expect(() => createBexioGateway({ ...base, refreshToken: '  ' })).toThrow(/requires options\.refreshToken/);
    expect(() => createBexioGateway({ ...base, clientSecret: '', refreshToken: KEY_A })).toThrow(/requires options\.clientSecret/);
    expect(() => createBexioGateway({ ...base, clientId: undefined, refreshToken: KEY_A } as never)).toThrow(/requires options\.clientId/);
    expect(() => createBexioGateway({ ...base, clientId: 'with space', refreshToken: KEY_A })).toThrow(/requires options\.clientId/);
    expect(() => createBexioGateway({ ...base, clientId: 'with:colon', refreshToken: KEY_A })).toThrow(/requires options\.clientId/);
    expect(() => createBexioGateway({ ...base, refreshToken: CLIENT_SECRET })).toThrow();
    expect(() => createBexioGateway(undefined as never)).toThrow(/requires options\.clientSecret/);
  });

  it('checks the connection with the person and the company, and no tool takes a company', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) =>
      String(input).endsWith('/3.0/users/me') ? Response.json(ME) : Response.json([{ id: 1, name: 'Testfirma AG', legal_form: 'corporation' }]),
    );
    const gw = testGateway({ accessToken: KEY_A, fetchImpl });
    const result = await gw.callTool('check_connection', {});
    expect(result.structuredContent).toMatchObject({ connected: true, company: { name: 'Testfirma AG' }, userId: 7 });
    expect(JSON.stringify(result)).not.toContain('test@example.invalid');
    // No tool takes a company: an argument naming one is refused before anything is sent.
    expect((await gw.callTool('list_invoices', { companyId: 99 })).isError).toBe(true);
    expect(bexioGatewayTools.some(tool => 'companyId' in ((tool.inputSchema.properties as object | undefined) ?? {}))).toBe(false);
  });

  it('gives a reason when bexio refuses to show the company', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"message":"Jane Doe"}', { status: 403, headers: { 'content-type': 'application/json' } }));
    const result = await testGateway({ accessToken: KEY_A, fetchImpl }).callTool('check_connection', {});
    expect(result.structuredContent).toMatchObject({ connected: false, reason: 'no_permission', httpStatus: 403 });
    expect(JSON.stringify(result)).not.toContain('Jane Doe');
  });

  it('gives a reason when bexio refuses the refresh token', async () => {
    const fetchImpl = (async () => new Response('{"error":"invalid_grant"}', { status: 400 })) as typeof fetch;
    const gw = createBexioGateway({ ...base, refreshToken: KEY_A, fetchImpl });
    const result = await gw.callTool('check_connection', {});
    expect(result.structuredContent).toMatchObject({ connected: false, reason: 'access_refused', httpStatus: 400 });
    expect(JSON.stringify(result)).not.toContain('invalid_grant');
  });

  it('hands the host each new refresh token, as bexio rotates them', async () => {
    const saved: string[] = [];
    const fetchImpl = stubFetch({ [`GET ${API}/article/${12}`]: { body: { id: 12 } } });
    const gw = createBexioGateway({ ...base, refreshToken: KEY_A, fetchImpl: withToken(fetchImpl), onRefreshToken: token => void saved.push(token) });
    await gw.callTool('get_item', { itemId: 12 });
    expect(saved).toEqual([rotatedFor(KEY_A)]);
  });

  it('never reads credential variables from process.env, even when they are set', async () => {
    const reads = new Set<string>();
    const env = {
      ...process.env,
      BEXIO_TENANT_ID: '0000bbbb-0000-4000-8000-00000000abcd',
      BEXIO_CLIENT_ID: 'env-client',
      BEXIO_CLIENT_SECRET: 'env-secret-0123456789', // gitleaks:allow (a test value, not a key)
      BEXIO_REFRESH_TOKEN: ENV_KEY,
      BEXIO_BASE_URL: BASE,
    };
    process.env = new Proxy(env, {
      get(target, property, receiver) {
        if (typeof property === 'string') {
          reads.add(property);
        }
        return Reflect.get(target, property, receiver);
      },
    });

    expect(() => createBexioGateway({ clientId: CLIENT_ID } as never)).toThrow(/requires options.clientSecret/);

    const fetchImpl = stubFetch({ [`GET ${API}/article/${12}`]: { body: { id: 12 } } });
    const gw = createBexioGateway({ ...base, refreshToken: KEY_A, fetchImpl: withToken(fetchImpl) });
    const result = await gw.callTool('get_item', { itemId: 12 });
    expect(result.isError).toBeUndefined();
    expect(headersOf(fetchImpl.mock.calls[0]?.[1])[API_KEY_HEADER]).toBe(`Bearer ${accessTokenFor(KEY_A)}`);

    for (const name of [
      'BEXIO_TENANT_ID',
      'BEXIO_CLIENT_ID',
      'BEXIO_CLIENT_SECRET',
      'BEXIO_REFRESH_TOKEN',
      'BEXIO_BASE_URL',
      'BEXIO_TOKEN_URL',
    ]) {
      expect(reads.has(name), name).toBe(false);
    }
  });

  it('still reads credentials from the environment in the standalone client', async () => {
    process.env.BEXIO_CLIENT_ID = 'env-client';
    process.env.BEXIO_CLIENT_SECRET = 'env-secret-0123456789'; // gitleaks:allow (a test value, not a key)
    process.env.BEXIO_REFRESH_TOKEN = ENV_KEY;
    const token = vi.fn(async (_input: unknown, init?: RequestInit) => {
      // The app's client id and secret go in the form body, as bexio's token endpoint takes them.
      expect(String(init?.body)).toBe(
        `grant_type=refresh_token&refresh_token=${ENV_KEY}&client_id=env-client&client_secret=env-secret-0123456789`, // gitleaks:allow (a test value, not a key)
      );
      expect((init?.headers as Record<string, string>).Authorization).toBeUndefined();
      return Response.json({ access_token: accessTokenFor(ENV_KEY), expires_in: 1800 });
    });
    const api = vi.fn(async () => Response.json({}));
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) =>
      String(input) === TOKEN_URL ? token(input, init) : api()) as typeof fetch;
    await new BexioClient({ fetchImpl }).get(`/2.0/article/${1}`);
    expect(token).toHaveBeenCalledTimes(1);
    expect(api).toHaveBeenCalledTimes(1);
  });
});

describe('per-instance redaction', () => {
  it('redacts each instance’s own key in its tool results', async () => {
    const a = testGateway({ accessToken: KEY_A, baseUrl: BASE, fetchImpl: echoingFetch(KEY_A) });
    const b = testGateway({ accessToken: KEY_B, baseUrl: BASE, fetchImpl: echoingFetch(KEY_B) });

    const resultA = texts(await a.callTool('get_item', { itemId: 12 })).join(' ');
    const resultB = texts(await b.callTool('get_item', { itemId: 12 })).join(' ');
    // The echoing error body is never read into the result; the key is not there in any form.
    expect(resultA).not.toContain(KEY_A);
    expect(resultB).not.toContain(KEY_B);
  });

  it('keeps redactors separate: an instance holds only its own secrets', () => {
    const a = testClient({ accessToken: KEY_A, baseUrl: BASE, credentialEnv: {} });
    const b = testClient({ accessToken: KEY_B, baseUrl: BASE, credentialEnv: {} });
    expect(a.redactor.hasSecret(KEY_A)).toBe(true);
    expect(a.redactor.hasSecret(KEY_B)).toBe(false);
    expect(b.redactor.hasSecret(KEY_B)).toBe(true);
    expect(b.redactor.hasSecret(KEY_A)).toBe(false);
    // B neither knows nor needs A's key: its text is only redacted for its own.
    expect(b.redactor.redact(`a=${KEY_A} b ${KEY_B}`)).toBe(`a=${KEY_A} b ‹redacted›`);
  });

  it('does not accumulate keys of earlier instances', () => {
    for (let index = 0; index < 200; index += 1) {
      testGateway({ accessToken: `short-lived-key-${index}`, baseUrl: BASE });
    }
    const fresh = testClient({ accessToken: KEY_A, baseUrl: BASE, credentialEnv: {} });
    expect(fresh.redactor.redact('short-lived-key-7')).toBe('short-lived-key-7');
  });

  it('redacts audit records with the key of the instance that ran the call', async () => {
    process.env.BEXIO_AUDIT_LOG = join(dir, 'audit.jsonl');
    const failing = (key: string) =>
      vi.fn(async () => {
        throw new TypeError(`connection refused while sending ${key}`);
      }) as unknown as typeof fetch;
    const a = testGateway({ accessToken: KEY_A, baseUrl: BASE, fetchImpl: failing(KEY_A), maxAttempts: 1 });
    const b = testGateway({ accessToken: KEY_B, baseUrl: BASE, fetchImpl: failing(KEY_B), maxAttempts: 1 });
    await a.callTool('get_item', { itemId: 12 }, { requestId: 'a' });
    await b.callTool('get_item', { itemId: 12 }, { requestId: 'b' });

    const errors = auditLines(process.env.BEXIO_AUDIT_LOG).filter(line => line.action === 'error');
    expect(errors.map(line => line.requestId)).toEqual([pseudonym('a'), pseudonym('b')]);
    const log = JSON.stringify(errors);
    expect(log).not.toContain(KEY_A);
    expect(log).not.toContain(KEY_B);
  });

  it('redacts with the server client’s key on the MCP path', async () => {
    const tool = BEXIO_TOOLS.find(t => t.name === 'bexio_get_item')!;
    const original = tool.handler;
    tool.handler = async () => {
      throw new Error('failed with test-api-key-0001');
    };
    try {
      const { mcpClient } = await connect();
      const result = await mcpClient.callTool({ name: 'bexio_get_item', arguments: { itemId: 12 } });
      expect(texts(result).join(' ')).not.toContain('test-api-key-0001');
    } finally {
      tool.handler = original;
    }
  });

  it('lets a dropped instance and its key be garbage collected', async () => {
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    let gateway: ReturnType<typeof createBexioGateway> | undefined = testGateway({
      accessToken: fakeKey('collectable'),
      baseUrl: BASE,
    });
    const ref = new WeakRef(gateway);
    gateway = undefined;
    for (let attempt = 0; attempt < 10 && ref.deref(); attempt += 1) {
      await new Promise(resolve => setImmediate(resolve));
      gc();
    }
    expect(ref.deref()).toBeUndefined();
  });
});

/** Records read back after they are made, by the name of the path segment. */
const READ_BACK: Record<string, string> = { contactId: '21', supplierId: '21' };

const line = { type: 'custom', text: 'Beratung', quantity: '2', unitPrice: '150.00', taxId: 16, accountId: 3200 };

/** Sample input per tool, used to check each tool's declared upstream requests. */
const SAMPLE_INPUTS: Record<string, GatewayJsonObject> = {
  check_connection: {},
  get_company_profile: {},
  list_users: {},
  list_settings: { list: 'units' },
  list_contacts: { search: 'Muster', kind: 'company' },
  get_contact: { contactId: 21 },
  create_contact: { kind: 'company', name: 'Neue Kundin AG', email: 'kontakt@eksempel.test' },
  update_contact: { contactId: 21, email: 'ny@eksempel.test' },
  list_invoices: { status: 'pending', from: '2026-01-01', to: '2026-03-31' },
  get_invoice: { invoiceId: 3 },
  list_invoice_payments: { invoiceId: 8 },
  create_invoice: { contactId: 21, lines: [line] },
  update_invoice_draft: { invoiceId: 3, title: 'Neuer Titel' },
  delete_invoice_draft: { invoiceId: 3 },
  issue_invoice: { invoiceId: 3 },
  change_invoice_lines: { invoiceId: 3, changes: [{ action: 'add', ...line }] },
  cancel_invoice: { invoiceId: 8 },
  change_quote_lines: { quoteId: 4, changes: [{ action: 'add', ...line }] },
  change_order_lines: { orderId: 6, changes: [{ action: 'add', ...line }] },
  mark_invoice_sent: { invoiceId: 8 },
  send_invoice: { invoiceId: 8 },
  register_invoice_payment: { invoiceId: 8, amount: '100.05', date: '2026-02-01', bankAccountId: 11 },
  list_reminders: { invoiceId: 8 },
  create_reminder: { invoiceId: 8 },
  send_reminder: { invoiceId: 8, reminderId: 31 },
  mark_reminder_sent: { invoiceId: 8, reminderId: 31 },
  list_quotes: { status: 'draft' },
  get_quote: { quoteId: 4 },
  create_quote: { contactId: 21, lines: [line] },
  update_quote_draft: { quoteId: 4, footer: 'Danke' },
  delete_quote_draft: { quoteId: 4 },
  issue_quote: { quoteId: 4 },
  accept_quote: { quoteId: 5 },
  decline_quote: { quoteId: 5 },
  mark_quote_sent: { quoteId: 5 },
  send_quote: { quoteId: 5 },
  create_order_from_quote: { quoteId: 5 },
  create_invoice_from_quote: { quoteId: 5 },
  list_orders: {},
  get_order: { orderId: 6 },
  create_order: { contactId: 21, lines: [line] },
  update_order: { orderId: 6, title: 'Bestellung' },
  create_invoice_from_order: { orderId: 6 },
  list_bills: { status: 'TODO' },
  get_bill: { billId: g(1) },
  list_bill_payments: { billId: g(2) },
  create_bill: { supplierId: 21, billDate: '2026-02-01', dueDate: '2026-03-01', currencyCode: 'CHF', lines: [{ amount: '99.95', accountId: 4000 }] },
  update_bill_draft: { billId: g(1), vendorRef: 'R-77' },
  delete_bill_draft: { billId: g(1) },
  book_bill: { billId: g(1) },
  register_bill_payment: { billId: g(2), amount: '50.00', date: '2026-02-10', bankAccountId: 11 },
  list_items: { search: 'Kaffee' },
  get_item: { itemId: 12 },
  create_item: { code: 'K-1', name: 'Kaffee', salePrice: '4.50' },
  update_item: { itemId: 12, salePrice: '4.80' },
  list_projects: {},
  get_project: { projectId: 9 },
  create_project: { name: 'Umbau', contactId: 21, statusId: 1, typeId: 1 },
  update_project: { projectId: 9, endDate: '2026-12-31' },
  archive_project: { projectId: 9, archive: true },
  list_timesheets: { projectId: 9 },
  get_timesheet: { timesheetId: 10 },
  create_timesheet: { businessActivityId: 1, date: '2026-02-02', duration: '1:30', projectId: 9 },
  update_timesheet: { timesheetId: 10, text: 'Planung' },
  list_accounts: {},
  get_journal: { from: '2026-01-01', to: '2026-01-31' },
  trial_balance: { from: '2026-01-01', to: '2026-12-31' },
  income_statement: { businessYearId: 7 },
  aged_receivables: { asOf: '2026-12-08' },
  aged_payables: { asOf: '2026-12-08' },
  overdue_by_customer: { limit: 5 },
  list_manual_entries: {},
  create_manual_entry: { type: 'single', date: '2026-02-01', lines: [{ debitAccountId: 1020, creditAccountId: 3200, amount: '136.00' }] },
  list_taxes: { scope: 'active', types: 'sales_tax' },
  list_bank_accounts: {},
  get_bank_account: { bankAccountId: 11 },
  list_files: {},
  get_file: { fileId: 13 },
  get_file_usage: { fileId: 13 },
  upload_file: { fileName: 'beleg.pdf', contentType: 'application/pdf', contentBase64: Buffer.from('%PDF-1.4').toString('base64') },
};

/** Records in the stand-in bexio, by collection and id: drafts, pending documents, a contact with an e-mail. */
const RECORDS: Record<string, Record<string, Record<string, unknown>>> = {
  kb_invoice: {
    '3': { id: 3, kb_item_status_id: 7, contact_id: 21, user_id: 7, document_nr: 'RE-00003' },
    '8': { id: 8, kb_item_status_id: 8, contact_id: 21, user_id: 7, document_nr: 'RE-00008' },
  },
  kb_offer: {
    '4': { id: 4, kb_item_status_id: 1, contact_id: 21, user_id: 7, document_nr: 'AN-00004' },
    '5': { id: 5, kb_item_status_id: 2, contact_id: 21, user_id: 7, document_nr: 'AN-00005' },
  },
  kb_order: { '6': { id: 6, kb_item_status_id: 5, contact_id: 21, user_id: 7, document_nr: 'AU-00006' } },
  contact: { '21': { id: 21, contact_type_id: 1, name_1: 'Muster AG', mail: 'buchhaltung@eksempel.test', user_id: 7, owner_id: 7 } },
  article: { '12': { id: 12, intern_code: 'K-1', intern_name: 'Kaffee', sale_price: '4.50' } },
  pr_project: { '9': { id: 9, name: 'Umbau', pr_state_id: 1, pr_project_type_id: 1, contact_id: 21, user_id: 7 } },
  timesheet: { '10': { id: 10, user_id: 7, client_service_id: 1, allowable_bill: true, date: '2026-02-02', duration: '01:30' } },
};

const BILLS: Record<string, Record<string, unknown>> = {
  [g(1)]: { id: g(1), document_no: 'LR-00001', status: 'DRAFT', supplier_id: 21, contact_partner_id: 7, bill_date: '2026-02-01', due_date: '2026-03-01', manual_amount: false, amount_calc: 99.95, currency_code: 'CHF', item_net: false, attachment_ids: [], address: { lastname_company: 'Muster AG', type: 'COMPANY' }, line_items: [{ id: g(50), position: 0, amount: 99.95, booking_account_id: 4200 }], discounts: [] },
  [g(2)]: { id: g(2), status: 'BOOKED', supplier_id: 21, currency_code: 'CHF', exchange_rate: 1, pending_amount: 99.95 },
};

function body(init?: RequestInit): Record<string, unknown> {
  return init?.body && typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
}

/** Answers that let every tool run to its end. */
async function catalogFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const path = new URL(String(input)).pathname;
  const method = init?.method ?? 'GET';
  if (path === '/3.0/users/me') return Response.json(ME);
  if (path === '/2.0/company_profile') return Response.json([{ id: 1, name: 'Testfirma AG' }]);
  if (method === 'POST' && path.endsWith('/search')) return Response.json([]);
  if (path === '/3.0/files' && method === 'POST') return Response.json([{ id: 13, uuid: g(13), name: 'beleg.pdf' }]);
  if (path === '/3.0/files/13') return Response.json({ id: 13, uuid: g(13), name: 'beleg.pdf' });
  if (path === '/3.0/files/13/usage') return Response.json({ id: 13, ref_class: 'KbBill' });
  if (path === '/3.0/accounting/business_years/7') return Response.json({ id: 7, start: '2025-07-01', end: '2026-12-31', status: 'open' });
  if (path === '/3.0/banking/accounts/11') return Response.json({ id: 11, name: 'Geschäftskonto' });
  if (path === '/3.0/accounting/manual_entries' && method === 'POST') return Response.json({ id: 41, type: 'manual_single_entry' });
  if (path === '/4.0/purchase/bills' && method === 'POST') return Response.json({ id: g(3), status: 'DRAFT' });
  if (path === '/4.0/purchase/bills' || path === '/4.0/purchase/outgoing-payments') {
    if (method === 'POST') return Response.json({ id: g(40), payment_type: 'MANUAL', status: 'PAID' });
    return Response.json({ data: [], paging: { page: 1, page_size: 50, page_count: 0, item_count: 0 } });
  }
  const bill = /^\/4\.0\/purchase\/bills\/([0-9a-f-]{36})(\/bookings\/BOOKED)?$/.exec(path);
  if (bill) {
    const record = BILLS[bill[1] as string];
    if (!record) return Response.json({}, { status: 404 });
    if (method === 'DELETE') return new Response(null, { status: 204 });
    if (bill[2]) return Response.json({ ...record, status: 'BOOKED' });
    return Response.json({ ...record, ...(method === 'PUT' ? body(init) : {}) });
  }
  const reminder = /^\/2\.0\/kb_invoice\/(\d+)\/kb_reminder\/(\d+)(\/\w+)?$/.exec(path);
  if (reminder) return reminder[3] ? Response.json({ success: true }) : Response.json({ id: Number(reminder[2]), reminder_level: 1 });
  const doc = /^\/2\.0\/(\w+)\/(\d+)(?:\/(\w+))?$/.exec(path);
  if (doc) {
    const [, collection, id, action] = doc as unknown as [string, string, string, string | undefined];
    const record = RECORDS[collection]?.[id];
    if (!record) return Response.json({}, { status: 404 });
    if (method === 'DELETE') return Response.json({ success: true });
    if (action === 'payment' || action === 'kb_reminder') return Response.json(method === 'GET' ? [] : { id: 51 });
    if (action === 'order' || action === 'invoice') return Response.json({ id: 100, kb_item_status_id: action === 'invoice' ? 7 : 5 });
    if (action) return Response.json({ success: true });
    return Response.json({ ...record, ...(method === 'POST' ? body(init) : {}), id: Number(id) });
  }
  if (/^\/[234]\.0\//.test(path)) {
    if (method === 'POST') return Response.json({ id: 99, ...body(init) });
    return Response.json([]);
  }
  return Response.json({}, { status: 404 });
}

describe('tool catalog', () => {
  it('lists every registered tool, matching the gateway definitions', async () => {
    expect(bexioToolCatalog.map(entry => entry.name)).toEqual(bexioGatewayTools.map(tool => tool.name));
    for (const entry of bexioToolCatalog) {
      const { upstream, broad, requiresConfirmation, change, ...definition } = entry;
      expect(typeof requiresConfirmation).toBe('boolean');
      expect(change === undefined).toBe(entry.riskLevel === 'read');
      if (requiresConfirmation) expect(entry.riskLevel).toBe('write');
      expect(typeof broad).toBe('boolean');
      if (broad) expect(entry.riskLevel).toBe('read');
      expect(definition).toEqual(bexioGatewayTools.find(tool => tool.name === entry.name));
      expect(upstream.length).toBeGreaterThan(0);
      for (const operation of upstream) {
        expect(operation.access === 'read' ? operation.method === 'GET' || operation.path.endsWith('/search') : true).toBe(true);
        if (entry.riskLevel === 'read') {
          expect(operation.access).toBe('read');
        }
      }
    }

    const { mcpClient } = await connect();
    const { tools } = await mcpClient.listTools();
    expect(tools.map(tool => tool.name).sort()).toEqual(
      bexioToolCatalog.map(entry => `bexio_${entry.name}`).sort(),
    );
    for (const tool of tools) {
      const entry = bexioToolCatalog.find(e => `bexio_${e.name}` === tool.name)!;
      expect(entry.title).toBe(tool.title);
      expect(entry.description).toBe(tool.description);
      expect(Object.keys(entry.inputSchema.properties as object).sort()).toEqual(
        Object.keys(tool.inputSchema.properties ?? {}).sort(),
      );
    }
  });

  it('is deeply frozen', () => {
    expect(Object.isFrozen(bexioToolCatalog)).toBe(true);
    const visit = (value: unknown) => {
      if (typeof value === 'object' && value !== null) {
        expect(Object.isFrozen(value)).toBe(true);
        Object.values(value).forEach(visit);
      }
    };
    visit(bexioToolCatalog);
    expect(() => {
      (bexioToolCatalog[0] as { name: string }).name = 'changed';
    }).toThrow(TypeError);
  });

  it('declares exactly the upstream requests each tool makes', async () => {
    process.env.BEXIO_ENABLE_WRITES = 'true';
    for (const entry of bexioToolCatalog) {
      const input = SAMPLE_INPUTS[entry.name];
      expect(input, `sample input for ${entry.name}`).toBeDefined();
      const fetchImpl = vi.fn(catalogFetch);
      const gw = testGateway({ accessToken: KEY_A, fetchImpl });
      const result = await gw.callTool(entry.name, input!);
      expect(result.isError, texts(result).join(' ')).toBeUndefined();

      const declared = entry.upstream.map(op => ({
        method: op.method,
        path: op.path.replace(/\{(\w+)\}/g, (_, name: string) =>
          encodeURIComponent(String((input![name] ?? READ_BACK[name] ?? ''))),
        ),
      }));
      const made = (fetchImpl.mock.calls as unknown as Array<[string, RequestInit]>).map(([url, init]) => ({
        method: init.method,
        path: new URL(url).pathname,
      }));
      for (const request of made) {
        expect(declared, `${entry.name} made ${request.method} ${request.path}`).toContainEqual(request);
      }
    }
  });
});
