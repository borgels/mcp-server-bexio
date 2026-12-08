// The bexio tools against a stand-in bexio: what each change sends, the status checks before a change, the
// amounts to the Rappen, the receiver of a document, and what is never sent or shown.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bexioToolCatalog, resolveBexioChange, type GatewayJsonObject } from '../src/gateway.js';
import { amountNumber, amountString, toRappen } from '../src/bexio/values.js';
import { CLIENT_ID, CLIENT_SECRET, ME, g, testGateway, texts, TOKEN_URL } from './helpers.js';

const KEY = 'tttt-gggg-wwww-vvvv-1';
const originalEnv = { ...process.env };

beforeEach(() => {
  for (const name of Object.keys(process.env)) if (name.startsWith('BEXIO_')) delete process.env[name];
});

afterEach(() => {
  process.env = { ...originalEnv };
});

type Call = { method: string; path: string; body: unknown };

/** A stand-in bexio with a few records; every request is recorded. */
function fakeBexio(overrides: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const records: Record<string, unknown> = {
    'GET /3.0/users/me': ME,
    'GET /2.0/kb_invoice/3': { id: 3, kb_item_status_id: 7, contact_id: 21, user_id: 7, mwst_type: 0, mwst_is_net: true, currency_id: 1, document_nr: 'RE-00003', title: 'Alt' },
    'GET /2.0/kb_invoice/8': { id: 8, kb_item_status_id: 8, contact_id: 21, user_id: 7, document_nr: 'RE-00008' },
    'GET /2.0/kb_invoice/9': { id: 9, kb_item_status_id: 9, contact_id: 22, user_id: 7, document_nr: 'RE-00009' },
    'GET /2.0/kb_invoice/19': { id: 19, kb_item_status_id: 19, contact_id: 21, user_id: 7, document_nr: 'RE-00019' },
    'GET /2.0/kb_offer/4': { id: 4, kb_item_status_id: 1, contact_id: 21, user_id: 7 },
    'GET /2.0/kb_offer/5': { id: 5, kb_item_status_id: 2, contact_id: 21, user_id: 7 },
    'GET /2.0/contact/21': { id: 21, contact_type_id: 1, name_1: 'Muster AG', street_name: 'Bahnhofstrasse', house_number: '1', postcode: '8000', city: 'Zürich', mail: 'buchhaltung@eksempel.test', user_id: 7, owner_id: 7 },
    'GET /2.0/contact/22': { id: 22, contact_type_id: 2, name_1: 'Muster', name_2: 'Anna', mail: null, user_id: 7, owner_id: 7 },
    [`GET /4.0/purchase/bills/${g(1)}`]: { id: g(1), document_no: 'LR-00001', status: 'DRAFT', supplier_id: 21, contact_partner_id: 7, bill_date: '2026-02-01', due_date: '2026-03-01', manual_amount: false, amount_calc: 99.95, currency_code: 'CHF', item_net: false, attachment_ids: [], address: { lastname_company: 'Muster AG', type: 'COMPANY' }, line_items: [{ id: g(50), position: 0, amount: 99.95, tax_calc: 7.4, booking_account_id: 4200 }], discounts: [] },
    [`GET /4.0/purchase/bills/${g(2)}`]: { id: g(2), status: 'BOOKED', supplier_id: 21, currency_code: 'EUR', exchange_rate: 0.95, pending_amount: 200 },
    [`GET /4.0/purchase/bills/${g(3)}`]: { id: g(3), status: 'DRAFT', supplier_id: 21, currency_code: 'CHF', payment: { type: 'IBAN', iban: 'CH9300762011623852957', amount: 10 }, line_items: [], discounts: [] },
    'GET /4.0/purchase/outgoing-payments': { data: [{ id: g(40), payment_type: 'IBAN', amount: 10, receiver_iban: 'CH9300762011623852957', receiver_name: 'Muster AG' }], paging: { page: 1 } },
    'GET /3.0/banking/accounts/11': { id: 11, name: 'Geschäftskonto', iban_nr: 'CH5604835012345678009' },
    ...overrides,
  };
  const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : init?.body;
    calls.push({ method, path: url.pathname, body });
    const key = `${method} ${url.pathname}`;
    if (key in records) return Response.json(records[key]);
    if (method === 'POST' && url.pathname.endsWith('/search')) return Response.json([]);
    if (method === 'GET') return Response.json([]);
    if (method === 'DELETE') return Response.json({ success: true });
    const id = /\/(\d+)$/.exec(url.pathname)?.[1];
    const uuid = /\/([0-9a-f-]{36})$/.exec(url.pathname)?.[1];
    return Response.json({ id: id ? Number(id) : (uuid ?? 99), ...(body && typeof body === 'object' ? body : {}) });
  });
  const writes = () => calls.filter(call => call.method !== 'GET' && !call.path.endsWith('/search'));
  return { fetchImpl, calls, writes };
}

function gw(fake = fakeBexio()) {
  return { ...fake, gw: testGateway({ accessToken: KEY, fetchImpl: fake.fetchImpl, policy: { enableWrites: true } }) };
}

async function call(name: string, input: GatewayJsonObject, fake = fakeBexio()) {
  const { gw: gateway, ...rest } = gw(fake);
  const result = await gateway.callTool(name, input);
  return { result, text: texts(result).join(' '), ...rest };
}

describe('amounts to the Rappen', () => {
  it('reads and writes amounts exactly', () => {
    expect(toRappen('1240.5')).toBe(124050);
    expect(toRappen('-0.05')).toBe(-5);
    expect(amountString('7')).toBe('7.00');
    expect(amountString('1240.5')).toBe('1240.50');
    expect(amountNumber('100.05')).toBe(100.05);
    expect(amountNumber('9999999999999.99')).toBe(9999999999999.99);
    expect(() => amountString('1.005')).toThrow();
    expect(() => amountString('1e3')).toThrow();
  });

  it('refuses an amount with more than two decimals before anything is sent', async () => {
    const { result, writes } = await call('register_invoice_payment', { invoiceId: 8, amount: '100.005', date: '2026-02-01' });
    expect(result.isError).toBe(true);
    expect(writes()).toHaveLength(0);
  });

  it('registers a payment on an issued invoice as a decimal string', async () => {
    const { result, writes } = await call('register_invoice_payment', { invoiceId: 8, amount: '100.5', date: '2026-02-01', bankAccountId: 11 });
    expect(result.isError).toBeUndefined();
    expect(writes()).toEqual([{ method: 'POST', path: '/2.0/kb_invoice/8/payment', body: { value: '100.50', date: '2026-02-01', bank_account_id: 11 } }]);
  });
});

describe('status checks right before a change', () => {
  it('changes, issues and deletes only a draft invoice; nothing is sent otherwise', async () => {
    for (const [tool, input] of [
      ['update_invoice_draft', { invoiceId: 8, title: 'Neu' }],
      ['issue_invoice', { invoiceId: 8 }],
      ['delete_invoice_draft', { invoiceId: 8 }],
      ['delete_invoice_draft', { invoiceId: 9 }],
      ['register_invoice_payment', { invoiceId: 3, amount: '1.00', date: '2026-02-01' }],
      ['register_invoice_payment', { invoiceId: 19, amount: '1.00', date: '2026-02-01' }],
      ['create_reminder', { invoiceId: 9 }],
      ['delete_quote_draft', { quoteId: 5 }],
      ['accept_quote', { quoteId: 4 }],
    ] as const) {
      const { result, text, writes } = await call(tool, input);
      expect(result.isError, tool).toBe(true);
      expect(text, tool).toMatch(/^Refused: the (invoice|quote) is /);
      expect(text).toContain('Nothing was changed.');
      expect(writes(), tool).toHaveLength(0);
    }
  });

  it('deletes a draft invoice after reading it, and says what it was', async () => {
    const { result, calls } = await call('delete_invoice_draft', { invoiceId: 3 });
    expect(result.isError).toBeUndefined();
    expect(calls.map(entry => `${entry.method} ${entry.path}`)).toEqual(['GET /2.0/kb_invoice/3', 'DELETE /2.0/kb_invoice/3']);
    expect(result.structuredContent).toMatchObject({ deleted: true, before: { document_nr: 'RE-00003' } });
  });

  it('keeps the fields bexio needs when the header of a draft is changed, and gives the old values', async () => {
    const { result, writes } = await call('update_invoice_draft', { invoiceId: 3, title: 'Neu', validTo: '2026-03-31' });
    expect(result.isError).toBeUndefined();
    expect(writes()[0]?.body).toEqual({ contact_id: 21, user_id: 7, mwst_type: 0, mwst_is_net: true, currency_id: 1, title: 'Neu', is_valid_to: '2026-03-31' });
    expect(result.structuredContent).toMatchObject({ before: { title: 'Alt', is_valid_to: null } });
  });

  it('books, changes and deletes only a draft bill, and registers payments only on a booked one', async () => {
    for (const [tool, input] of [
      ['book_bill', { billId: g(2) }],
      ['update_bill_draft', { billId: g(2), title: 'x' }],
      ['delete_bill_draft', { billId: g(2) }],
      ['register_bill_payment', { billId: g(1), amount: '1.00', date: '2026-02-10', bankAccountId: 11 }],
    ] as const) {
      const { result, text, writes } = await call(tool, input);
      expect(result.isError, tool).toBe(true);
      expect(text, tool).toMatch(/^Refused: the bill is /);
      expect(writes(), tool).toHaveLength(0);
    }
  });
});

describe('documents are e-mailed only to the contact in bexio', () => {
  it('takes no receiver and sends to the contact’s own address, with the link bexio requires', async () => {
    const fake = fakeBexio();
    const refused = await call('send_invoice', { invoiceId: 8, recipientEmail: 'someone@else.test' }, fake);
    expect(refused.result.isError).toBe(true);
    expect(fake.writes()).toHaveLength(0);

    const { result, writes } = await call('send_invoice', { invoiceId: 8, message: 'Guten Tag' });
    expect(result.isError).toBeUndefined();
    const sent = writes()[0];
    expect(sent?.path).toBe('/2.0/kb_invoice/8/send');
    expect(sent?.body).toMatchObject({ recipient_email: 'buchhaltung@eksempel.test', subject: 'RE-00008', message: 'Guten Tag\n\n[Network Link]' });
    expect(result.structuredContent).toMatchObject({ sent: true, sentToContactAddress: true });
    expect(JSON.stringify(result)).not.toContain('buchhaltung@');
    expect(bexioToolCatalog.every(tool => !Object.keys(tool.inputSchema.properties as object).some(key => /recipient|receiver|iban|email$/i.test(key) && !tool.name.includes('contact')))).toBe(true);
  });

  it('refuses when the contact has no e-mail address', async () => {
    const { result, text, writes } = await call('send_invoice', { invoiceId: 9 });
    expect(result.isError).toBe(true);
    expect(text).toContain('no e-mail address');
    expect(writes()).toHaveLength(0);
  });
});

describe('bills from suppliers', () => {
  it('creates a draft with the supplier’s address from bexio and never payment details', async () => {
    const { result, writes } = await call('create_bill', {
      supplierId: 21,
      billDate: '2026-02-01',
      dueDate: '2026-03-01',
      currencyCode: 'CHF',
      vendorRef: 'R-77',
      lines: [{ amount: '99.95', accountId: 4000 }, { amount: '0.10' }],
    });
    expect(result.isError).toBeUndefined();
    const body = writes()[0]?.body as Record<string, unknown>;
    expect(body).toMatchObject({
      supplier_id: 21,
      contact_partner_id: 7,
      manual_amount: false,
      amount_calc: 100.05,
      item_net: false,
      attachment_ids: [],
      discounts: [],
      address: { lastname_company: 'Muster AG', address_line: 'Bahnhofstrasse 1', postcode: '8000', city: 'Zürich', main_contact_id: 21, type: 'COMPANY' },
      line_items: [{ position: 0, amount: 99.95, booking_account_id: 4000 }, { position: 1, amount: 0.1 }],
    });
    expect(body).not.toHaveProperty('payment');
  });

  it('refuses to change a draft bill that has payment details, as a full update would drop them', async () => {
    const { result, text, writes } = await call('update_bill_draft', { billId: g(3), title: 'x' });
    expect(result.isError).toBe(true);
    expect(text).toContain('payment details');
    expect(writes()).toHaveLength(0);
  });

  it('changes a draft bill with a full update from the bill as it is', async () => {
    const { result, text, writes } = await call('update_bill_draft', { billId: g(1), vendorRef: 'R-78' });
    expect(result.isError, text).toBeUndefined();
    expect(writes()[0]).toMatchObject({ method: 'PUT', path: `/4.0/purchase/bills/${g(1)}` });
    // Every field bexio requires on a full update, and the line that stays keeps its id.
    expect(writes()[0]?.body).toEqual({
      document_no: 'LR-00001',
      supplier_id: 21,
      vendor_ref: 'R-78',
      contact_partner_id: 7,
      bill_date: '2026-02-01',
      due_date: '2026-03-01',
      manual_amount: false,
      amount_calc: 99.95,
      currency_code: 'CHF',
      item_net: false,
      split_into_line_items: false,
      attachment_ids: [],
      address: { lastname_company: 'Muster AG', type: 'COMPANY' },
      line_items: [{ id: g(50), position: 0, amount: 99.95, booking_account_id: 4200 }],
      discounts: [],
    });
  });

  it('books a draft bill only with what bexio needs to book it, and says what is missing before sending anything', async () => {
    const draft = (changes: Record<string, unknown>) =>
      fakeBexio({ [`GET /4.0/purchase/bills/${g(1)}`]: { id: g(1), document_no: 'LR-00001', status: 'DRAFT', bill_date: '2026-02-01', due_date: '2026-03-01', line_items: [{ id: g(50), position: 0, amount: 10, booking_account_id: 4200 }], ...changes } });
    for (const [changes, words] of [
      [{ document_no: null }, 'no document number'],
      [{ line_items: [{ id: g(50), position: 0, amount: 10 }] }, 'line 1 has no expense account'],
      [{ due_date: '2026-01-01' }, 'due date is before the bill date'],
    ] as const) {
      const { result, text, writes } = await call('book_bill', { billId: g(1) }, draft(changes));
      expect(result.isError).toBe(true);
      expect(text).toMatch(/^Refused: /);
      expect(text).toContain(words);
      expect(writes()).toHaveLength(0);
    }
    const { result, writes } = await call('book_bill', { billId: g(1) }, draft({}));
    expect(result.isError).toBeUndefined();
    expect(writes()).toEqual([{ method: 'PUT', path: `/4.0/purchase/bills/${g(1)}/bookings/BOOKED`, body: {} }]);
  });

  it('gives bexio’s own reason when it refuses a change, cleaned, and never on a read', async () => {
    const refusing = (status: number, body: unknown) => {
      const fake = fakeBexio();
      const inner = fake.fetchImpl.getMockImplementation()!;
      fake.fetchImpl.mockImplementation(async (input, init) => {
        if ((init?.method ?? 'GET') === 'GET') return inner(input, init);
        await inner(input, init);
        return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      });
      return fake;
    };
    const { result, text } = await call(
      'book_bill',
      { billId: g(1) },
      refusing(400, { error_code: 400, message: "'tax_id' must be null when Bill is not subject to Vat", errors: [{ iban: { message: 'CH93 0076 2011 6238 5295 7 is <b>"wrong"</b>' } }] }),
    );
    expect(result.isError).toBe(true);
    expect(text).toContain("bexio's reason");
    expect(text).toContain("'tax_id' must be null when Bill is not subject to Vat");
    expect(result.failure).toMatchObject({ httpStatus: 400, bexioReason: expect.stringContaining('not subject to Vat') });
    expect(JSON.stringify(result)).not.toContain('2011');
    expect(JSON.stringify(result)).not.toContain('<b>');
    expect(JSON.stringify(result)).not.toContain('wrong\\"');
    // A 3.0 validation answer: the fields with their messages.
    const entry = await call(
      'create_manual_entry',
      { type: 'single', date: '2026-02-01', lines: [{ debitAccountId: 1, creditAccountId: 2, amount: '10.00' }] },
      refusing(422, { error_code: 422, message: 'validation failed', errors: [{ creditAccountId: { type: 'model', message: "A 'Account' with id 2 does not exist" } }] }),
    );
    expect(entry.result.failure?.bexioReason).toBe("validation failed; creditAccountId: A 'Account' with id 2 does not exist");
    // A bank number however it is spaced, and digits from other scripts, never come through.
    for (const spaced of ['IBAN CH93  0076  2011  6238  5295  7', 'IBAN CH93, 0076, 2011, 6238, 5295, 7', 'IBAN CH93<b>0076</b>2011<i>6238</i>52957', 'IBAN ٠٠٧٦٢٠١١٦٢٣٨']) {
      const spacedResult = await call('book_bill', { billId: g(1) }, refusing(400, { message: spaced }));
      expect(JSON.stringify(spacedResult.result), spaced).not.toMatch(/2011|6238|٢٠١١/);
    }
    // A read that bexio refuses with 422 has our text only.
    const read = fakeBexio();
    const readInner = read.fetchImpl.getMockImplementation()!;
    read.fetchImpl.mockImplementation(async (input, init) => {
      if (new URL(String(input)).pathname === '/2.0/contact/21') {
        return new Response(JSON.stringify({ message: 'Customer Jane Doe is invalid' }), { status: 422, headers: { 'content-type': 'application/json' } });
      }
      return readInner(input, init);
    });
    const readResult = await call('get_contact', { contactId: 21 }, read);
    expect(JSON.stringify(readResult.result)).not.toContain('Jane Doe');
    expect(readResult.result.failure).toEqual({ httpStatus: 422 });
    // A refusal that is not a 400, 409 or 422 has our text only.
    const forbidden = await call('book_bill', { billId: g(1) }, refusing(403, { message: 'Customer Jane Doe may not' }));
    expect(JSON.stringify(forbidden.result)).not.toContain('Jane Doe');
    expect(forbidden.result.failure).toEqual({ httpStatus: 403 });
  });

  it('works the amount out again when the lines of a draft bill are replaced', async () => {
    const { result, text, writes } = await call('update_bill_draft', { billId: g(1), lines: [{ amount: '60.05' }, { amount: '40.00', title: 'Fracht' }] });
    expect(result.isError, text).toBeUndefined();
    expect(writes()[0]?.body).toMatchObject({
      manual_amount: false,
      amount_calc: 100.05,
      split_into_line_items: true,
      line_items: [{ position: 0, amount: 60.05 }, { position: 1, amount: 40, title: 'Fracht' }],
    });
    expect((writes()[0]?.body as { line_items: object[] }).line_items[0]).not.toHaveProperty('id');
  });

  it('asks for the total when the amounts on the lines are without tax', async () => {
    const created = await call('create_bill', {
      supplierId: 21,
      billDate: '2026-02-01',
      dueDate: '2026-03-01',
      currencyCode: 'CHF',
      amountsIncludeTax: false,
      lines: [{ amount: '100.00' }],
    });
    expect(created.result.isError).toBe(true);
    expect(created.text).toContain('total');
    expect(created.writes()).toHaveLength(0);
    const changed = await call('update_bill_draft', { billId: g(1), amountsIncludeTax: false });
    expect(changed.result.isError).toBe(true);
    expect(changed.writes()).toHaveLength(0);
    const withTotal = await call('update_bill_draft', { billId: g(1), amountsIncludeTax: false, total: '108.10' });
    expect(withTotal.result.isError, withTotal.text).toBeUndefined();
    expect(withTotal.writes()[0]?.body).toMatchObject({ item_net: true, manual_amount: true, amount_man: 108.1 });
  });

  it('registers a payment made outside bexio as MANUAL, in the bill’s currency, naming no receiver', async () => {
    const { result, writes } = await call('register_bill_payment', { billId: g(2), amount: '50.00', date: '2026-02-10', bankAccountId: 11, note: 'bar' });
    expect(result.isError).toBeUndefined();
    expect(writes()[0]).toEqual({
      method: 'POST',
      path: '/4.0/purchase/outgoing-payments',
      body: { bill_id: g(2), payment_type: 'MANUAL', execution_date: '2026-02-10', amount: 50, currency_code: 'EUR', exchange_rate: 0.95, sender_bank_account_id: 11, is_salary_payment: false, note: 'bar' },
    });
  });

  it('never shows a third party’s bank details, and shows the company’s own bank account without its numbers', async () => {
    const payments = await call('list_bill_payments', { billId: g(2) });
    expect(JSON.stringify(payments.result)).not.toMatch(/CH93|receiver_/);
    const bill = await call('get_bill', { billId: g(3) });
    expect(JSON.stringify(bill.result)).not.toContain('CH93');
    const own = await call('get_bank_account', { bankAccountId: 11 });
    expect(own.result.structuredContent).toMatchObject({ bankAccount: { id: 11, name: 'Geschäftskonto' } });
    expect(JSON.stringify(own.result)).not.toMatch(/iban_nr|CH56/);
  });
});

describe('the chart of accounts, taxes and bank accounts read as a person reads them (#23)', () => {
  it('gives each account its number in the chart of accounts', async () => {
    const fake = fakeBexio({
      'GET /2.0/accounts': [
        { id: 77, uuid: g(77), account_no: '1020', name: 'Bank', account_type: 3, is_active: true },
        { id: 78, uuid: g(78), account_no: 3200, name: 'Warenertrag', account_type: 1, is_active: true },
        { id: 79, uuid: g(79), account_no: 'CH93 0076', name: 'Odd', account_type: 3, is_active: true },
      ],
    });
    const { result } = await call('list_accounts', {}, fake);
    expect(result.isError).toBeUndefined();
    const accounts = (result.structuredContent as { accounts: Array<Record<string, unknown>> }).accounts;
    expect(accounts.map(a => a.account_no)).toEqual(['1020', '3200', undefined]);
    expect(accounts[0]).toMatchObject({ id: 77, name: 'Bank', account_type: 3 });
  });

  it('never shows the full account numbers of the company’s own bank accounts, in the list or one by one', async () => {
    const account = {
      id: 11,
      name: 'Geschäftskonto',
      bank_name: 'Beispielbank',
      currency_id: 1,
      account_id: 77,
      type: 'bank',
      iban_nr: 'CH5604835012345678009',
      qr_invoice_iban: 'CH4431999123000889012',
      bank_account_nr: '12-345678-9',
      esr_post_account_no: '01-162-8',
      esr_besr_id: '123456',
    };
    const fake = fakeBexio({ 'GET /3.0/banking/accounts': [account], 'GET /3.0/banking/accounts/11': account });
    for (const [tool, input] of [['list_bank_accounts', {}], ['get_bank_account', { bankAccountId: 11 }]] as const) {
      const { result } = await call(tool, input, fake);
      expect(result.isError).toBeUndefined();
      const text = JSON.stringify(result);
      for (const hidden of ['iban_nr', 'qr_invoice_iban', 'bank_account_nr', 'esr_post_account_no', 'esr_besr_id', 'CH56', 'CH44', '12-345678-9', '01-162-8', '123456']) {
        expect(text, `${tool}: ${hidden}`).not.toContain(hidden);
      }
      expect(text).toContain('Beispielbank');
    }
  });

  it('never shows the sender account of a payment (the company’s own IBAN, clearing or bank number)', async () => {
    const fake = fakeBexio({
      'GET /4.0/purchase/outgoing-payments': {
        data: [{ id: g(40), payment_type: 'IBAN', amount: 10, sender_bank_account_id: 11, sender_iban: 'CH5604835012345678009', sender_bc_no: '4835', sender_bank_no: '0483', sender_name: 'Beispiel GmbH', some_other_IBAN_field: 'CH4431999123000889012' }],
        paging: { page: 1 },
      },
    });
    const { result } = await call('list_bill_payments', { billId: g(2) }, fake);
    expect(result.isError).toBeUndefined();
    const text = JSON.stringify(result);
    for (const hidden of ['sender_iban', 'sender_bc_no', 'sender_bank_no', 'some_other_IBAN_field', 'CH56', 'CH44', '4835', '0483']) {
      expect(text, hidden).not.toContain(hidden);
    }
    expect(text).toContain('sender_bank_account_id');
  });

  it('still never shows an account number anywhere else', async () => {
    const fake = fakeBexio({ 'GET /3.0/banking/accounts': [{ id: 11, name: 'Geschäftskonto', account_no: '25010367101Y', account_id: 77, type: 'bank' }] });
    const { result } = await call('list_bank_accounts', {}, fake);
    expect(JSON.stringify(result)).not.toContain('25010367101Y');
  });

  it('names a tax by bexio’s display name, and never by its internal key', async () => {
    const fake = fakeBexio({
      'GET /3.0/taxes': [
        { id: 1, name: 'lib.model.tax.ch.sum_up.sales.ust_8_1', display_name: 'UN81 - Umsatzsteuer 8.1%', code: 'UN81', digit: '303', type: 'sales_tax', value: 8.1, is_active: true },
        { id: 2, name: 'lib.model.tax.ch.vst_8_1.name', code: 'VM81', digit: '400', type: 'pre_tax_material', value: 8.1, is_active: true },
        { id: 3, name: 'lib.model.tax.ch.sales_2_6.name', display_name: 'lib.model.tax.ch.sales_2_6.display', code: 'UR26', digit: '312', type: 'sales_tax', value: '2.6', is_active: true },
        { id: 4, name: 'lib.model.tax.ch.odd.name', type: 'some_new_type', value: 0 },
        { id: 5, name: 'lib.model.tax.ch.none.name' },
      ],
    });
    const { result } = await call('list_taxes', { scope: 'active' }, fake);
    expect(result.isError).toBeUndefined();
    const taxes = (result.structuredContent as { taxes: Array<Record<string, unknown>> }).taxes;
    expect(taxes.map(t => t.name)).toEqual([
      'UN81 - Umsatzsteuer 8.1%',
      '8.1% input tax on material and services (400)',
      '2.6% sales tax (312)',
      '0% some new type',
      undefined,
    ]);
    expect(JSON.stringify(result)).not.toContain('lib.model');
    expect(taxes[0]).toMatchObject({ code: 'UN81', digit: '303', value: 8.1, type: 'sales_tax' });
  });

  it('never gives a tax’s internal key as its code, and names a bank account by its kind when bexio’s name is a key', async () => {
    const fake = fakeBexio({
      'GET /3.0/taxes': [{ id: 7, name: 'lib.model.tax.ch.sales_tax_303.name', code: 'lib.model.tax.ch.sales_tax_303.code', digit: '303', type: 'sales_tax', value: 8.1 }],
      'GET /3.0/banking/accounts': [
        { id: 11, name: 'lib.model.bank_account.cash.name', type: 'cash', currency_code: 'CHF' },
        { id: 12, name: 'Geschäftskonto', type: 'bank' },
      ],
    });
    const taxes = await call('list_taxes', {}, fake);
    expect(JSON.stringify(taxes.result.structuredContent)).not.toContain('lib.model');
    expect(taxes.result.structuredContent).toMatchObject({ taxes: [{ id: 7, name: '8.1% sales tax (303)' }] });
    const banks = await call('list_bank_accounts', {}, fake);
    expect(JSON.stringify(banks.result.structuredContent)).not.toContain('lib.model');
    expect(banks.result.structuredContent).toMatchObject({ bankAccounts: [{ id: 11, name: 'Cash CHF' }, { id: 12, name: 'Geschäftskonto' }] });
  });

  it('gives a bank account’s type as bexio sends it', async () => {
    const fake = fakeBexio({ 'GET /3.0/banking/accounts': [{ id: 11, name: 'Kasse', type: 'cash', currency_id: 1, account_id: 76 }, { id: 12, name: 'Geschäftskonto', type: 'bank', currency_id: 1, account_id: 77 }] });
    const { result } = await call('list_bank_accounts', {}, fake);
    expect(result.structuredContent).toMatchObject({ bankAccounts: [{ id: 11, type: 'cash' }, { id: 12, type: 'bank' }] });
  });
});

describe('lines of a document, and cancelling an invoice', () => {
  const draftWithLines = () =>
    fakeBexio({
      'GET /2.0/kb_invoice/3': {
        id: 3,
        kb_item_status_id: 7,
        contact_id: 21,
        user_id: 7,
        total: '0.00',
        positions: [
          { id: 101, type: 'KbPositionCustom', text: 'Beratung', amount: '2.000000', unit_price: '150.000000', tax_id: 16, account_id: 3200, unit_id: 1 },
          { id: 102, type: 'KbPositionText', text: 'Danke', show_pos_nr: false },
          { id: 103, type: 'KbPositionSubtotal', text: 'Zwischentotal' },
        ],
      },
    });

  it('adds, changes and removes lines of a draft invoice in one call, keeping what a changed line does not give', async () => {
    const { result, text, writes } = await call(
      'change_invoice_lines',
      {
        invoiceId: 3,
        changes: [
          { action: 'update', positionId: 101, unitPrice: '160' },
          { action: 'add', type: 'custom', text: 'Fahrt', unitPrice: '40.00', taxId: 16 },
          { action: 'remove', positionId: 103 },
          { action: 'update', positionId: 102, text: 'Vielen Dank' },
        ],
      },
      draftWithLines(),
    );
    expect(result.isError, text).toBeUndefined();
    expect(writes()).toEqual([
      { method: 'POST', path: '/2.0/kb_invoice/3/kb_position_custom/101', body: { amount: '2.000000', unit_id: 1, account_id: 3200, tax_id: 16, text: 'Beratung', unit_price: '160.00' } },
      { method: 'POST', path: '/2.0/kb_invoice/3/kb_position_custom', body: { text: 'Fahrt', amount: '1', unit_price: '40.00', tax_id: 16 } },
      { method: 'DELETE', path: '/2.0/kb_invoice/3/kb_position_subtotal/103', body: undefined },
      { method: 'POST', path: '/2.0/kb_invoice/3/kb_position_text/102', body: { text: 'Vielen Dank', show_pos_nr: false } },
    ]);
    expect(result.structuredContent).toMatchObject({ complete: true, done: [{ action: 'update', positionId: 101, before: { unit_price: '150.000000' } }, { action: 'add' }, { action: 'remove' }, { action: 'update' }] });
  });

  it('checks every line change against the document before anything is sent', async () => {
    for (const [changes, words] of [
      [[{ action: 'update', positionId: 999, text: 'x' }], 'no line with positionId 999'],
      [[{ action: 'update', positionId: 103, text: 'x' }], 'only a line with your own text'],
      [[{ action: 'update', positionId: 102, unitPrice: '1.00' }], 'a text line only has a text'],
    ] as const) {
      const { result, text, writes } = await call('change_invoice_lines', { invoiceId: 3, changes: [...changes] }, draftWithLines());
      expect(result.isError).toBe(true);
      expect(text).toContain(words);
      expect(writes()).toHaveLength(0);
    }
    for (const [changes, words] of [
      [[{ action: 'add', text: 'x', unitPrice: '1.00' }], 'needs a type'],
      [[{ action: 'remove', positionId: 101, text: 'x' }], 'remove takes only the positionId'],
      [[{ action: 'update', positionId: 101 }], 'at least one field'],
      [[{ action: 'update', positionId: 101, type: 'text', text: 'x' }], 'cannot be changed'],
      [[{ action: 'remove', positionId: 101 }, { action: 'remove', positionId: 101 }], 'named twice'],
    ] as const) {
      const { result, text, calls } = await call('change_invoice_lines', { invoiceId: 3, changes: [...changes] } as never, draftWithLines());
      expect(result.isError).toBe(true);
      expect(text).toContain(words);
      expect(calls).toHaveLength(0);
    }
    const issued = await call('change_invoice_lines', { invoiceId: 8, changes: [{ action: 'remove', positionId: 1 }] });
    expect(issued.text).toMatch(/^Refused: the invoice is pending/);
    expect(issued.writes()).toHaveLength(0);
  });

  it('stops at the first line bexio refuses, and says what was done and what was not sent', async () => {
    const fake = draftWithLines();
    const inner = fake.fetchImpl.getMockImplementation()!;
    fake.fetchImpl.mockImplementation(async (input, init) => {
      const answer = await inner(input, init);
      return new URL(String(input)).pathname.endsWith('/kb_position_text/102')
        ? new Response(JSON.stringify({ error_code: 422, message: 'text is too long' }), { status: 422, headers: { 'content-type': 'application/json' } })
        : answer;
    });
    const { result, writes } = await call(
      'change_invoice_lines',
      { invoiceId: 3, changes: [{ action: 'remove', positionId: 103 }, { action: 'update', positionId: 102, text: 'y' }, { action: 'remove', positionId: 101 }] },
      fake,
    );
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ complete: false, done: [{ action: 'remove', positionId: 103 }], stoppedAtLine: 2, notSent: 1 });
    expect(JSON.stringify(result.structuredContent)).toContain('text is too long');
    expect(writes()).toHaveLength(2);
  });

  it('says every change was done when only the read of the new totals fails, so nothing is sent twice', async () => {
    const fake = draftWithLines();
    const inner = fake.fetchImpl.getMockImplementation()!;
    let sent = false;
    fake.fetchImpl.mockImplementation(async (input, init) => {
      const method = init?.method ?? 'GET';
      if (method !== 'GET') sent = true;
      if (method === 'GET' && sent) return new Response('{}', { status: 503, headers: { 'content-type': 'application/json' } });
      return inner(input, init);
    });
    const { result } = await call('change_invoice_lines', { invoiceId: 3, changes: [{ action: 'remove', positionId: 103 }] }, fake);
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ complete: true, done: [{ action: 'remove', positionId: 103 }], totals: null });
  });

  it('cancels an issued invoice that is not paid, and never a draft or a paid one', async () => {
    const fake = fakeBexio();
    const inner = fake.fetchImpl.getMockImplementation()!;
    let canceled = false;
    fake.fetchImpl.mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === '/2.0/kb_invoice/8/cancel') canceled = true;
      if (path === '/2.0/kb_invoice/8' && canceled) {
        await inner(input, init);
        return Response.json({ id: 8, kb_item_status_id: 19, contact_id: 21, user_id: 7, document_nr: 'RE-00008' });
      }
      return inner(input, init);
    });
    const { result, writes } = await call('cancel_invoice', { invoiceId: 8 }, fake);
    expect(result.isError).toBeUndefined();
    expect(writes()).toEqual([{ method: 'POST', path: '/2.0/kb_invoice/8/cancel', body: {} }]);
    expect(result.structuredContent).toMatchObject({ canceled: true, status: 'canceled', documentNr: 'RE-00008' });
    for (const invoiceId of [3, 9, 19]) {
      const refused = await call('cancel_invoice', { invoiceId });
      expect(refused.text).toMatch(/^Refused: the invoice is /);
      expect(refused.writes()).toHaveLength(0);
    }
  });

  it('says why an invoice with taxed lines has no tax', async () => {
    const fake = fakeBexio({ 'POST /2.0/kb_invoice': { id: 30, kb_item_status_id: 7, total_taxes: '0.00', mwst_type: 0 } });
    const { result } = await call('create_invoice', { contactId: 21, lines: [{ type: 'custom', text: 'Beratung', unitPrice: '100.00', taxId: 16 }] }, fake);
    expect(result.structuredContent).toMatchObject({ taxNote: expect.stringContaining('not registered for VAT') });
    const taxed = fakeBexio({ 'POST /2.0/kb_invoice': { id: 30, kb_item_status_id: 7, total_taxes: '8.10' } });
    const ok = await call('create_invoice', { contactId: 21, lines: [{ type: 'custom', text: 'Beratung', unitPrice: '100.00', taxId: 16 }] }, taxed);
    expect(ok.result.structuredContent).not.toHaveProperty('taxNote');
  });
});

describe('manual entries', () => {
  it('books a compound entry only when debit and credit add up to the same amount', async () => {
    const unbalanced = await call('create_manual_entry', {
      type: 'compound',
      date: '2026-02-01',
      lines: [{ debitAccountId: 1020, amount: '100.00' }, { creditAccountId: 3200, amount: '99.99' }],
    });
    expect(unbalanced.result.isError).toBe(true);
    expect(unbalanced.text).toContain('add up to the same amount');
    expect(unbalanced.writes()).toHaveLength(0);

    const both = await call('create_manual_entry', { type: 'compound', date: '2026-02-01', lines: [{ debitAccountId: 1, creditAccountId: 2, amount: '1.00' }, { creditAccountId: 2, amount: '1.00' }] });
    expect(both.result.isError).toBe(true);

    const single = await call('create_manual_entry', { type: 'single', date: '2026-02-01', lines: [{ debitAccountId: 1020, amount: '1.00' }] });
    expect(single.result.isError).toBe(true);

    const { result, writes } = await call('create_manual_entry', {
      type: 'compound',
      date: '2026-02-01',
      referenceNr: 'B-1',
      lines: [{ debitAccountId: 1020, amount: '100.05' }, { creditAccountId: 3200, amount: '100.00' }, { creditAccountId: 2200, amount: '0.05' }],
    });
    expect(result.isError).toBeUndefined();
    expect(writes()[0]?.body).toEqual({
      type: 'manual_compound_entry',
      date: '2026-02-01',
      reference_nr: 'B-1',
      entries: [{ debit_account_id: 1020, amount: 100.05 }, { credit_account_id: 3200, amount: 100 }, { credit_account_id: 2200, amount: 0.05 }],
    });
  });
});

describe('sales documents, contacts, time and searches', () => {
  it('creates an invoice as a draft with lines in bexio’s form, with the connected person as the user', async () => {
    const { result, calls, writes } = await call('create_invoice', {
      contactId: 21,
      title: 'Beratung',
      taxMode: 'excluding',
      lines: [
        { type: 'custom', text: 'Beratung', quantity: '2.5', unitPrice: '150', taxId: 16, accountId: 3200 },
        { type: 'item', itemId: 12 },
        { type: 'text', text: 'Danke' },
      ],
    });
    expect(result.isError).toBeUndefined();
    expect(calls[0]?.path).toBe('/3.0/users/me');
    expect(writes()[0]?.body).toEqual({
      contact_id: 21,
      user_id: 7,
      title: 'Beratung',
      mwst_type: 1,
      mwst_is_net: true,
      positions: [
        { type: 'KbPositionCustom', text: 'Beratung', amount: '2.5', unit_price: '150.00', account_id: 3200, tax_id: 16 },
        { type: 'KbPositionArticle', article_id: 12, amount: '1' },
        { type: 'KbPositionText', text: 'Danke', show_pos_nr: false },
      ],
    });
  });

  it('sends prices that include VAT as gross (mwst_is_net false), so bexio adds no VAT on top', async () => {
    const line = { type: 'custom', text: 'Beratung', unitPrice: '1.00', taxId: 16 };
    const including = await call('create_invoice', { contactId: 21, taxMode: 'including', lines: [line] });
    expect(including.writes()[0]?.body).toMatchObject({ mwst_type: 0, mwst_is_net: false });
    const exempt = await call('create_quote', { contactId: 21, taxMode: 'exempt', lines: [line] });
    expect(exempt.writes()[0]?.body).toMatchObject({ mwst_type: 2, mwst_is_net: true });
    // A draft whose prices were net becomes gross when the change says including.
    const changed = await call('update_invoice_draft', { invoiceId: 3, taxMode: 'including' });
    expect(changed.writes()[0]?.body).toMatchObject({ mwst_type: 0, mwst_is_net: false });
    // No tax mode given: bexio's own setting stays, nothing about tax is sent.
    const none = await call('create_invoice', { contactId: 21, lines: [line] });
    expect(none.writes()[0]?.body).not.toHaveProperty('mwst_type');
    expect(none.writes()[0]?.body).not.toHaveProperty('mwst_is_net');
  });

  it('refuses a custom line without a tax before anything is sent, also on a document exempt from tax', async () => {
    for (const [tool, input] of [
      ['create_invoice', { contactId: 21, taxMode: 'exempt', lines: [{ type: 'custom', text: 'Beratung', unitPrice: '1.00' }] }],
      ['create_quote', { contactId: 21, lines: [{ type: 'custom', text: 'Beratung', unitPrice: '1.00' }] }],
      ['change_invoice_lines', { invoiceId: 3, changes: [{ action: 'add', type: 'custom', text: 'Beratung', unitPrice: '1.00' }] }],
    ] as const) {
      const { result, text, writes } = await call(tool, input as never);
      expect(result.isError, tool).toBe(true);
      expect(text, tool).toContain('A custom line needs a taxId');
      expect(writes(), tool).toHaveLength(0);
    }
    // An item line keeps the tax of the item.
    const item = await call('create_invoice', { contactId: 21, lines: [{ type: 'item', itemId: 12 }] });
    expect(item.result.isError).toBeUndefined();
  });

  it('checks the lines before anything is sent', async () => {
    for (const lines of [[{ type: 'item' }], [{ type: 'custom', text: 'x' }], [{ type: 'text', text: 'x', unitPrice: '1.00' }], [{ type: 'custom', unitPrice: '1.00' }]]) {
      const { result, writes } = await call('create_invoice', { contactId: 21, lines } as never);
      expect(result.isError).toBe(true);
      expect(writes()).toHaveLength(0);
    }
  });

  it('sends only the fields a contact change gives, and the street with a house number', async () => {
    const { result, writes } = await call('update_contact', { contactId: 21, email: 'ny@eksempel.test', city: null });
    expect(result.isError).toBeUndefined();
    expect(writes()[0]?.body).toEqual({ mail: 'ny@eksempel.test', city: null });
    expect(result.structuredContent).toMatchObject({ before: { mail: 'buchhaltung@eksempel.test', city: 'Zürich' } });
    // The street alone: nothing else of the contact is sent again (bexio refused the whole contact with 422).
    const street = await call('update_contact', { contactId: 21, street: 'Seeweg' });
    expect(street.writes()[0]?.body).toEqual({ street_name: 'Seeweg' });
    // Only the house number or an address addition: the street goes with it, as bexio requires.
    const house = await call('update_contact', { contactId: 21, houseNumber: '7a' });
    expect(house.writes()[0]?.body).toEqual({ street_name: 'Bahnhofstrasse', house_number: '7a' });
    const addition = await call('update_contact', { contactId: 21, addressAddition: 'Gebäude C', street: 'Seeweg' });
    expect(addition.writes()[0]?.body).toEqual({ street_name: 'Seeweg', address_addition: 'Gebäude C' });
    // A house number cleared needs no street.
    const cleared = await call('update_contact', { contactId: 21, houseNumber: null });
    expect(cleared.writes()[0]?.body).toEqual({ house_number: null });
    // No bank details can be given.
    const iban = await call('update_contact', { contactId: 21, iban: 'CH9300762011623852957' } as never);
    expect(iban.result.isError).toBe(true);
    expect(iban.writes()).toHaveLength(0);
  });

  it('registers time as a duration on a date', async () => {
    const { result, writes } = await call('create_timesheet', { businessActivityId: 1, date: '2026-02-02', duration: '1:30', projectId: 9, text: 'Planung' });
    expect(result.isError).toBeUndefined();
    expect(writes()[0]?.body).toEqual({
      user_id: 7,
      client_service_id: 1,
      text: 'Planung',
      allowable_bill: true,
      pr_project_id: 9,
      tracking: { type: 'duration', date: '2026-02-02', duration: '1:30' },
    });
  });

  it('searches with fixed fields and refuses a search text with wildcards or quotes', async () => {
    const { result, calls } = await call('list_contacts', { search: 'Muster', kind: 'person', limit: 10 });
    expect(result.isError).toBeUndefined();
    expect(calls[0]).toEqual({
      method: 'POST',
      path: '/2.0/contact/search',
      body: [
        { field: 'name_1', value: 'Muster', criteria: 'like' },
        { field: 'contact_type_id', value: '2', criteria: '=' },
      ],
    });
    for (const search of ['50%', 'a"b', 'a\\b']) {
      const refused = await call('list_contacts', { search });
      expect(refused.result.isError, search).toBe(true);
      expect(refused.calls).toHaveLength(0);
    }
    const plain = await call('list_invoices', {});
    expect(plain.calls.map(entry => `${entry.method} ${entry.path}`)).toEqual(['GET /2.0/kb_invoice']);
  });

  it('finds every issued invoice not paid yet with status unpaid: pending, partly paid and overdue', async () => {
    const byStatus: Record<string, unknown[]> = {
      '8': [{ id: 40, kb_item_status_id: 8 }, { id: 12, kb_item_status_id: 8 }],
      '16': [{ id: 33, kb_item_status_id: 16 }],
      '31': [{ id: 50, kb_item_status_id: 31 }],
    };
    const invoices = () => {
      const fake = fakeBexio();
      const inner = fake.fetchImpl.getMockImplementation()!;
      fake.fetchImpl.mockImplementation(async (input, init) => {
        const response = await inner(input, init);
        if (new URL(String(input)).pathname !== '/2.0/kb_invoice/search') return response;
        const status = (JSON.parse(String(init?.body)) as Array<{ field: string; value: string }>).find(c => c.field === 'kb_item_status_id')?.value;
        return Response.json(byStatus[status ?? ''] ?? []);
      });
      return fake;
    };
    const { result, calls } = await call('list_invoices', { status: 'unpaid', contactId: 21, limit: 3 }, invoices());
    expect(result.isError).toBeUndefined();
    const searches = calls.filter(entry => entry.path === '/2.0/kb_invoice/search');
    expect(searches.map(entry => (entry.body as Array<{ field: string; value: string }>)[0])).toEqual([
      { field: 'kb_item_status_id', value: '8', criteria: '=' },
      { field: 'kb_item_status_id', value: '16', criteria: '=' },
      { field: 'kb_item_status_id', value: '31', criteria: '=' },
    ]);
    expect(searches.every(entry => (entry.body as Array<{ field: string }>).some(c => c.field === 'contact_id'))).toBe(true);
    // Newest first across the statuses, then the page.
    expect((result.structuredContent as { invoices: Array<{ id: number }> }).invoices.map(i => i.id)).toEqual([50, 40, 33]);
    const next = await call('list_invoices', { status: 'unpaid', limit: 3, offset: 3 }, invoices());
    expect((next.result.structuredContent as { invoices: Array<{ id: number }> }).invoices.map(i => i.id)).toEqual([12]);
    // pending alone is still bexio's pending.
    const pending = await call('list_invoices', { status: 'pending' }, invoices());
    expect(pending.calls.filter(entry => entry.path === '/2.0/kb_invoice/search')).toHaveLength(1);
    // A page beyond what one search can give is refused before anything is sent.
    const deep = await call('list_invoices', { status: 'unpaid', offset: 1990, limit: 50 }, invoices());
    expect(deep.result.isError).toBe(true);
    expect(deep.calls.filter(entry => entry.path === '/2.0/kb_invoice/search')).toHaveLength(0);
  });

  it('uploads a file as multipart and refuses a type that does not match the name', async () => {
    const fake = fakeBexio({ 'POST /3.0/files': [{ id: 13, uuid: g(13), name: 'beleg.pdf' }] });
    const { result } = await call('upload_file', { fileName: 'beleg.pdf', contentType: 'application/pdf', contentBase64: Buffer.from('%PDF-1.4').toString('base64') }, fake);
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ file: { id: 13, uuid: g(13) } });
    const mismatch = await call('upload_file', { fileName: 'beleg.png', contentType: 'application/pdf', contentBase64: 'AAAA' });
    expect(mismatch.result.isError).toBe(true);
    expect(mismatch.writes()).toHaveLength(0);
  });
});

describe('the connection check', () => {
  it('gives a reason with our own text when bexio refuses the refresh token', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) =>
      String(input) === TOKEN_URL ? new Response('{"error":"invalid_grant","error_description":"Jane"}', { status: 400 }) : Response.json({}),
    );
    const result = await testGateway({ refreshToken: KEY, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, fetchImpl } as never).callTool('check_connection', {});
    expect(result.structuredContent).toMatchObject({ connected: false, reason: 'access_refused', httpStatus: 400 });
    expect(JSON.stringify(result)).not.toMatch(/invalid_grant|Jane/);
  });
});

describe('what a change logs', () => {
  it('logs ids, dates, kinds and field names, never names, addresses or amounts', () => {
    const contact = resolveBexioChange('update_contact', { contactId: 21, name: 'Muster AG', email: 'a@eksempel.test' });
    expect(contact).toEqual({ ok: true, change: { tool: 'update_contact', action: 'update', record: 'contact', movesMoney: false, requiresConfirmation: false, values: { contactId: 21, fields: 'email,name' } } });
    const payment = resolveBexioChange('register_invoice_payment', { invoiceId: 8, amount: '100.50', date: '2026-02-01', bankAccountId: 11 });
    expect(payment).toMatchObject({ ok: true, change: { action: 'register_payment', values: { invoiceId: 8, bankAccountId: 11, date: '2026-02-01' } } });
    expect(JSON.stringify(payment)).not.toContain('100.50');
    const bill = resolveBexioChange('book_bill', { billId: g(1).toUpperCase() });
    expect(bill).toMatchObject({ ok: true, change: { values: { billId: g(1) } } });
    expect(resolveBexioChange('get_invoice', { invoiceId: 3 })).toEqual({ ok: false, reason: 'get_invoice is not a write tool.' });
  });

  it('marks no tool as moving money or needing confirmation, and every write has a change', () => {
    for (const tool of bexioToolCatalog) {
      expect(tool.requiresConfirmation).toBe(false);
      if (tool.riskLevel !== 'read') expect(tool.change?.movesMoney, tool.name).toBe(false);
    }
  });
});
