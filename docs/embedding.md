# Embedding (`./gateway`)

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
- **Result format.** A successful `callTool` result has `structuredContent` and one text block: a short summary, a blank line, and the same data as compact JSON. An error result has only its text, and, when bexio answered with an HTTP error (or a redirect, which is refused), `failure: { httpStatus, requestId?, bexioReason? }`: the status, bexio's correlation id when it is a hex id, and, when bexio refused a change as invalid (HTTP 400, 409 or 422 on a write), bexio's reason, cleaned (see (b) in [security.md](security.md#threat-model)). Never the response body as it is or bexio's error code.
- **Changes for a host log.** `resolveBexioChange(tool, input)` (and `gateway.resolveChange`) says what a write will change before it is sent: the action (`create`, `update`, `delete`, `issue`, `send`, `mark_sent`, `register_payment`, `accept`, `decline`, `convert`, `archive`, `book`, `upload`), the record and only ids, UUIDs, dates, counts, codes, flags and the names of changed fields, never names, amounts or texts. No tool moves money, so `movesMoney` and `requiresConfirmation` are false for all.
- **Tool catalog.** `bexioToolCatalog` is a frozen list of every tool: `name` (without the `bexio_` prefix), `title`, `description`, `riskLevel` (`read`, `write` or `destructive`), `enabledByDefault`, `inputSchema` (JSON Schema), `broad` (false for every tool here), `requiresConfirmation`, `change` and `upstream`, the API requests the tool may make (`access`, `method` and path template; a search is a read `POST .../search`). It is generated from the same tool table as the MCP server.
