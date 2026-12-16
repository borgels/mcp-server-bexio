# Changelog

## 0.3.1

- `bexio_trial_balance` and `bexio_income_statement` no longer fail when they are called without a period. They then
  take the business year that holds today in Switzerland (`GET /3.0/accounting/business_years`), or the calendar year
  until today when bexio has no such business year, and the answer's `period` says which. Before, a call without
  `from`/`to` or `businessYearId` was refused, although the tool's input schema requires neither. A half period (only
  `from` or only `to`) is still refused.

## 0.3.0

- New read-only `bexio_overdue_by_customer` ("Who owes us money?"), with an `outputSchema` and its answer as
  `structuredContent` (to MCP clients and through `./gateway`, where tool definitions and the catalog now carry
  `outputSchema` for the tools that have one). The open issued invoices (pending, partly paid, unpaid) due before
  today in Switzerland, with what is left to pay (`total_remaining_payments`), summed per customer (`customerId`, the
  contact id, and the contact's name) and by age since each invoice's own due date (1-30, 31-60, 61-90, over 90 days),
  largest first, at most `limit` (default 10, at most 50) customers; totals cover all. The sums are in the base
  currency (the currency of the general ledger, from the journal), added up in whole Rappen; an invoice in another
  currency is counted in `notInBaseCurrency` and left out, never converted. Unpaid invoices without a due date are
  searched for on their own (`is_valid_to` is_null) and counted in `ageUnknown`. `complete` is false past 5 pages of
  2000 per status, when a remainder cannot be read, or when bexio refuses the search for invoices without a due date. No invoice numbers, lines, texts, addresses or e-mails.

- The package is not on npm: README and server.json no longer offer `npx`; install from the tarball on the GitHub
  release. `release.yml` attaches the tarball to a release for the tag and skips npm and the MCP Registry until the
  repository variable `NPM_PUBLISH` is `true`.
- New read-only reports, computed in the server from bexio's own data because the published API has no report
  endpoint: `bexio_trial_balance` and `bexio_income_statement` add up the journal per account for a period given as
  `from`/`to` or as a `businessYearId` (a business year need not be a calendar year), in the currency of the general
  ledger; `bexio_aged_receivables` and `bexio_aged_payables` bucket what is open on issued invoices and booked bills
  from suppliers by days past due at `asOf` (not due, 0-30, 31-60, 61-90, over 90), per currency and per customer or
  supplier. Results have a fixed shape with totals only, never the documents.
- `bexio_list_bank_accounts` and `bexio_get_bank_account` no longer give the full account numbers of the company's
  own bank accounts (`iban_nr`, `qr_invoice_iban`, `bank_account_nr`, `esr_post_account_no`, `esr_besr_id`), as the
  tool description said. They are left out of every answer, at any depth. So is the sender account of a payment
  (`sender_iban`, `sender_bc_no`, `sender_bank_no`, as in `bexio_list_bill_payments`) and any other key that names an
  IBAN.

## 0.2.3

- Redaction of answers: only whole secrets and their encoded forms (as they are, URL-encoded, JSON-escaped) are removed
  from what goes back to the caller: results, their data, error texts, bexio's reason for refusing a change, and the
  values `resolveChange` gives the host's log. This holds for every secret of an instance: the client secret, the
  refresh token, the access token bexio gives, a refresh token bexio rotates and the host's pseudonym key. The
  system's data is otherwise passed on as it came; a result is withheld, bexio's reason dropped or a value left out
  only when it still holds a whole secret. Pieces of a secret are redacted only in audit records, log lines and
  construction errors (`SecretRedactor.forRecords`).
- `SecretRedactor.addDerived`: a value derived from a secret and something that is not secret (base64 of `id:secret`,
  say) is matched whole only. When a replaced access token is let go (`removeSecret`), the rest is rebuilt as it was
  added.
- When one secret contains another, the longer one is replaced first.
- New `test/gateway-whole-secret.test.ts`.

## 0.2.2

Found when a bookkeeper's everyday work was tried through an AI app.

- `list_invoices` with status `unpaid` finds every issued invoice not paid yet: bexio's pending, partly paid and
  unpaid (overdue) together. Before, it asked bexio for its status 31 alone, so a pending invoice past its due date was
  not found. The other statuses find only themselves. A page beyond 2000 invoices is refused for `unpaid`; narrow the
  list by date or contact.
- `taxMode: including` sends `mwst_is_net: false` with `mwst_type: 0`, so bexio takes the prices on the lines as
  including VAT. Before, bexio added VAT on top (1.00 became 1.10). `excluding` and `exempt` send `mwst_is_net: true`.
- A custom line needs a `taxId`, also on a document exempt from tax (then a 0% tax): bexio refuses a line without one.
  It is checked before anything is sent, on created documents and on lines added with `change_*_lines`. An item line
  keeps the tax of the item.

## 0.2.1

- `update_contact` sends only the fields the change gives again, as 0.1 did. Sending the whole contact again (0.2.0)
  was refused by bexio with HTTP 422 for a contact made through the API, even for a change of the street alone. A
  house number or an address addition still takes the contact's street with it when the change gives none, as bexio
  requires.

## 0.2.0

Found when a bookkeeper's everyday work was tried through an AI app against a bexio test company.

- A change bexio refuses as invalid (HTTP 400, 409 or 422) now carries bexio's own reason, cleaned, in the error text
  and as `failure.bexioReason`, so the caller can put the change right (README, (b)).
- `update_bill_draft` keeps the bill's document number (`document_no`); before, a change dropped it, and a bill without
  one cannot be booked.
- `book_bill` checks what bexio needs to book a bill and can be seen on it (a document number, an expense account on
  every line, a due date on or after the bill date) before it sends anything, and its description lists bexio's rules.
- `update_contact` sends the whole contact again with only the fields given changed: bexio checks an edit against what
  is sent, so a house number alone was refused. A change of a draft invoice, quote or order sends every writable field
  of the document again the same way.
- New `change_invoice_lines`, `change_quote_lines` and `change_order_lines`: add, change and remove up to 50 lines of
  a draft invoice or quote, or a pending order, in one call (#6). A changed line keeps what is not given. Each change is
  checked against the document first; if bexio refuses one, the ones before stay done and the rest are not sent.
- New `cancel_invoice`: bexio's cancel of an issued invoice that is not paid. The invoice stays, with its number and
  history, marked canceled (#7).
- `list_taxes` leaves out a tax `code` that is an internal key (`lib.model.tax.ch.….code`). `list_bank_accounts` and
  `get_bank_account` name an account whose bexio name is an internal key by its kind and currency (`Cash CHF`).
- `create_invoice`, `create_quote` and `create_order` say in `taxNote` why bexio added no VAT to taxed lines (most
  likely a company that is not registered for VAT in bexio).
- `create_manual_entry` is described as a journal entry too, so it is found by that name.

## 0.1.1

Found when the tools were first run against a bexio test company (#23).

- `list_taxes`: each tax has a name a person can read. bexio's own `name` is an internal key
  (`lib.model.tax.ch.…`); it is replaced by bexio's `display_name`, or, when that is missing too, by the rate, the type
  and the digit on the VAT form, such as `8.1% sales tax (303)`.
- `list_accounts`: each account has its number in the chart of accounts (`account_no`). The field is still left out of
  every other answer, where it is a bank account number.
- `list_bank_accounts`: the description says what `type` is: bexio's own word for the kind of account (`bank`, or
  `cash` for a cash account), given on unchanged.

## 0.1.0

First version, built from bexio's public OpenAPI document (API 2.0, 3.0 and 4.0).

- Reads: the company profile, users, settings lists, contacts, invoices with payments and reminders, quotes, orders,
  bills from suppliers and their payments, items, projects, time entries, the chart of accounts (read only), the
  journal, manual entries, taxes, the company's own bank accounts (read only) and files.
- Changes in everyday work (off unless writes are enabled): create and change contacts and items; create, change,
  issue, mark as sent and e-mail invoices and quotes; accept and decline quotes; turn quotes into orders and invoices
  and orders into invoices; create and send reminders; register a payment on an invoice in the accounts; register,
  change and book bills from suppliers, and register a payment made outside bexio on a bill (MANUAL); book manual
  entries; create, change, archive and reactivate projects; register and change time; upload files.
- Deletion only of drafts (invoices, quotes, bills), checked right before the delete. Nothing issued is canceled or
  reverted; no booked manual entry is changed; the chart of accounts, taxes, bank accounts, users and settings are
  never changed; no tool orders a payment or names a receiver of money or mail; bank details are never sent, and a
  third party's bank details are never shown.
- Amounts exact to the Rappen: decimals with at most two decimals, written as text, sent without rounding.
- A write is sent once and never repeated (bexio has no idempotency key); reads and searches are retried on 429 and
  5xx within a budget.
- OAuth 2.0 / OpenID Connect with a refresh token that bexio rotates at every renewal: the new token is handed to the
  host (`onRefreshToken`) or written back to `BEXIO_REFRESH_TOKEN_FILE`.
- `check_connection` gives `connected: false` with a fixed reason code and a sentence when the connection fails.
- Embeddable gateway (`./gateway`) with the tool catalog, the upstream requests each tool makes, and what each change
  is for a host log (`resolveBexioChange`).
- Not in bexio's API: credit notes.
