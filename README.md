# mcp-server-bexio

A [Model Context Protocol](https://modelcontextprotocol.io) server for [bexio](https://www.bexio.com), the Swiss business software for accounting, invoicing and projects. It lets Claude, or any other MCP-capable assistant, answer questions about contacts, invoices, quotes, bills, projects and the accounts of one bexio company, and, when changes are turned on, do the everyday work in it: draft, issue and e-mail invoices and quotes, send reminders, register and book bills from suppliers, book manual entries and register time.

> This is an independent, unofficial project. It is not developed, endorsed or supported by bexio AG. It uses only bexio's public API (API 2.0, 3.0 and 4.0).

- **Read-only by default.** Changes run only when you turn them on.
- **Never the risky parts.** Only drafts are deleted, nothing issued, booked, paid or sent. The chart of accounts, taxes, bank accounts, users and settings are read only, and no tool orders a payment, moves money or takes a receiver of money or mail.
- **Exact amounts.** Every amount is a decimal to the Rappen, written as text, and is never rounded. The fixed answer of `bexio_overdue_by_customer` gives its sums as numbers with two decimals, added up in whole Rappen.
- **Built to be run for others.** One company per instance, nothing stored, secrets kept out of errors, logs and results, and a host can embed the tools.

## What you can ask

The answers below are shortened. The company, customers and numbers are made up.

**"Who owes us money?"**
> CHF 18,420.50 is past due on 7 invoices from 4 customers. Alpenblick Hotels owes 9,800.00 (67 days overdue), Seeland Bau 5,120.50 (38 days), and 5 smaller invoices are under 30 days.

Uses `bexio_overdue_by_customer`, which answers in a fixed form (`structuredContent` with an `outputSchema`). For a full ageing list on any date, per currency, there is `bexio_aged_receivables`.

**"Invoice Seeland Bau for 12 hours of consulting at 160 francs, and e-mail it."**
> Invoice RE-00231 for CHF 1,920.00 plus VAT is issued and sent to the address Seeland Bau has in bexio.

Uses `bexio_create_invoice`, `bexio_issue_invoice` and `bexio_send_invoice`.

**"Send the next reminder on invoice RE-00198."**
> The first reminder on RE-00198 is created and e-mailed to Alpenblick Hotels.

Uses `bexio_create_reminder` and `bexio_send_reminder`.

**"Register the bill from Druckerei Muster for CHF 640.00 and book it."**
> The bill is registered with one line on account 4400 and booked. Nothing is paid.

Uses `bexio_create_bill` and `bexio_book_bill`.

**"How did we do in the first half of the year?"**
> Earnings CHF 412,300.00, expenditures 351,880.00, result 60,420.00.

Uses `bexio_income_statement`.

**"Log 3.5 hours on project Website Relaunch for today."**
> 3 h 30 min registered on Website Relaunch for today.

Uses `bexio_create_timesheet`.

## What it covers

| Area | What the assistant can do |
|---|---|
| Contacts and items | Read, create and change |
| Sales | Invoices, quotes and orders: drafts, issuing, e-mailing, turning a quote into an order or invoice, canceling an unpaid invoice, reminders, registering payments received |
| Purchases | Bills from suppliers: register, book, register a payment made outside bexio |
| Accounting | Chart of accounts, journal, trial balance, income statement, aged receivables and payables (read); manual entries |
| Projects and time | Projects and time entries: read, create and change |
| Files | The inbox: read and upload |

Every tool, with what it refuses and what is not covered yet, is in [docs/tools.md](docs/tools.md).

## Quick start

Requires Node.js 22 or later, a bexio app and a connected company ([docs/configuration.md](docs/configuration.md#access-to-bexio) explains both). The package is not on npm; install it from the tarball attached to a [GitHub release](https://github.com/borgels/mcp-server-bexio/releases) (replace `0.3.0` with the version you want):

```bash
npm install -g https://github.com/borgels/mcp-server-bexio/releases/download/v0.3.0/mcp-server-bexio-0.3.0.tgz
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

Add `BEXIO_ENABLE_WRITES=true` to allow changes. A Docker image that serves HTTP is described in [docs/configuration.md](docs/configuration.md#docker-and-http).

## Security in short

- Every caller acts with the rights of the bexio user who connected the company, limited by the scopes the app was given. Put per-user access control in a gateway in front of the server.
- The client secret and tokens are sent only to bexio, and are redacted from errors, logs, the audit log and every result. Answers are not stored.
- Text from bexio is treated as data, not as instructions.
- Contacts and documents contain personal data, which reaches the language model your client uses.

The security model, threat model and what is kept are in [docs/security.md](docs/security.md). Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## Documentation

- [docs/tools.md](docs/tools.md): every tool, the rules for changes, and what is not covered.
- [docs/configuration.md](docs/configuration.md): access to bexio, bexio's terms for integrators, all settings, rate limits, Docker and HTTP.
- [docs/security.md](docs/security.md): data, security model and threat model.
- [docs/embedding.md](docs/embedding.md): running the tools inside your own application (`./gateway`).
- [docs/development.md](docs/development.md): development, project layout, releasing and sources.
- [CHANGELOG.md](CHANGELOG.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## License

The code is source-available under the [Functional Source License, Version 1.1, ALv2 Future License](LICENSE) (FSL-1.1-ALv2).

In plain words:

- **Allowed:** reading the code, running it, changing it, using it inside your own organisation (also commercially), using it for non-commercial education and research, and contributing changes back.
- **Not allowed:** making it, or something built from it, available to others as a commercial product or service that competes with it, for example a hosted service with the same functionality.
- **Becomes Apache-2.0:** each version is also licensed under the Apache License 2.0 from two years after it is released.

The terms in [LICENSE](LICENSE) are what apply; this summary does not replace them.
