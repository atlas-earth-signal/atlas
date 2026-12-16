# ATLAS Design

ATLAS aggregates disaster and infrastructure information from many external
sources, normalizes it into a single event model, and delivers alerts.
This document is the design record for ATLAS; there is no separate
change ledger. History lives in git.

## Decisions

- TypeScript + Node.js everywhere (Node >= 22, production and CI assumption
  Node 22), npm workspaces, `tsc` build + `node` execution. Tests run
  on the standard `node:test` runner.
- SQLite (`node:sqlite`, the Node standard library) is the only
  datastore. No PostgreSQL / Redis / Celery. Scheduling and the
  delivery queue run in-process with persisted state.
- React + Vite console, built to `packages/console/dist` and served
  by the same Node process.
- Windows single-executable distribution (`platform/windows/`,
  docs/windows-exe.md): the same server bundle plus console assets
  embedded in a Node.js SEA binary, tray-resident, data under
  `%LOCALAPPDATA%\ATLAS`. The server core is unchanged; the desktop
  entry (`packages/server/src/desktop-main.ts`) only prepares the
  data folder / config file and bridges to the same env-var config.
  PNG flash images fall back to SVG there (no native resvg).
- Public-ready: no personal infrastructure data or secrets in the repo,
  safe defaults (loopback bind, delivery dry-run, opt-in destinations),
  MIT license.
- Commits: English Conventional Commits, SSH-signed.

## Boundaries

```
console ──HTTP/SSE──▶ server ──▶ ingest ──▶ core
                        │                    ▲
                        └────▶ delivery ─────┘
```

| Package | Responsibility | May depend on |
|---|---|---|
| `packages/core` | Event model, canonical kinds (34), severity, fingerprint/dedup, lifecycle, config validation, JSON logging, SQLite store + migrations | nothing |
| `packages/ingest` | Source catalogue (display names/attribution), adapter interface, adapters, poll scheduler | core |
| `packages/delivery` | Webhook/Discord delivery, persistent queue, cooldown, retries, recovery notices, digest aggregation + rate limiting | core |
| `packages/server` | HTTP API, SSE, token auth, public/admin DTO separation, wiring, static console | core, ingest, delivery |
| `packages/console` | React dashboard (overview, map, archive, approvals, delivery decisions) | HTTP only |

Dependency direction is enforced by `npm run check-boundaries`
(`scripts/check-boundaries.ts`) in CI (`npm run verify`).

## Data model

- `events` — one row per deduplicated event. Identity is a fingerprint
  (source + external id, or kind/region/minute/title fallback). A content
  hash distinguishes "updated" from "unchanged". Status is
 `active | resolved | expired`. There are 34 canonical kinds;
   `earthquake` is an alias of `quake`.
- `source_state` — per-source health, failure count, backoff, circuit
  breaker, next run. A failed fetch is recorded as ill-health ("unknown"),
  never as "no events": it does not resolve/expire events or trigger
  recovery notifications.
- `raw_payloads` — capped copies of fetched payloads for reprocessing and
  debugging, pruned by retention.
- `delivery_queue` — persistent delivery jobs with attempts and backoff
  (single-event and digest jobs, with source/immediate/metadata columns).
- `delivery_digest_items` — transitions held in aggregation windows;
  persisted, so windows and rate-limit carry-over survive restarts.
- `delivery_decisions` — audit log of throttling decisions (immediate /
  aggregated / digested / carried / offset / dropped-overflow /
  suppressed-initial / cooldown / below-threshold), dry-run included;
  exposed to operators at `GET /api/v1/delivery-decisions` with counters,
  decision/source filters, paging, linked-job dry-run status, and a
  per-bucket pending summary. The console's 配信判定 tab (`#/delivery`)
  renders counters, pending buckets, and filterable history from it;
  the admin token is entered in the UI and kept in sessionStorage only
  (loopback-only deployments without a token need no entry).

Retention defaults: resolved/expired events 90 days, raw payloads 30 days
(configurable; 0 disables pruning for that class).

## Ingest

One source = one adapter: `fetch()` (raw payload) + pure `parse()`
(normalized events), fixture-tested. The scheduler applies per-source
intervals with jitter, exponential backoff on failure, and a circuit
breaker (opens after 5 consecutive failures for 15 minutes). Errors are
classified (source / network / rate-limit / auth-config / format /
internal); internal errors do not count against the source. Sources that
need credentials are skipped — not failed — when the credential is absent,
and credentials travel in headers, never URLs.

Implemented (27 routes): soramame (nationwide hourly CSV,
PM2.5 exceedances only), fdma (report listing; PDF damage tables
structured only when validation passes), and telecom-outage
(Docomo status table; SoftBank/Rakuten notice lists) were verified
live where egress allowed. Eight sources are opt-in only because their
upstream terms grant no redistribution licence, restrict reuse, or
could not be confirmed (evac-yahoo, soramame, telecom-outage,
power-outage, bmkg, evac-portal, mlit-road, nowphas — per-source review in
docs/data-sources.md, checked 2026-12-12); fdma is PDL 1.0 and on by
default. jma-xml classifies telegrams by title across the four
public Atom feeds (eqvol/extra/regular/other), generating the
weather kinds (warning, forecast nationwide, outlook, marine-*,
tornado, record/linear rain, sediment, flood, typhoon,
weather-info, quake-advisory, tide-info) with duplicate telegram
variants suppressed; gdacs adds global-alert (attribution-required,
automatic-estimate disclaimer carried). Wolfx/dmdata EEW redistribution limits and kawabou's
collection guidance are documented there too; xroad fetches and
validates observations but generates no events.

Push-type sources (wolfx-ws, dmdss) run on a WebSocket transport
(`packages/ingest/src/ws.ts`) beside the polling scheduler: reconnect
with exponential backoff + jitter, silence detection where the
upstream heartbeat cadence is known, and health semantics where a
never-established connection is "unknown" (not a source failure) and
a dropped established connection counts as one failure. Neither ever
resolves or expires existing events. The dmdata ticket URL is treated
as a secret (never logged or stored); its API key travels in a Basic
auth header. See `docs/source-coverage.md` for the route table and
the route × kind matrix.

## Delivery policy

- Dry-run by default. Live delivery requires `ATLAS_DELIVERY_MODE=live`
  plus a destination URL; misconfiguration fails startup.
- New/updated events deliver only at or above
  `ATLAS_DELIVERY_MIN_SEVERITY` (default `medium`). Recovery and expiry
  notices always deliver (whether the original was above threshold
 is approximated).
- Updates are suppressed inside the cooldown window (default 30 min)
  per event.
- Retries: exponential backoff (30s doubling, cap 30 min), default
  5 attempts, then the job is marked failed and stays inspectable.

### Throttling / digest aggregation

High-volume sources (mlit-road ~1.3k closures, jma tile frames up to
245/735 events) must not turn into per-event notification bursts.
Aggregation is on by default (`ATLAS_DELIVERY_AGGREGATION=off` restores
per-event delivery):

- Severity at/above `ATLAS_DELIVERY_IMMEDIATE_SEVERITY` (default `high`)
  is delivered immediately, outside aggregation and the rate limit.
  Note this means tile level 4 (high) / 5 (critical) still arrive
  individually; set the threshold to `critical` to aggregate level 4.
- Everything else is held in a per source × kind window
  (`ATLAS_DELIVERY_DIGEST_WINDOW_SEC`, default 60s) and sent as one
  digest: counts, severity breakdown, up to
  `ATLAS_DELIVERY_DIGEST_MAX_EXAMPLES` (5) representative examples, and
  a console reference (`ATLAS_CONSOLE_URL` when set). Discord digests
  use an embed within Discord limits; generic webhooks get
  `type: "atlas.digest"` with structured aggregation metadata.
- Non-immediate deliveries are rate-limited per source
  (`ATLAS_DELIVERY_RATE_LIMIT_COUNT` per
  `ATLAS_DELIVERY_RATE_LIMIT_WINDOW_SEC`, default 5/10min). Excess
  digests are carried to the next window — never dropped — and the
  carry is stated in the digest. Two bounds keep this finite: a
  pending cap per bucket (`ATLAS_DELIVERY_DIGEST_MAX_PENDING`, 5000;
  overflow is dropped and recorded as `dropped-overflow`), and a max
  age (`ATLAS_DELIVERY_DIGEST_MAX_AGE_SEC`, 3600) after which a digest
  force-flushes past the rate limit.
- A recovery/expiry that arrives while its event is still in a window
  is offset inside that digest ("occurred → recovered") instead of a
  separate notice; mass recoveries after delivery aggregate like
  anything else.
- First-sync backlog (first successful fetch of a source, e.g. ~1.3k
  pre-existing road closures on a fresh DB) becomes one digest per
  source across kinds, high severity included, flushed when the sync
  completes. `ATLAS_DELIVERY_INITIAL_SYNC=silent` records decisions
  only; `normal` treats backlog as fresh occurrences.
- Windows, carry-over, and decisions persist in SQLite, so a restart
  mid-window loses nothing; the flush runs on the delivery tick.
  Dry-run records the same jobs and decisions without sending.

## Security / RBAC / approval

- Loopback bind by default; non-loopback requires `ATLAS_ADMIN_TOKEN`
  (≥16 chars) or startup fails.
- Roles via bearer tokens: `ATLAS_ADMIN_TOKEN` (admin),
  `ATLAS_OPERATOR_TOKEN` (approve/reject, delivery audit, reprocess
  dry-run), `ATLAS_VIEWER_TOKEN` (admin DTOs). 401 = unauthenticated,
  403 = insufficient role. No tokens at all keeps the loopback-only
  compatibility mode. Token comparison is constant-time (SHA-256).
- Approval gate (default off): `ATLAS_APPROVAL_KINDS` and/or
  `ATLAS_APPROVAL_MIN_SEVERITY` (both set = AND) hold matching
transitions in `approval_requests` (schema v3) with an event
  snapshot; operators approve/reject in the console (`#/approvals`)
  or API, with audit (role, time, note) and TTL expiry
  (`ATLAS_APPROVAL_TTL_SEC`, default 86400). Approval releases the
  snapshot into normal delivery; decisions are recorded as
  `approval-pending|approved|rejected|expired`.

## Flash images, map, archive, reprocessing, bot

- Flash image: SVG event card (1200×675) designed to be understood
 in 3 seconds. Top band answers
  何が・どこで・どれくらい・いつ and nothing else: kind chip +
  reader-facing status （速報/続報/解除； severity is colour only,
  no 重要度/新規 labels), header time, a short derived headline
  (place for quake/EEW/volcano, phenomenon for tsunami/evacuation,
  cleaned title otherwise — never inventing facts), one
  primary-metric panel per kind （最大震度 in official JMA colours /
  予想される津波の高さ / 警戒レベル / 地震の規模 / 停電戸数，
  only from data present in the event), fact chips in priority
  order, and a supplement box carrying only sentences that add
  information (action guidance first, then outlook; restatements of
  震源地・深さ・規模 are dropped; whole sentences only, never a
  dangling "…"), plus a one-line JMA intensity description so the
  number means something. Minimum font sizes (headline 60, panel
  value up to 72, supplement 27, footer 20, map labels 16) keep
  headline/place/metric readable at Discord thumbnail width
  (~400px). The map is real geography: accurate coastline and
  prefecture boundaries, a zoomed inset centred on the epicentre
  with the affected prefecture(s) hatched + outlined (legend
  「対象地域」; a pattern, not an intensity colour, so it cannot
  be misread as observed shaking), an epicentre label pill with
  leader line, collision-checked prefecture/city labels (reserved
  zones for overview, scale bar, north arrow, epicentre label),
  the intensity legend at full size below the map frame, and a
  Japan/world overview thumbnail labelled 赤枠＝表示範囲.
  Overseas events switch to a regional window over world
  coastlines; no coordinates = no map (region panel instead).
  Geography is bundled Natural Earth data (public domain,
  https://www.naturalearthdata.com): prefectures from
  ne_10m_admin_1_states_provinces, world from
  ne_50m_admin_0_countries, Douglas-Peucker simplified and
  delta-encoded in `packages/delivery/src/geo-data.ts` (~144KB;
  regenerate with `scripts/build-geo-data.py`). Schematic reference
  only — not for navigation or evacuation decisions. Preview at
  `GET /api/v1/events/:id/image.svg` and `.../image.png` (same auth;
  internal sources hidden without a token).
  PNG rasterization uses the optional `@resvg/resvg-js` dependency
  (MPL-2.0, ~4.3MB platform package, ~80ms/card with a subset TTF,
  ~0.4–0.9s with system CJK TTCs). It is optional because a native
  module is a platform-specific native dependency, so it stays
  optional rather than a hard runtime requirement; sharp (heavier
  libvips/fontconfig) and headless Chrome (~150MB) were rejected. Fonts are not bundled (a JIS level-1+2 Noto Sans JP
  subset measures ~2.6MB per weight): a CJK font is discovered at
  runtime (`ATLAS_FLASH_FONT_PATH` file/dir, else common system
  locations for Noto Sans CJK/JP, IPA, Hiragino, Yu Gothic, …).
  Without the rasterizer or a CJK font, PNG requests return 501 and
  delivery attachments fall back to SVG — never tofu, never a failed
  delivery. `ATLAS_FLASH_IMAGE_PNG=off` disables PNG entirely.
  `ATLAS_FLASH_IMAGE_ATTACH=on` (default off) attaches PNG (preferred,
  Discord inline preview) or SVG to Discord webhook/bot posts as
  multipart, and embeds `image: {format, pngBase64|svg}` in generic
  webhooks. Domestic quakes with per-station intensity additionally
  render the intensity distribution map described in README.md (JMA
  細分区域 fill from P2P points); other events keep this card.
- Map: console `#/map`, a self-implemented slippy map (Web Mercator,
  no Leaflet dependency — tile math is small and this keeps the
  console dependency-light for bundle/licence reasons).
  Tile layers: GSI pale （淡色） and standard （標準）, OpenStreetMap,
  plus an operator-configured custom template; region presets
  （全国/北海道/東北/関東/中部/近畿/中国・四国/九州・沖縄）, fit-to-events,
  wheel/pinch/drag/double-click/keyboard zoom-pan, zoom-linked
  screen-grid clusters, popups, severity/kind/source filters, dark
  theme tile inversion. Tiles are fetched by the browser directly
  from the provider (never proxied, viewport tiles only — no
  prefetch/bulk download) with attribution always visible:
  「国土地理院」 linking to the GSI tile list page, and
  「© OpenStreetMap contributors」 linking to the OSM copyright page,
  per each provider's terms. Settings: `ATLAS_MAP_TILES` (off =
  schematic only), `ATLAS_MAP_TILE_LAYER`, `ATLAS_MAP_TILE_URL` +
  `ATLAS_MAP_TILE_ATTRIBUTION` for custom, exposed public-safely at
  `GET /api/v1/console-config`. Self-hosted tiles: with
  `ATLAS_MAP_TILE_SOURCE` set to an XYZ tile directory
  (`{z}/{x}/{y}.png|jpg|webp`) or an `.mbtiles` file (single SQLite
  artifact, TMS flip handled, metadata supplies
  format/attribution/zoom), the server itself serves
  `GET /tiles/{z}/{x}/{y}.png` (ETag + Cache-Control revalidation,
  404 for absent tiles, numeric-coordinate validation so requests
  cannot escape the tile root) and the console gains a
  「自前ホスト（オフライン）」 layer, which becomes the default.
  PMTiles was deferred (range-request directory parsing; MBTiles
  already covers the one-file case). No tile data is bundled
  (capacity/licensing) — see `docs/self-hosted-tiles.md` for building
  tiles from licensed data (OSM/ODbL, GSI terms) without bulk
  downloading provider tiles. Tiles are served unauthenticated like
  the console; a configured but invalid source fails startup. If no
  tile loads (offline/provider unreachable) or tiles are disabled,
  the map falls back to the
  self-drawn SVG schematic (equirectangular, coarse coastline) with a
  notice and retry. Events without coordinates and out-of-frame
  counts are shown explicitly, with latest-event time. Not for
  evacuation decisions. (The flash-image map uses bundled Natural
  Earth geometry instead — see above.)
- Archive: `GET /api/v1/archive` (period/source/kind/severity/
  status/keyword, paging) + console `#/archive`. Retention bounds
  it: resolved/expired events pruned after
  `ATLAS_RETENTION_EVENT_DAYS` (default 90).
- Raw-payload reprocessing: payloads are stored capped at 1MB,
  pruned after `ATLAS_RETENTION_RAW_DAYS` (default 30), never
  returned by the API. `POST /api/v1/raw-payloads/:id/reprocess`
  dry-runs by default (transition diff), `apply: true` is admin-only
  and feeds transitions into delivery/SSE.
- Discord bot (default disabled): slash commands via the
  interactions endpoint (`POST /api/v1/discord/interactions`,
  Ed25519-verified, enabled by `ATLAS_DISCORD_PUBLIC_KEY`) —
  status/events/subscribe/unsubscribe/subscriptions with
  manage-channels gating, subscriptions persisted in
`discord_subscriptions` (schema v4). `ATLAS_DISCORD_BOT_TOKEN`
  enables per-channel fan-out jobs (event + digest) through the same
  persistent queue. No gateway connection is made by the server
  itself; command registration is an operator step using
  `BOT_COMMAND_DEFINITION`.
- Delivery decisions also stream over SSE as
  `event: delivery-decision` with a public-safe payload (decision,
  source display name, kind, severity, transition, time).
- `/healthz` returns only `{"status":"ok"}`.
- Public DTOs exclude internal source ids, external ids, fingerprints,
  metadata, endpoints, error details, and credential state. Per-surface
  public policy (`packages/server/src/public-policy.ts`): opt-in sources
  are internal by default even when enabled, `ATLAS_PUBLIC_SOURCES` /
  `ATLAS_INTERNAL_SOURCES` override per source, and EEW is gated by
  `ATLAS_PUBLIC_EEW` (summary default / off / full) — applied uniformly
  to DTOs, SSE, flash images, the anonymous console, and bot replies.
  Unknown sources display as 「情報源不明」, never as their internal id.
- Public API hardening for cross-origin sites: CORS allowlist
  (`ATLAS_CORS_ORIGINS`, default off, no `*`), ETag/Cache-Control +
  304 on public GETs, per-IP rate limit (429 + Retry-After,
  authenticated exempt), SSE `id:` + Last-Event-ID replay ring
  buffer with `resync` on gap, cursor paging beside offset, and
  multi-kind / min-severity / period / since filters. See
  `docs/source-coverage.md`.
- Logs are structured JSON with secret-looking keys redacted.
- `scripts/check-public.sh` scans for secret formats and personal
  infrastructure details; CI runs it on every change.

## Remaining work and operator decisions

Implementation gaps and unverified areas are tracked in
docs/known-limitations.md. Decisions that belong to the operator, not the
codebase: which sources to enable/publish (docs/data-sources.md),
whether to register Discord slash commands and enable bot fan-out,
which kinds/severities need the approval gate, and which licensed
dataset/zoom range to build self-hosted tiles from, if any
(docs/self-hosted-tiles.md). Flash-image PNG intentionally depends
on the optional resvg package + a system CJK font, with SVG
fallback, instead of bundling a subset font.

## Localization (Japanese output)

Overseas sources (USGS/EMSC/BMKG/CWA/PTWC, non-Japanese Wolfx
variants) are localized at ingest normalization time, not per
display surface, so console, Discord/webhook text, digests, flash
images, SSE, and the public API all agree. Translation is
deterministic templates + dictionaries (`packages/core/src/localize.ts`:
place-phrase patterns, 16-point compass, miles→km, country/region/
city names, BMKG/CWA/PTWC fixed phrases); no external MT API.
Unknown place names are kept verbatim — never guessed — and recorded
in `metadata.untranslatedTerms` with a process counter and ingest
log field so the dictionary can grow from real misses. Originals are
kept in `metadata.original`; public DTOs exclude metadata as before.
Note: existing overseas events change title/region/body once after
upgrade, producing a single `updated` transition per event.

## Value status （速報値 / 精査値）

How settled an event's values are is structured only where the
source states it, in `metadata.reviewStatus`
(`preliminary` / `reviewed` / `final`), with the raw source value in
`metadata.sourceStatus`, the source's update time in
`metadata.sourceUpdatedAt`, and the magnitude scale in
`metadata.magType`. USGS `automatic`/`reviewed`, PTWC preliminary
magnitude / final statement, Wolfx EEW final flag, and JMA-family
provisional telegram values (p2p issue stages, jma-xml, dmdss) map
onto it; EMSC/BMKG/CWA carry no such distinction and stay unknown —
never guessed. Flash images, delivery text, bot embeds, and the
console label 速報値 / 精査値 / 最終報 accordingly (unknown gets a
neutral 後続報で変わることがあります caveat, not a 速報値 claim), and
magnitude shows its scale when known (`M4.9 (mb)`). The public DTO
exposes `reviewStatus` / `magnitudeType` / `sourceUpdatedAt` as
display metadata (EEW summary masking still nulls them); raw source
status stays admin-only. A preliminary -> reviewed/final change is
an `updated` transition even when values are unchanged, while a
status first appearing on an older record fills in silently so
upgrades do not spam 続報 deliveries.

## Flash-image QA

`scripts/flash-qa.ts` renders the full matrix (34 kinds x 7 variants:
normal/long/no-location/overseas/extreme/missing/hostile) and checks
dimensions, size, text overflow/overlap heuristics, minimum font
16px, WCAG contrast (chip/panel text picks black or white by
relative luminance), escaping/control-character hygiene, SVG/PNG
consistency, font-missing fallback, and generation time. Emoji are
stripped from card text (no emoji font in PNG rendering).
`npm run flash-qa:check` is the fast SVG-only mode; PNG sampling
is opt-in because rasterization dominates the runtime.
`scripts/embed-qa.ts` does the same matrix for Discord embeds
(34 kinds x 7 variants + digest): Discord limits (title 256,
description 4096, fields 25x1024, footer 2048, total 6000),
internal-string/mention hygiene, attribution and disclaimer in the
footer. Discord webhook and bot deliveries share one embed builder;
the flash image is referenced as `attachment://` inside the embed
(rewritten to the actual PNG/SVG filename at send time, removed if
generation fails) and `allowed_mentions` is always `{parse: []}`.

## Operations hardening

- Startup order is config validation -> instance lock -> DB ->
  listen -> workers, so a port conflict or bad config never
  half-runs ingest/delivery. Startup errors are Japanese with cause
  and fix. A pid-file instance lock next to the DB refuses a second
  process on the same DB (double fetch / double send); stale locks
  are reclaimed. **Single process per DB is a hard assumption.**
- Periodic ticks are reentrancy-guarded; shutdown waits (bounded)
  for in-flight ingest/delivery. Settled delivery jobs are pruned
  with event retention; pending jobs never are.
- `GET /api/v1/ops/status` (operator) reports source health/staleness,
  aggregation/approval backlog, recent delivery failures, DB/WAL
  size, clock/timezone, and Japanese warnings; degradation is also
  logged every ~10 minutes.
- Free-text errors are secret-redacted (webhook URLs, bearer/bot
  tokens, credential query params, URL userinfo) before logging or
  API exposure. Discord interactions verify signature freshness
  (±5 min). Backup/restore/drill: see docs/operations.md.
