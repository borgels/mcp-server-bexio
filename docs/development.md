# Development and releasing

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

See also [CONTRIBUTING.md](../CONTRIBUTING.md) and [NEW-SERVER.md](NEW-SERVER.md).

## Sources

Everything here is built from bexio's public documentation; no bexio account was used to build it, and the tests run against a fake bexio with answers shaped as documented.

- The bexio API and its OpenAPI document (API 3.0.0): <https://docs.bexio.com>.
- Authentication, scopes and the identity provider: <https://docs.bexio.com> ("Authentication", "API Scopes").
- General Terms and Conditions Marketplace (November 2024), section 4.4: <https://cdn.www.bexio.com/assets/content/documents/legal/bexio_marketplace_agb_EN.pdf>.
