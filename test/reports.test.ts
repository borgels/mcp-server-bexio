// Reports computed from bexio's data: trial balance, income statement and the ageing of receivables and payables,
// against a stand-in bexio with made-up records. Read only, fixed shape, exact to the hundredth.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bexioToolCatalog, type GatewayJsonObject } from '../src/gateway.js';
import { ageBucket, hundredths } from '../src/bexio/reports.js';
import { g, ME, testGateway, texts } from './helpers.js';

const KEY = 'rrrr-pppp-tttt-bbbb-1';
const originalEnv = { ...process.env };

beforeEach(() => {
  for (const name of Object.keys(process.env)) if (name.startsWith('BEXIO_')) delete process.env[name];
});

afterEach(() => {
  process.env = { ...originalEnv };
});

type Call = { method: string; path: string; query: Record<string, string>; body: unknown };

const ACCOUNTS = [
  { id: 1, account_no: '1020', name: 'Bank', account_type: 3, is_active: true },
  { id: 2, account_no: '1100', name: 'Debitoren', account_type: 3, is_active: true },
  { id: 3, account_no: '2000', name: 'Kreditoren', account_type: 4, is_active: true },
  { id: 4, account_no: '3200', name: 'Warenertrag', account_type: 1, is_active: true },
  { id: 5, account_no: '4200', name: 'Warenaufwand', account_type: 2, is_active: true },
  { id: 6, account_no: '6000', name: 'Raumaufwand', account_type: 2, is_active: true },
];

const JOURNAL = [
  // A sale on account, its payment, a purchase and rent, one booking in EUR with its amount in CHF.
  { id: 1, date: '2025-07-03T00:00:00+02:00', debit_account_id: 2, credit_account_id: 4, amount: 1000.5, currency_id: 1, currency_factor: 1, base_currency_id: 1, base_currency_amount: 1000.5, description: 'Verkauf' },
  { id: 2, date: '2025-08-01', debit_account_id: 1, credit_account_id: 2, amount: '600.25', currency_id: 1, currency_factor: 1, base_currency_id: 1, base_currency_amount: '600.25' },
  { id: 3, date: '2025-09-15', debit_account_id: 5, credit_account_id: 3, amount: 100, currency_id: 2, currency_factor: 0.95, base_currency_id: 1, base_currency_amount: 95.1 },
  { id: 4, date: '2026-10-31', debit_account_id: 6, credit_account_id: 1, amount: 0.1, currency_id: 1, currency_factor: 1, base_currency_id: 1, base_currency_amount: 0.2 },
  // Half of a compound booking: only a credit account.
  { id: 5, date: '2026-11-01', debit_account_id: null, credit_account_id: 4, amount: 0.1, currency_id: 1, currency_factor: 1, base_currency_id: 1, base_currency_amount: 0.1 },
  // Unusable: no amount in the ledger's currency and not in it either.
  { id: 6, date: '2026-11-02', debit_account_id: 1, credit_account_id: 4, amount: 50, currency_id: 2, currency_factor: 0.9, base_currency_id: 1 },
];

const CURRENCIES = [
  { id: 1, name: 'CHF', round_factor: 0.05 },
  { id: 2, name: 'EUR', round_factor: 0.01 },
];

/** Open invoices per status (searched by kb_item_status_id). */
const OPEN_INVOICES: Record<string, unknown[]> = {
  '8': [
    { id: 101, document_nr: 'RE-101', contact_id: 21, currency_id: 1, is_valid_from: '2026-11-01', is_valid_to: '2026-12-01', total: '500.00', total_remaining_payments: '500.000000', kb_item_status_id: 8 },
    { id: 102, document_nr: 'RE-102', contact_id: 22, currency_id: 1, is_valid_from: '2026-08-01', is_valid_to: '2026-09-01', total: '120.00', total_remaining_payments: '120.050000', kb_item_status_id: 8 },
  ],
  '16': [
    { id: 103, document_nr: 'RE-103', contact_id: 21, currency_id: 2, is_valid_from: '2026-10-01', is_valid_to: '2026-10-31', total: '300.00', total_remaining_payments: '100.000000', kb_item_status_id: 16 },
  ],
  '31': [
    { id: 104, document_nr: 'RE-104', contact_id: 21, currency_id: 1, is_valid_from: '2026-09-01', is_valid_to: '2026-10-08', total: '80.00', total_remaining_payments: '80.000000', kb_item_status_id: 31 },
    // Fully paid by credit notes: not open.
    { id: 105, contact_id: 23, currency_id: 1, is_valid_from: '2026-09-01', is_valid_to: '2026-10-01', total_remaining_payments: '0.000000', kb_item_status_id: 31 },
  ],
};

const OPEN_BILLS = [
  { id: g(201), document_no: 'LR-1', status: 'BOOKED', vendor: 'Beispiel Lieferant GmbH', lastname_company: 'Beispiel Lieferant GmbH', currency_code: 'CHF', pending_amount: 250.4, gross: 250.4, bill_date: '2026-11-20', due_date: '2026-12-20', overdue: false },
  { id: g(202), document_no: 'LR-2', status: 'PARTIALLY_PAID', vendor: 'Beispiel Lieferant GmbH', lastname_company: 'Beispiel Lieferant GmbH', currency_code: 'CHF', pending_amount: 50, gross: 100, bill_date: '2026-06-01', due_date: '2026-07-01', overdue: true },
  { id: g(203), document_no: 'LR-3', status: 'BOOKED', vendor: 'Muster Handel AG', lastname_company: 'Muster Handel AG', currency_code: 'EUR', pending_amount: 75.25, gross: 75.25, bill_date: '2026-10-01', due_date: '2026-11-07', overdue: true },
];

function fakeBexio(overrides: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const records: Record<string, unknown> = {
    'GET /3.0/users/me': ME,
    'GET /2.0/accounts': ACCOUNTS,
    'GET /3.0/accounting/journal': JOURNAL,
    'GET /3.0/currencies': CURRENCIES,
    'GET /3.0/accounting/business_years/7': { id: 7, start: '2025-07-01', end: '2026-12-31', status: 'open' },
    'GET /4.0/purchase/bills': { data: OPEN_BILLS, paging: { page: 1, page_size: 500, page_count: 1, item_count: OPEN_BILLS.length } },
    ...overrides,
  };
  const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : init?.body;
    const query = Object.fromEntries(url.searchParams.entries());
    calls.push({ method, path: url.pathname, query, body });
    if (method === 'POST' && url.pathname === '/2.0/kb_invoice/search') {
      if (query.offset !== '0') return Response.json([]);
      const status = (body as Array<{ field: string; value: string }>).find(entry => entry.field === 'kb_item_status_id')?.value ?? '';
      return Response.json(OPEN_INVOICES[status] ?? []);
    }
    const key = `${method} ${url.pathname}`;
    if (key in records) {
      if (method === 'GET' && query.offset !== undefined && query.offset !== '0') return Response.json([]);
      return Response.json(records[key]);
    }
    return Response.json([]);
  });
  return { fetchImpl, calls };
}

async function call(name: string, input: GatewayJsonObject, fake = fakeBexio()) {
  const gateway = testGateway({ accessToken: KEY, fetchImpl: fake.fetchImpl });
  const result = await gateway.callTool(name, input);
  return { result, text: texts(result).join(' '), ...fake };
}

describe('amounts and buckets', () => {
  it('reads amounts as numbers or decimal strings, exactly to the hundredth', () => {
    expect(hundredths(1000.5)).toBe(100050);
    expect(hundredths('19.150000')).toBe(1915);
    expect(hundredths('-0.05')).toBe(-5);
    expect(hundredths(0.1 + 0.2)).toBe(30);
    expect(hundredths('1e3')).toBeUndefined();
    expect(hundredths(null)).toBeUndefined();
    expect(hundredths('abc')).toBeUndefined();
  });

  it('buckets by days past due, 0 being due that day', () => {
    expect(ageBucket('2026-12-09', '2026-12-08')).toBe('notDue');
    expect(ageBucket('2026-12-08', '2026-12-08')).toBe('days0to30');
    expect(ageBucket('2026-11-08', '2026-12-08')).toBe('days0to30');
    expect(ageBucket('2026-11-07', '2026-12-08')).toBe('days31to60');
    expect(ageBucket('2026-10-09', '2026-12-08')).toBe('days31to60');
    expect(ageBucket('2026-10-08', '2026-12-08')).toBe('days61to90');
    expect(ageBucket('2026-09-09', '2026-12-08')).toBe('days61to90');
    expect(ageBucket('2026-09-08', '2026-12-08')).toBe('over90');
  });
});

describe('trial balance', () => {
  it('adds up the journal per account for a business year of 18 months', async () => {
    const { result, calls } = await call('trial_balance', { businessYearId: 7 });
    expect(result.isError).toBeUndefined();
    const journal = calls.find(c => c.path === '/3.0/accounting/journal')!;
    expect(journal.query).toMatchObject({ from: '2025-07-01', to: '2026-12-31', limit: '2000', offset: '0' });
    expect(calls.every(c => c.method === 'GET')).toBe(true);
    expect(result.structuredContent).toEqual({
      trialBalance: {
        period: { from: '2025-07-01', to: '2026-12-31', businessYearId: 7 },
        currency: 'CHF',
        entries: 5,
        skippedEntries: 1,
        accounts: [
          { accountId: 1, accountNo: '1020', name: 'Bank', type: 'assets', debit: '600.25', credit: '0.20', balance: '600.05' },
          { accountId: 2, accountNo: '1100', name: 'Debitoren', type: 'assets', debit: '1000.50', credit: '600.25', balance: '400.25' },
          { accountId: 3, accountNo: '2000', name: 'Kreditoren', type: 'liabilities', debit: '0.00', credit: '95.10', balance: '-95.10' },
          { accountId: 4, accountNo: '3200', name: 'Warenertrag', type: 'earnings', debit: '0.00', credit: '1000.60', balance: '-1000.60' },
          { accountId: 5, accountNo: '4200', name: 'Warenaufwand', type: 'expenditures', debit: '95.10', credit: '0.00', balance: '95.10' },
          { accountId: 6, accountNo: '6000', name: 'Raumaufwand', type: 'expenditures', debit: '0.20', credit: '0.00', balance: '0.20' },
        ],
        totals: { debit: '1696.05', credit: '1696.15', difference: '-0.10' },
      },
    });
  });

  it('takes explicit dates, and refuses a period that is half given, reversed or given twice, without asking bexio', async () => {
    const dated = await call('trial_balance', { from: '2026-01-01', to: '2026-06-30' });
    expect(dated.result.isError).toBeUndefined();
    expect(dated.calls.find(c => c.path === '/3.0/accounting/journal')!.query).toMatchObject({ from: '2026-01-01', to: '2026-06-30' });
    expect(dated.calls.some(c => c.path.startsWith('/3.0/accounting/business_years'))).toBe(false);
    const wrong: GatewayJsonObject[] = [{ from: '2026-01-01' }, { to: '2026-06-30' }, { from: '2026-06-30', to: '2026-01-01' }, { from: '2026-01-01', to: '2026-06-30', businessYearId: 7 }];
    for (const input of wrong) {
      const refused = await call('trial_balance', input);
      expect(refused.result.isError, JSON.stringify(input)).toBe(true);
      expect(refused.calls.filter(c => c.path !== '/3.0/users/me')).toEqual([]);
    }
  });

  it('without a period, takes the business year that holds today in Switzerland', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-31T23:30:00Z')); // 1 January 2027 in Switzerland
    try {
      const years = [
        { id: 6, start: '2025-07-01', end: '2026-12-31', status: 'closed' },
        { id: 8, start: '2027-01-01', end: '2027-12-31', status: 'open' },
      ];
      for (const name of ['trial_balance', 'income_statement']) {
        const { result, calls } = await call(name, {}, fakeBexio({ 'GET /3.0/accounting/business_years': years }));
        expect(result.isError, name).toBeUndefined();
        expect(calls.find(c => c.path === '/3.0/accounting/journal')!.query).toMatchObject({ from: '2027-01-01', to: '2027-12-31' });
        const report = Object.values(result.structuredContent as Record<string, { period: unknown }>)[0]!;
        expect(report.period).toEqual({ from: '2027-01-01', to: '2027-12-31', businessYearId: 8 });
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('without a period and without a business year holding today, takes the calendar year until today', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-16T12:00:00Z'));
    try {
      const { result, calls } = await call('trial_balance', {}, fakeBexio({ 'GET /3.0/accounting/business_years': [{ id: 6, start: '2025-01-01', end: '2025-12-31' }] }));
      expect(result.isError).toBeUndefined();
      expect(calls.find(c => c.path === '/3.0/accounting/journal')!.query).toMatchObject({ from: '2026-01-01', to: '2026-12-16' });
      expect((result.structuredContent as { trialBalance: { period: unknown } }).trialBalance.period).toEqual({ from: '2026-01-01', to: '2026-12-16' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads every page of a long journal', async () => {
    const many = Array.from({ length: 2000 }, (_, i) => ({ id: i + 1, debit_account_id: 1, credit_account_id: 4, amount: 1, currency_factor: 1, base_currency_id: 1, base_currency_amount: 1 }));
    const fake = fakeBexio();
    const inner = fake.fetchImpl.getMockImplementation()!;
    fake.fetchImpl.mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/3.0/accounting/journal') {
        fake.calls.push({ method: 'GET', path: url.pathname, query: Object.fromEntries(url.searchParams.entries()), body: undefined });
        return Response.json(url.searchParams.get('offset') === '0' ? many : JOURNAL.slice(0, 1));
      }
      return inner(input, init);
    });
    const { result, calls } = await call('trial_balance', { from: '2026-01-01', to: '2026-12-31' }, fake);
    expect(calls.filter(c => c.path === '/3.0/accounting/journal').map(c => c.query.offset)).toEqual(['0', '2000']);
    expect((result.structuredContent as { trialBalance: { entries: number } }).trialBalance.entries).toBe(2001);
  });
});

describe('income statement', () => {
  it('gives earnings and expenditures per account and the result', async () => {
    const { result } = await call('income_statement', { from: '2025-07-01', to: '2026-12-31' });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual({
      incomeStatement: {
        period: { from: '2025-07-01', to: '2026-12-31' },
        currency: 'CHF',
        entries: 5,
        skippedEntries: 1,
        earnings: { accounts: [{ accountId: 4, accountNo: '3200', name: 'Warenertrag', amount: '1000.60' }], total: '1000.60' },
        expenditures: {
          accounts: [
            { accountId: 5, accountNo: '4200', name: 'Warenaufwand', amount: '95.10' },
            { accountId: 6, accountNo: '6000', name: 'Raumaufwand', amount: '0.20' },
          ],
          total: '95.30',
        },
        result: '905.30',
      },
    });
  });

  it('shows a loss as a negative result', async () => {
    const fake = fakeBexio({ 'GET /3.0/accounting/journal': [{ id: 1, debit_account_id: 6, credit_account_id: 1, amount: 40, currency_factor: 1, base_currency_id: 1, base_currency_amount: 40 }] });
    const { result } = await call('income_statement', { businessYearId: 7 }, fake);
    expect(result.structuredContent).toMatchObject({ incomeStatement: { earnings: { accounts: [], total: '0.00' }, expenditures: { total: '40.00' }, result: '-40.00' } });
  });
});

describe('aged receivables', () => {
  it('buckets what is open on issued invoices by days past due, per currency and per customer', async () => {
    const { result, calls } = await call('aged_receivables', { asOf: '2026-12-08' });
    expect(result.isError).toBeUndefined();
    const searches = calls.filter(c => c.path === '/2.0/kb_invoice/search');
    expect(searches.map(c => (c.body as Array<{ field: string; value: string }>).find(e => e.field === 'kb_item_status_id')!.value)).toEqual(['8', '16', '31']);
    expect(searches[0]!.body).toContainEqual({ field: 'is_valid_from', value: '2026-12-08', criteria: '<=' });
    expect(calls.filter(c => c.method !== 'GET' && !c.path.endsWith('/search'))).toEqual([]);
    const zero = { notDue: '0.00', days0to30: '0.00', days31to60: '0.00', days61to90: '0.00', over90: '0.00' };
    expect(result.structuredContent).toEqual({
      agedReceivables: {
        asOf: '2026-12-08',
        currencies: [
          { currency: 'CHF', buckets: { ...zero, days0to30: '500.00', days61to90: '80.00', over90: '120.05' }, total: '700.05', documents: 3 },
          { currency: 'EUR', buckets: { ...zero, days31to60: '100.00' }, total: '100.00', documents: 1 },
        ],
        parties: [
          { contactId: 21, currency: 'CHF', buckets: { ...zero, days0to30: '500.00', days61to90: '80.00' }, total: '580.00', documents: 2 },
          { contactId: 22, currency: 'CHF', buckets: { ...zero, over90: '120.05' }, total: '120.05', documents: 1 },
          { contactId: 21, currency: 'EUR', buckets: { ...zero, days31to60: '100.00' }, total: '100.00', documents: 1 },
        ],
      },
    });
    // No document numbers, titles or other records: only the fixed shape.
    expect(JSON.stringify(result.structuredContent)).not.toMatch(/RE-10|document_nr/);
  });

  it('counts the age at another date and for one customer', async () => {
    const { result, calls } = await call('aged_receivables', { asOf: '2026-10-01', contactId: 21 });
    expect(calls.find(c => c.path === '/2.0/kb_invoice/search')!.body).toContainEqual({ field: 'contact_id', value: '21', criteria: '=' });
    const chf = (result.structuredContent as { agedReceivables: { currencies: Array<{ currency: string; buckets: Record<string, string> }> } }).agedReceivables.currencies.find(c => c.currency === 'CHF')!;
    expect(chf.buckets).toMatchObject({ notDue: '580.00', over90: '0.00' });
  });
});

describe('aged payables', () => {
  it('buckets what is open on booked bills by days past due, per currency and per supplier, without bank details', async () => {
    const { result, calls } = await call('aged_payables', { asOf: '2026-12-08' });
    expect(result.isError).toBeUndefined();
    expect(calls.find(c => c.path === '/4.0/purchase/bills')!.query).toMatchObject({ status: 'TODO', bill_date_end: '2026-12-08', page: '1', limit: '500' });
    const zero = { notDue: '0.00', days0to30: '0.00', days31to60: '0.00', days61to90: '0.00', over90: '0.00' };
    expect(result.structuredContent).toEqual({
      agedPayables: {
        asOf: '2026-12-08',
        currencies: [
          { currency: 'CHF', buckets: { ...zero, notDue: '250.40', over90: '50.00' }, total: '300.40', documents: 2 },
          { currency: 'EUR', buckets: { ...zero, days31to60: '75.25' }, total: '75.25', documents: 1 },
        ],
        parties: [
          { supplier: 'Beispiel Lieferant GmbH', currency: 'CHF', buckets: { ...zero, notDue: '250.40', over90: '50.00' }, total: '300.40', documents: 2 },
          { supplier: 'Muster Handel AG', currency: 'EUR', buckets: { ...zero, days31to60: '75.25' }, total: '75.25', documents: 1 },
        ],
      },
    });
  });

  it('is in the catalog as a read-only tool, like the other reports', async () => {
    for (const name of ['trial_balance', 'income_statement', 'aged_receivables', 'aged_payables']) {
      const tool = bexioToolCatalog.find(entry => entry.name === name);
      expect(tool, name).toBeDefined();
      expect(tool!.riskLevel).toBe('read');
      expect(tool!.change).toBeUndefined();
    }
  });
});
