# Configuration

How the server connects to bexio, and every setting it reads.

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

## Environment variables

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

## Docker and HTTP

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
