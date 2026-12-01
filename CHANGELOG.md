# Changelog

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
