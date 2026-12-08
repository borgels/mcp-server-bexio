# mcp-server-bexio

A [Model Context Protocol](https://modelcontextprotocol.io) server for [bexio](https://www.bexio.com), the Swiss business software for accounting, invoicing and projects. It lets an MCP client (Claude or any other MCP-capable assistant) read the contacts, invoices, quotes, orders, bills from suppliers, items, projects, time entries, accounts, journal, taxes, bank accounts and files of one bexio company and, when enabled, do the everyday work in it: keep contacts and items, draft, issue and e-mail invoices and quotes, turn quotes into orders and invoices, send reminders, register payments in the accounts, register and book bills from suppliers, book manual entries, keep projects, register time, and upload files.

> This is an independent, unofficial project. It is not developed, endorsed or supported by bexio AG. It uses only bexio's public API (API 2.0, 3.0 and 4.0).

- Read-only by default; writes are opt-in per instance. Which writes a person may make is the embedding host's decision; the server covers the API a bookkeeper, a salesperson and a project lead use every day.
- Deletion is only of drafts (an invoice, a quote, a bill from a supplier) and of lines on a document that can still be changed, checked on the record right before the delete. Nothing issued, booked, paid or sent is deleted, and no booked manual entry is changed. An issued invoice that is not paid can be canceled as bexio cancels it: it stays with its number and history, marked canceled. The chart of accounts, taxes, currencies, bank accounts, users and the company's settings are read only. No tool orders a payment or moves money, no tool takes a receiver of money or mail, and no bank details are sent, whatever the configuration.
- One company per instance: the refresh token belongs to the company the person signed in to, and no tool input can name another.
- Amounts in and out are exact to the Rappen: every amount is a decimal with at most two decimals, written as text (`"1240.50"`), and is sent in the form each endpoint documents without rounding.
- Two transports: stdio for local clients, stateless streamable HTTP for containers and gateways.
- Embeddable: the `./gateway` export exposes the same tools, validation, policy and audit to a host application.

## Tools

| Tool | Purpose |
|---|---|
| `bexio_check_connection` | Whether bexio accepts the connection and shows the company; on failure a reason code and what to do. |
| `bexio_get_company_profile` | The company: name, legal form, address, VAT and trade register numbers. |
| `bexio_list_users` | The users, read only (for the responsible person on a document). |
| `bexio_list_settings` | Lists from the settings, read only: units, payment types, countries, languages, contact groups, project statuses and types, business activities, timesheet statuses, account groups, business years, VAT periods, currencies, document templates. |
| `bexio_list_contacts` / `bexio_get_contact` | Customers, suppliers and persons, by name, e-mail, city or kind. |
| `bexio_create_contact` / `bexio_update_contact` *(write)* | Create or change a contact; the change answers with the old values. |
| `bexio_list_invoices` / `bexio_get_invoice` / `bexio_list_invoice_payments` | Sales invoices by status, contact or date; one invoice with lines; its payments. |
| `bexio_create_invoice` *(write)* | Create a draft invoice with lines (custom lines, item lines, text lines). |
| `bexio_update_invoice_draft` *(write)* | Change the header of a draft invoice. |
| `bexio_change_invoice_lines` / `bexio_change_quote_lines` / `bexio_change_order_lines` *(write)* | Add, change and remove up to 50 lines of a draft invoice or quote, or a pending order, in one call. |
| `bexio_cancel_invoice` *(write)* | Cancel an issued invoice that is not paid; it stays with its number and history, marked canceled. |
| `bexio_issue_invoice` / `bexio_mark_invoice_sent` *(write)* | Issue a draft invoice; mark an issued invoice as sent. |
| `bexio_send_invoice` *(write)* | E-mail an issued invoice to the contact's own address in bexio (no receiver can be given). |
| `bexio_register_invoice_payment` *(write)* | Register in the accounts a payment received on an issued invoice; moves no money. |
| `bexio_delete_invoice_draft` *(delete)* | Delete a draft invoice. |
| `bexio_list_reminders` | The payment reminders of an invoice. |
| `bexio_create_reminder` / `bexio_send_reminder` / `bexio_mark_reminder_sent` *(write)* | Create the next reminder; e-mail it to the contact's own address; mark it as sent. |
| `bexio_list_quotes` / `bexio_get_quote` | Quotes by status, contact or date. |
| `bexio_create_quote` / `bexio_update_quote_draft` *(write)* | Create a draft quote with lines; change the header of a draft. |
| `bexio_issue_quote` / `bexio_accept_quote` / `bexio_decline_quote` / `bexio_mark_quote_sent` *(write)* | Move a quote along. |
| `bexio_send_quote` *(write)* | E-mail an issued quote to the contact's own address in bexio. |
| `bexio_create_order_from_quote` / `bexio_create_invoice_from_quote` *(write)* | Turn a pending or confirmed quote into an order or a draft invoice. |
| `bexio_delete_quote_draft` *(delete)* | Delete a draft quote. |
| `bexio_list_orders` / `bexio_get_order` | Orders by status, contact or date. |
| `bexio_create_order` / `bexio_update_order` / `bexio_create_invoice_from_order` *(write)* | Create an order, change a pending one, invoice it. |
| `bexio_list_bills` / `bexio_get_bill` / `bexio_list_bill_payments` | Bills from suppliers (purchase module) and their payments; bank details left out. |
| `bexio_create_bill` / `bexio_update_bill_draft` *(write)* | Register a bill as a draft with lines (the supplier's address comes from the contact); change a draft. |
| `bexio_book_bill` *(write)* | Book a draft bill; what bexio needs to book it is checked first, and bexio's reason is given when it refuses. |
| `bexio_register_bill_payment` *(write)* | Register in the accounts a payment made outside bexio on a booked bill (type MANUAL); orders no payment, names no receiver. |
| `bexio_delete_bill_draft` *(delete)* | Delete a draft bill. |
| `bexio_list_items` / `bexio_get_item` | Items (products and services). |
| `bexio_create_item` / `bexio_update_item` *(write)* | Create or change an item. |
| `bexio_list_projects` / `bexio_get_project` | Projects. |
| `bexio_create_project` / `bexio_update_project` / `bexio_archive_project` *(write)* | Create, change, archive or reactivate a project. |
| `bexio_list_timesheets` / `bexio_get_timesheet` | Time entries by project, user or customer. |
| `bexio_create_timesheet` / `bexio_update_timesheet` *(write)* | Register time (a duration on a date), change a time entry. |
| `bexio_list_accounts` | The chart of accounts, read only. |
| `bexio_get_journal` / `bexio_list_manual_entries` | The journal for a period or an account; the manual entries. |
| `bexio_trial_balance` / `bexio_income_statement` | Trial balance (debit, credit and balance per account) and income statement (earnings, expenditures and result) for a period given as dates or as a business year, computed from the journal in the currency of the general ledger. |
| `bexio_aged_receivables` / `bexio_aged_payables` | What is open on issued invoices and on booked bills from suppliers at a date, by days past due (not due, 0-30, 31-60, 61-90, over 90), per currency and per customer or supplier. |
| `bexio_create_manual_entry` *(write)* | Book a manual entry: single, group or compound (the compound lines must balance to the Rappen). |
| `bexio_list_taxes` | VAT rates, read only. |
| `bexio_list_bank_accounts` / `bexio_get_bank_account` | The company's own bank accounts, read only; full account numbers (IBAN, QR-IBAN, account number, postal account) left out. |
| `bexio_list_files` / `bexio_get_file` / `bexio_get_file_usage` | Files in the inbox and where they are used. |
| `bexio_upload_file` *(write)* | Upload a file (PDF, image, CSV, text, XML, Word or Excel; at most 10 MB) to the inbox, to attach to a bill. |

Every change to an existing record reads it first and checks its status: an issued, booked, paid or canceled document is refused with our own text, and nothing is sent. A delete answers with `deleted` and the record's number and status under `before`. Answers keep bexio's field names; a third party's bank details (the IBAN or account number of a supplier on a bill or a payment, every `receiver_*` field) and embedded images are left out, and message lists inside a successful answer (`errors`, `warnings`) are reduced to their number.

**Not in bexio's API:** credit notes ("No, currently Credit Notes are not available", bexio API FAQ). An issued invoice is corrected in bexio itself.

**Not covered yet** (issues in this repository): reverting an issued invoice to a draft, discount and subtotal lines added to an existing document, deliveries, expenses, purchase orders, outgoing payments by IBAN or QR (they order a payment and name a receiver, and stay outside this server), bank payments, notes and tasks, project milestones and work packages, files on manual entries, PDFs and file downloads, the payroll API (employees, absences, paystubs), deleting a time entry, deleting a reminder or marking it unsent, additional addresses and contact persons on a contact, and copying a document.

## Access to bexio

The server uses bexio's OAuth 2.0 / OpenID Connect authorization code flow ([bexio's documentation](https://docs.bexio.com), "Authentication"):

1. The integrator creates an app at [developer.bexio.com](https://developer.bexio.com) with an allowed redirect URL. bexio recommends a separate app (client id and secret) for production. The client id and secret are kept in the host's secret store or the server environment, never in a repository.
2. A person in the company signs in to bexio and gives the app access, with the scopes `openid offline_access` and the scopes the tools need: `contact_edit`, `kb_invoice_edit`, `kb_offer_edit`, `kb_order_edit`, `article_edit`, `project_edit`, `monitoring_edit`, `accounting`, `bank_account_show`, `file` and `general` (write scopes include read access). A connection with fewer scopes works for the tools those scopes cover; the others answer with HTTP 403.
3. The host keeps the refresh token from that.

bexio applies both the scopes and the rights of the person who connected: a tool can do only what that person may do in bexio. The purchase API (bills) is available only to companies that use bexio's purchase module.

A sending tool always uses the e-mail address the contact has in bexio. A contact's address can itself be changed with `bexio_update_contact`, and that change is logged like any other; a host that wants a check between the two sees both in its log.

The server exchanges the refresh token for an access token at `auth.bexio.com` (with the client id and secret in the form body). **bexio hands out a new refresh token at every renewal**, and the docs ask apps to use the new one. The server uses it at once and gives it to the host (`onRefreshToken` on the gateway), or writes it back to `BEXIO_REFRESH_TOKEN_FILE`. The offline session closes when it is not renewed within a year. A personal access token (60 days, for personal use only) is not a way to give a service access.

### bexio's terms for integrators

bexio does not restrict API access, and no partnership is needed to start. But bexio's General Terms and Conditions Marketplace (section 4.4) say: when a business model built on the API connects at least five bexio accounts, the operator must send a self-declaration to `marketplace@bexio.com`; otherwise bexio may restrict the API or charge a reasonable fee. **The operator of a service built on this server must therefore send that self-declaration when five bexio accounts are connected** (and before the fifth if possible). The terms say nothing about AI.

## Data

- **Nothing is stored.** The server keeps no answers, not even briefly in memory between calls. Only the access token lives in memory for its lifetime.
- **Passed on only at the user's request.** Answers go only to the client of the person who called the tool.
- **The audit log** (when enabled) holds ids, dates, codes and flags, never names, amounts or free text.
- bexio keeps its data in Switzerland; the API has one address, `api.bexio.com`.

## Quick start

Requires Node.js 22 or later, a bexio app and a connected company (see [Access to bexio](#access-to-bexio)). The package is not on npm; install it from the tarball attached to a [GitHub release](https://github.com/borgels/mcp-server-bexio/releases) (replace `0.2.3` with the version you want):

```bash
npm install -g https://github.com/borgels/mcp-server-bexio/releases/download/v0.2.3/mcp-server-bexio-0.2.3.tgz
```

This puts the `mcp-server-bexio` command (the stdio server) on your PATH. Or build from source:

```bash
git clone https://github.com/borgels/mcp-server-bexio.git
cd mcp-server-bexio
npm ci
npm run build
# the stdio server is then: node dist/transports/stdio.js
```

Claude Code:

```bash
claude mcp add bexio \
  --env BEXIO_CLIENT_ID=<client id> --env BEXIO_CLIENT_SECRET=<client secret> \
  --env BEXIO_REFRESH_TOKEN_FILE=<path to a file with the refresh token> \
  -- mcp-server-bexio
```

Claude Desktop (`claude_desktop_config.json`), or any client that launches stdio servers:

```json
{
  "mcpServers": {
    "bexio": {
      "command": "mcp-server-bexio",
      "env": {
        "BEXIO_CLIENT_ID": "<client id>",
        "BEXIO_CLIENT_SECRET": "<client secret>",
        "BEXIO_REFRESH_TOKEN_FILE": "<path to a file with the refresh token>"
      }
    }
  }
}
```

From a source checkout, use `"command": "node"` with `"args": ["/path/to/mcp-server-bexio/dist/transports/stdio.js"]` instead.

### Docker and HTTP

Images are published to `ghcr.io/borgels/mcp-server-bexio`: `latest` and the commit SHA from `main`, and `vX.Y.Z` for release tags. The container serves streamable HTTP at `/mcp` on port 3000, plus an unauthenticated `GET /healthz`.

```bash
TOKEN=$(openssl rand -hex 32); echo "$TOKEN"
docker run -d --name bexio-mcp -p 127.0.0.1:3000:3000 \
  -v bexio-data:/data -e BEXIO_REFRESH_TOKEN_FILE=/data/refresh-token \
  -e BEXIO_CLIENT_ID=<client id> -e BEXIO_CLIENT_SECRET=<client secret> \
  -e MCP_HTTP_TOKEN="$TOKEN" \
  ghcr.io/borgels/mcp-server-bexio:latest

claude mcp add --transport http bexio http://127.0.0.1:3000/mcp \
  --header "Authorization: Bearer $TOKEN"
```

To keep an audit log in the container, mount a writable directory and point `BEXIO_AUDIT_LOG` into it (e.g. `-v bexio-audit:/audit -e BEXIO_AUDIT_LOG=/audit/audit.jsonl`); the image runs as the `node` user and `/app` is not writable.

Clients send `Authorization: Bearer <MCP_HTTP_TOKEN>`. The server will not start on a non-loopback address without a token of at least 32 characters. It does not terminate TLS; run it behind a reverse proxy or gateway that does.

## Configuration

Configuration is read from the environment (see `.env.example`). Invalid numbers, booleans, URLs and unknown tool names stop the server at startup. Booleans accept `true`/`false`, `1`/`0`, `yes`/`no` and `on`/`off`.

### Upstream API

| Variable | Default | Description |
|---|---|---|
| `BEXIO_CLIENT_ID` | – | **Required.** Client id of the bexio app. |
| `BEXIO_CLIENT_SECRET` | – | **Required.** Client secret of the bexio app. |
| `BEXIO_REFRESH_TOKEN` | – | The refresh token. Set this or `BEXIO_REFRESH_TOKEN_FILE`. |
| `BEXIO_REFRESH_TOKEN_FILE` | – | A file that holds the refresh token; each new one is written back to it (owner-only). |
| `BEXIO_BASE_URL` | `https://api.bexio.com` | Base URL of the API. Must be `https` (loopback `http` is allowed for local mocks). |
| `BEXIO_TOKEN_URL` | `https://auth.bexio.com/realms/bexio/protocol/openid-connect/token` | Token address. |
| `BEXIO_ALLOW_CUSTOM_BASE_URL` | `false` | Allow addresses other than bexio's. |
| `BEXIO_TIMEOUT_MS` | `30000` | Timeout per request attempt. |
| `BEXIO_MAX_CONCURRENCY` | `4` | Maximum concurrent requests (at most 10). |
| `BEXIO_MAX_RESPONSE_BYTES` | `10485760` | Largest response body read (at most 100 MB). |

### Access control

| Variable | Default | Description |
|---|---|---|
| `BEXIO_ENABLE_WRITES` | `false` | Enable the write tools. |
| `BEXIO_DISABLED_TOOLS` | – | Comma-separated tool names to disable, with or without the `bexio_` prefix. |
| `BEXIO_AUDIT_LOG` | – | Path of a JSONL audit log: one record per tool call start, finish and error, with ids, dates, codes and flags in clear text, no free text or search, the number of lines of a document, duration, status and the caller passed by an embedding host. Write tools refuse to run if the log cannot be written. |

### HTTP transport

| Variable | Default | Description |
|---|---|---|
| `MCP_HTTP_TOKEN` | – | Bearer token, at least 32 printable ASCII characters (also on loopback). Required unless bound to loopback. |
| `MCP_HTTP_HOST` or `HOST` | `127.0.0.1` (`0.0.0.0` in the image) | Bind address; `MCP_HTTP_HOST` takes precedence. |
| `PORT` | `3000` | Listen port. |
| `MCP_ALLOWED_ORIGINS` | localhost origins | Comma-separated browser origins allowed to call the server. |
| `MCP_ALLOW_ANY_ORIGIN` | `false` | Allow any origin; requires a token. |
| `MCP_ALLOWED_HOSTS` | loopback names on a loopback bind | Comma-separated accepted `Host` header names. |
| `MCP_MAX_BODY_BYTES` | `10485760` | Maximum request body. |
| `MCP_AUTH_FAILURE_LIMIT`, `MCP_AUTH_FAILURE_WINDOW_MS` | `20`, `60000` | Failed-authentication limit per client address; `0` disables it. |
| `MCP_HTTP_ALLOW_UNAUTHENTICATED` | `false` | Permit a non-loopback bind without a token. Only for isolated networks. |

## Rate limits and retries

bexio limits the calls a minute per company and answers 429 when the limit is reached; the limit is given in `RateLimit-*` headers, and its size is not documented. The client runs at most 4 requests at once. Reads (and searches, which change nothing) are retried on 429, 502, 503 and 504 and on transient network errors, honouring `Retry-After`, within a budget of 10 seconds. **A write is sent once and never again**: bexio documents no idempotency key, so a write that got a 429, a 5xx, a timeout or a network error is returned to the caller as an error and not repeated (a 401 is the one exception: the access token was not accepted and nothing was done, so the token is renewed and the request sent once more).

## Embedding (`./gateway`)

A host application can run the tools in-process instead of over MCP:

```ts
import { createBexioGateway, bexioToolCatalog } from 'mcp-server-bexio/gateway';

const gateway = createBexioGateway({
  clientId: app.clientId,
  clientSecret: app.clientSecret,
  refreshToken: connection.refreshToken,
  onRefreshToken: token => saveForConnection(token),
  policy: { enableWrites: true, disabledTools: [] },
});
const result = await gateway.callTool('list_invoices', { status: 'pending' }, { caller: 'user-1' });
```

- **Explicit credentials.** `clientId`, `clientSecret` and `refreshToken` are required; a missing value throws when the gateway is created. The secrets pass key admission. A gateway never reads `BEXIO_*` credentials or addresses from the environment, so one tenant cannot silently fall back to the process's credentials. The stdio and HTTP transports still read them from the environment.
- **Save every new refresh token.** bexio rotates the refresh token at every renewal; `onRefreshToken` is called with the new one as soon as bexio hands it out (the call does not wait for a promise it returns, and a callback that fails does not fail the call). A host that does not save it may lose the connection.
- **Several tenants in one process.** Create one gateway per connected company, and renew one refresh token at a time. The limit of calls at once is per instance. Each instance redacts error text, tool results and audit records with its own secrets only; no secret is kept in a process-wide registry, and a dropped instance releases them.
- **Instance policy from the host.** Pass `policy` to `createBexioGateway`: `enableWrites` (default false), `disabledTools` (must name known tools) and `audit`, a function that receives each audit record instead of `BEXIO_AUDIT_LOG` (without it the instance writes no audit; a write tool does not run if the sink throws on its start record). An instance with `policy` reads none of `BEXIO_ENABLE_WRITES`, `BEXIO_DISABLED_TOOLS`, `BEXIO_AUDIT_LOG` or `BEXIO_ALLOW_CUSTOM_BASE_URL`. Each call runs in a scope of its own, and every audit record is redacted as a whole with the instance's own secrets before the sink sees it. The limits (`BEXIO_TIMEOUT_MS`, ...) are still read from the environment. Per-user and per-tenant authorization is the host's job.
- **Result format.** A successful `callTool` result has `structuredContent` and one text block: a short summary, a blank line, and the same data as compact JSON. An error result has only its text, and, when bexio answered with an HTTP error (or a redirect, which is refused), `failure: { httpStatus, requestId?, bexioReason? }`: the status, bexio's correlation id when it is a hex id, and, when bexio refused a change as invalid (HTTP 400, 409 or 422 on a write), bexio's reason, cleaned (see (b)). Never the response body as it is or bexio's error code.
- **Changes for a host log.** `resolveBexioChange(tool, input)` (and `gateway.resolveChange`) says what a write will change before it is sent: the action (`create`, `update`, `delete`, `issue`, `send`, `mark_sent`, `register_payment`, `accept`, `decline`, `convert`, `archive`, `book`, `upload`), the record and only ids, UUIDs, dates, counts, codes, flags and the names of changed fields, never names, amounts or texts. No tool moves money, so `movesMoney` and `requiresConfirmation` are false for all.
- **Tool catalog.** `bexioToolCatalog` is a frozen list of every tool: `name` (without the `bexio_` prefix), `title`, `description`, `riskLevel` (`read`, `write` or `destructive`), `enabledByDefault`, `inputSchema` (JSON Schema), `broad` (false for every tool here), `requiresConfirmation`, `change` and `upstream`, the API requests the tool may make (`access`, `method` and path template; a search is a read `POST .../search`). It is generated from the same tool table as the MCP server.

## Threat model

What this server guarantees about the secrets (client secret, refresh token, access token), and what it does not. It is the yardstick for every change that touches errors, results or audit.

**Scope.** Guarantees (a), (b) and (c) apply to the embeddable gateway (`./gateway`), the surface a multi-tenant host uses. The standalone MCP server, configured from the environment for one company, keeps best-effort redaction: its errors and audit records are redacted with its secrets, but it is not held to these guarantees.

**Guaranteed:**

- **(a) The secrets never reach anything persisted or shared:** audit sinks and the audit log file, logs, error texts, export hooks or files. Errors are our own texts; audit records and everything a gateway instance returns are redacted with the instance's own secrets before they leave it.
- **(b) No vendor-controlled free text in errors, but bexio's reason for refusing a change.** An error carries our own fixed text, the HTTP status, numbers we parse (Retry-After), and codes from a fixed list we wrote down (a document status); never a response body as it is, a vendor code, a redirect's `Location`, or the message of an error thrown while reading a response. One exception, because without it a caller cannot put a refused change right: when bexio refuses a write with HTTP 400, 409 or 422, its reason is read from the documented fields of the error body only (`message`, `detail`, `errors`), at most 16 KB of JSON, reduced to letters, the digits 0-9 and plain punctuation (no double quotes, angle brackets or at-signs), runs of nine or more digits replaced however they are spaced, cut to 300 characters, redacted, and dropped whole when it holds a whole secret (a reason that only shares some characters with a secret is passed on as bexio gave it). It is marked as bexio's words and is never written to the audit log. Message lists inside a successful answer are reduced to their number. Errors never quote a configuration value.
- **(c) Results go only to the tenant whose credentials they are.** One gateway instance per company; its refresh token is fixed when it is created; every call runs in a scope of its own; nothing about a tenant is kept in process-wide state.

**Not guaranteed (residual risk):** a vendor that deliberately echoes a secret back in data. Results are redacted on a best-effort basis: the exact secret and its URL- and JSON-encoded forms, in strings, object keys and the string form of numbers and booleans, are replaced by `"‹redacted›"` before anything is serialised. Only the whole secret is matched in a result, an error text, bexio's reason or a value `resolveChange` gives: the system's data is passed on as it came, and a text that only shares some characters with a secret is ordinary data. A secret that comes back otherwise transformed (cut short, split into pieces, reversed, re-encoded, hashed) is not recognised. **What leaves a gateway does not hold a secret**: every output is checked in its final form and replaced by a fixed fallback (`src/fallbacks.ts`) when it fails the check. A tool result as a whole (outer fields such as `isError` included) must not hold a whole secret in any of its forms; the tool list, audit records, stderr lines and construction errors must not hold a piece of 6 characters of one. Pieces are looked for only there, never in what goes back to the caller (`SecretRedactor.forRecords`), and a value derived from a secret and something public (base64 of `id:secret`, say) is added with `addDerived`, so it is only ever matched whole.

**Key admission.** A gateway accepts only secrets of printable ASCII (0x21-0x7E) of at least 16 characters that share no piece of 6 characters with a string literal in `src/` (`src/fixed-corpus.generated.ts`, kept up to date by a test). The refusal is a fixed text that never repeats the secret.

## Security model

- **One shared identity.** Every caller acts with the rights of the bexio user who connected the company. Writes are limited to those in the tool table, and the client refuses any other write path (`ALLOWED_WRITES`), any search outside the search endpoints (`ALLOWED_SEARCHES`), any write body with bank details or a receiver of money, and any outgoing payment that is not a registration of one made outside bexio (`writeBodyRefusal`), before it is sent.
- **Per-user authorization belongs in front of the server.** The server checks a single bearer token and does not know the end user. For multi-user use, run it behind an identity-aware gateway that decides which users may call which tools, or embed the tools through `./gateway` and pass the caller identity into the audit log.
- **Tool access is not data access.** A gateway controls who may call which tool; every permitted caller still sees everything the connection can see.
- **Writes are off by default.** Write tools are annotated as writes (not read-only); the delete tools are also annotated as destructive and check the record right before the delete. Read-only tools get a client that refuses everything but GET and the search endpoints. When `BEXIO_AUDIT_LOG` is set, a write tool does not run unless its start record is written.
- **Upstream content is untrusted input.** Data returned by the API may be written by anyone with access to the company. Tool results label it as data.
- **Tokens stay on bexio's hosts.** Redirects are never followed, the addresses must use `https` on `api.bexio.com` and `auth.bexio.com`, and error messages and audit records are redacted and size-capped.
- **The HTTP transport fails closed.** It refuses to start on a non-loopback address or with any origin allowed unless a token is set, compares tokens in constant time, throttles failed authentication per client address, checks `Origin` and `Host` (DNS rebinding), and caps request bodies.

Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## Sources

Everything here is built from bexio's public documentation; no bexio account was used to build it, and the tests run against a fake bexio with answers shaped as documented.

- The bexio API and its OpenAPI document (API 3.0.0): <https://docs.bexio.com>.
- Authentication, scopes and the identity provider: <https://docs.bexio.com> ("Authentication", "API Scopes").
- General Terms and Conditions Marketplace (November 2024), section 4.4: <https://cdn.www.bexio.com/assets/content/documents/legal/bexio_marketplace_agb_EN.pdf>.

## Development

```bash
npm run dev          # stdio transport
npm run dev:http     # HTTP transport on 127.0.0.1:3000
npm run typecheck
npm test
npm run build
```

Project layout:

| Path | Contents |
|---|---|
| `src/tools/bexio.ts` | Shared tool table (MCP and gateway), policy and audit wrapper. |
| `src/bexio/resources.ts` | The reads and how every answer is cleaned. |
| `src/bexio/changes.ts` | The changes, with the status checks before each. |
| `src/bexio/client.ts` | Upstream client: OAuth, allowed writes and searches, retries. |
| `src/bexio/` | Policy, audit, tool annotations, value rules (ids, dates, amounts). |
| `src/transports/` | stdio and HTTP entry points; HTTP auth, origin and host checks. |
| `src/gateway.ts` | Embeddable entry point (`./gateway` export). |
| `src/config-env.ts` | Validated environment readers. |

## Releasing

1. Bump the version in `package.json`, `server.json` (`version`) and `src/version.ts`; tests and CI check that they agree. Update `CHANGELOG.md`. Merge.
2. Tag the merged commit and push the tag: `git tag vX.Y.Z && git push origin vX.Y.Z`.
3. `release.yml` tests and packs the tarball and attaches it to a GitHub release for the tag; `publish.yml` pushes the `vX.Y.Z` image. Publishing to npm and the MCP Registry is off until the package is on npm; the header of `.github/workflows/release.yml` says how to turn it on.

## License

The code is source-available under the [Functional Source License, Version 1.1, ALv2 Future License](LICENSE) (FSL-1.1-ALv2).

In plain words:

- **Allowed:** reading the code, running it, changing it, using it inside your own organisation (also commercially), using it for non-commercial education and research, and contributing changes back.
- **Not allowed:** making it, or something built from it, available to others as a commercial product or service that competes with it, for example a hosted service with the same functionality.
- **Becomes Apache-2.0:** each version is also licensed under the Apache License 2.0 from two years after it is released.

The terms in [LICENSE](LICENSE) are what apply; this summary does not replace them.
