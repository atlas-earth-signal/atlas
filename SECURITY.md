# Security Policy

## Supported versions

ATLAS is pre-1.0 (`0.x`, see `version` in `package.json`). Only the latest `main` is
supported; security fixes land there and are not backported. Pin a
commit if you need reproducibility, and update promptly.

## Reporting a vulnerability

Please report vulnerabilities **privately** — do not open a public
issue for a security problem.

- Preferred: GitHub **Private Vulnerability Reporting** (repository
  Security tab → "Report a vulnerability"). The maintainer enables
  this when the repository is made public; see
  [docs/publishing.md](docs/publishing.md). If that button is not
  available yet, contact the repository owner through their GitHub
  profile and ask for a private channel.
- Include: affected version/commit, impact, and reproduction steps
  (a minimal config is ideal). Do not include real credentials,
  webhook URLs, or third-party data you are not allowed to share.
- Please allow a reasonable window for a fix before public
  disclosure. There is no bug-bounty programme.

In scope: the ATLAS server/console code in this repository
(authentication/RBAC, public-vs-admin DTO separation, delivery,
ingest parsing, tile serving). Out of scope: upstream data
providers' services, your reverse proxy / TLS setup, and data
accuracy of external sources (report data problems to the provider;
see [docs/data-sources.md](docs/data-sources.md)).

## Design defaults

- The server binds to loopback by default. Binding to a non-loopback
  interface requires `ATLAS_ADMIN_TOKEN` to be set; startup fails otherwise.
- Delivery (webhook / Discord) is dry-run unless `ATLAS_DELIVERY_MODE=live`
  is set explicitly together with a destination URL.
- Credentials are read from environment variables only and are never logged.
  Source credentials are sent in headers, never in URLs.
- Public DTOs never include endpoints, internal source names, error details,
  or credential state.
- `npm run check-public` (working tree) and
  `npm run check-public -- --history` (full git history) scan
  for secrets and personal infrastructure details; both run in CI.
  They complement, not replace, GitHub secret scanning.
- Behind a reverse proxy, set `ATLAS_ADMIN_TOKEN` even though ATLAS
  itself binds loopback: with no tokens configured, every loopback
  connection is treated as admin, and proxied visitors all appear to
  come from loopback. Terminate TLS at the proxy; tokens and webhook
  URLs must not travel in plaintext.
- The console, public APIs, SSE stream, flash images, and
  self-hosted tiles (`/tiles/`) are unauthenticated by design. Treat
  everything they serve as public, including when only the admin API
  was meant to be exposed. Opt-in sources stay internal on these
  surfaces even when enabled; they appear only when also listed in
  `ATLAS_PUBLIC_SOURCES` (see [docs/data-sources.md](docs/data-sources.md)),
  which is a separate, deliberate redistribution decision.
- Delivery approval is off by default: `ATLAS_DELIVERY_MODE=live`
  sends automatically unless the approval gate is configured.
  Startup and `GET /api/v1/ops/status` warn while live delivery runs
  without an approval gate.
