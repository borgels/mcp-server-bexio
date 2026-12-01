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
    [`GET /4.0/purchase/bills/${g(1)}`]: { id: g(1), status: 'DRAFT', supplier_id: 21, contact_partner_id: 7, bill_date: '2026-02-01', due_date: '2026-03-01', manual_amount: false, amount_calc: 99.95, currency_code: 'CHF', item_net: false, attachment_ids: [], address: { lastname_company: 'Muster AG', type: 'COMPANY' }, line_items: [{ id: g(50), position: 0, amount: 99.95, tax_calc: 7.4 }], discounts: [] },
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
      line_items: [{ id: g(50), position: 0, amount: 99.95 }],
      discounts: [],
    });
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

  it('never shows a third party’s bank details, but shows the company’s own bank account', async () => {
    const payments = await call('list_bill_payments', { billId: g(2) });
    expect(JSON.stringify(payments.result)).not.toMatch(/CH93|receiver_/);
    const bill = await call('get_bill', { billId: g(3) });
    expect(JSON.stringify(bill.result)).not.toContain('CH93');
    const own = await call('get_bank_account', { bankAccountId: 11 });
    expect(own.result.structuredContent).toMatchObject({ bankAccount: { iban_nr: 'CH5604835012345678009' } });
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
    expect(JSON.stringify(result)).not.toMatch(/"name":"lib\.model/);
    expect(taxes[0]).toMatchObject({ code: 'UN81', digit: '303', value: 8.1, type: 'sales_tax' });
  });

  it('gives a bank account’s type as bexio sends it', async () => {
    const fake = fakeBexio({ 'GET /3.0/banking/accounts': [{ id: 11, name: 'Kasse', type: 'cash', currency_id: 1, account_id: 76 }, { id: 12, name: 'Geschäftskonto', type: 'bank', currency_id: 1, account_id: 77 }] });
    const { result } = await call('list_bank_accounts', {}, fake);
    expect(result.structuredContent).toMatchObject({ bankAccounts: [{ id: 11, type: 'cash' }, { id: 12, type: 'bank' }] });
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
      positions: [
        { type: 'KbPositionCustom', text: 'Beratung', amount: '2.5', unit_price: '150.00', account_id: 3200, tax_id: 16 },
        { type: 'KbPositionArticle', article_id: 12, amount: '1' },
        { type: 'KbPositionText', text: 'Danke', show_pos_nr: false },
      ],
    });
  });

  it('checks the lines before anything is sent', async () => {
    for (const lines of [[{ type: 'item' }], [{ type: 'custom', text: 'x' }], [{ type: 'text', text: 'x', unitPrice: '1.00' }], [{ type: 'custom', unitPrice: '1.00' }]]) {
      const { result, writes } = await call('create_invoice', { contactId: 21, lines } as never);
      expect(result.isError).toBe(true);
      expect(writes()).toHaveLength(0);
    }
  });

  it('keeps the fields bexio needs on a change of a contact', async () => {
    const { result, writes } = await call('update_contact', { contactId: 21, email: 'ny@eksempel.test', city: null });
    expect(result.isError).toBeUndefined();
    expect(writes()[0]?.body).toEqual({ contact_type_id: 1, name_1: 'Muster AG', user_id: 7, owner_id: 7, mail: 'ny@eksempel.test', city: null });
    expect(result.structuredContent).toMatchObject({ before: { mail: 'buchhaltung@eksempel.test', city: 'Zürich' } });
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
