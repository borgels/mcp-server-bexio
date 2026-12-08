# Security

How the server protects the secrets and the data it reads, and where the responsibility of the client or host begins. Report vulnerabilities as described in [SECURITY.md](../SECURITY.md).

## Data

- **Nothing is stored.** The server keeps no answers, not even briefly in memory between calls. Only the access token lives in memory for its lifetime.
- **Passed on only at the user's request.** Answers go only to the client of the person who called the tool.
- **The audit log** (when enabled) holds ids, dates, codes and flags, never names, amounts or free text.
- bexio keeps its data in Switzerland; the API has one address, `api.bexio.com`.

## Security model

- **One shared identity.** Every caller acts with the rights of the bexio user who connected the company. Writes are limited to those in the tool table, and the client refuses any other write path (`ALLOWED_WRITES`), any search outside the search endpoints (`ALLOWED_SEARCHES`), any write body with bank details or a receiver of money, and any outgoing payment that is not a registration of one made outside bexio (`writeBodyRefusal`), before it is sent.
- **Per-user authorization belongs in front of the server.** The server checks a single bearer token and does not know the end user. For multi-user use, run it behind an identity-aware gateway that decides which users may call which tools, or embed the tools through `./gateway` and pass the caller identity into the audit log.
- **Tool access is not data access.** A gateway controls who may call which tool; every permitted caller still sees everything the connection can see.
- **Writes are off by default.** Write tools are annotated as writes (not read-only); the delete tools are also annotated as destructive and check the record right before the delete. Read-only tools get a client that refuses everything but GET and the search endpoints. When `BEXIO_AUDIT_LOG` is set, a write tool does not run unless its start record is written.
- **Upstream content is untrusted input.** Data returned by the API may be written by anyone with access to the company. Tool results label it as data.
- **Tokens stay on bexio's hosts.** Redirects are never followed, the addresses must use `https` on `api.bexio.com` and `auth.bexio.com`, and error messages and audit records are redacted and size-capped.
- **The HTTP transport fails closed.** It refuses to start on a non-loopback address or with any origin allowed unless a token is set, compares tokens in constant time, throttles failed authentication per client address, checks `Origin` and `Host` (DNS rebinding), and caps request bodies.


## Threat model

What this server guarantees about the secrets (client secret, refresh token, access token), and what it does not. It is the yardstick for every change that touches errors, results or audit.

**Scope.** Guarantees (a), (b) and (c) apply to the embeddable gateway (`./gateway`), the surface a multi-tenant host uses. The standalone MCP server, configured from the environment for one company, keeps best-effort redaction: its errors and audit records are redacted with its secrets, but it is not held to these guarantees.

**Guaranteed:**

- **(a) The secrets never reach anything persisted or shared:** audit sinks and the audit log file, logs, error texts, export hooks or files. Errors are our own texts; audit records and everything a gateway instance returns are redacted with the instance's own secrets before they leave it.
- **(b) No vendor-controlled free text in errors, but bexio's reason for refusing a change.** An error carries our own fixed text, the HTTP status, numbers we parse (Retry-After), and codes from a fixed list we wrote down (a document status); never a response body as it is, a vendor code, a redirect's `Location`, or the message of an error thrown while reading a response. One exception, because without it a caller cannot put a refused change right: when bexio refuses a write with HTTP 400, 409 or 422, its reason is read from the documented fields of the error body only (`message`, `detail`, `errors`), at most 16 KB of JSON, reduced to letters, the digits 0-9 and plain punctuation (no double quotes, angle brackets or at-signs), runs of nine or more digits replaced however they are spaced, cut to 300 characters, redacted, and dropped whole when it holds a whole secret (a reason that only shares some characters with a secret is passed on as bexio gave it). It is marked as bexio's words and is never written to the audit log. Message lists inside a successful answer are reduced to their number. Errors never quote a configuration value.
- **(c) Results go only to the tenant whose credentials they are.** One gateway instance per company; its refresh token is fixed when it is created; every call runs in a scope of its own; nothing about a tenant is kept in process-wide state.

**Not guaranteed (residual risk):** a vendor that deliberately echoes a secret back in data. Results are redacted on a best-effort basis: the exact secret and its URL- and JSON-encoded forms, in strings, object keys and the string form of numbers and booleans, are replaced by `"‹redacted›"` before anything is serialised. Only the whole secret is matched in a result, an error text, bexio's reason or a value `resolveChange` gives: the system's data is passed on as it came, and a text that only shares some characters with a secret is ordinary data. A secret that comes back otherwise transformed (cut short, split into pieces, reversed, re-encoded, hashed) is not recognised. **What leaves a gateway does not hold a secret**: every output is checked in its final form and replaced by a fixed fallback (`src/fallbacks.ts`) when it fails the check. A tool result as a whole (outer fields such as `isError` included) must not hold a whole secret in any of its forms; the tool list, audit records, stderr lines and construction errors must not hold a piece of 6 characters of one. Pieces are looked for only there, never in what goes back to the caller (`SecretRedactor.forRecords`), and a value derived from a secret and something public (base64 of `id:secret`, say) is added with `addDerived`, so it is only ever matched whole.

**Key admission.** A gateway accepts only secrets of printable ASCII (0x21-0x7E) of at least 16 characters that share no piece of 6 characters with a string literal in `src/` (`src/fixed-corpus.generated.ts`, kept up to date by a test). The refusal is a fixed text that never repeats the secret.
