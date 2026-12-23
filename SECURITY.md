# Security

## Reporting a vulnerability

Please do not open a public issue. Contact: <https://shadojus.com/#kontakt>. Describe the affected surface
(library, HTTP server, CLI, MCP server, Python client, `docs/` page) and how to reproduce it.

## Design

- No runtime dependencies, no secrets, no API keys, no telemetry.
- Outgoing requests go only to the HTTPS hosts in `ALLOWED_HOSTS`. Redirects are not followed, responses are capped at 5 MiB.
- The HTTP server is read-only (`GET`, `HEAD`, `OPTIONS`), binds to `127.0.0.1` by default and rate-limits per client.
- The MCP server runs over stdio, opens no port, and its tools neither run commands nor access files chosen by the caller.
- Live results are cached in a directory only the current user can access.

## Running the HTTP server behind a proxy

Set `TRUST_PROXY` to the number of reverse proxies in front of the server (`1` for a single one) so that the rate
limit applies per visitor. Leave it unset when the server is reachable directly: `X-Forwarded-For` is then ignored.
