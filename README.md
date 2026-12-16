# ATLAS

Disaster and infrastructure information aggregation and alerting.
ATLAS polls external sources (earthquakes, tsunami, weather, evacuation,
outages, …), normalizes them into one event model, deduplicates and
tracks their lifecycle, and delivers alerts via webhook / Discord.

Built with TypeScript + Node.js, SQLite (`node:sqlite`), a single
process, and npm workspaces.

> **Unofficial — not for life-safety decisions.** ATLAS is an
> unofficial aggregator. Events can be delayed, missing, duplicated,
> or wrong; coverage is partial (for example the JMA forecast source
> covers Tokyo only, and evacuation coverage is limited — see the
> per-source coverage notes in the console / `GET /api/v1/sources`).
> Emergency-earthquake-early-warning values are estimates. Always
> confirm with official announcements (気象庁・自治体などの公式発表)
> and never use ATLAS alone to decide whether to evacuate.
> 本ソフトウェアは非公式であり、避難判断には使えません。

## Documentation by audience

- **Readers / API consumers**: this README (disclaimer, safe
  defaults), [docs/source-coverage.md](docs/source-coverage.md)
  (27 routes × 34 kinds, public visibility, public API surface),
  [docs/compat-api.md](docs/compat-api.md) (a2s-compatible `/v1/*`).
- **Windows desktop**: [docs/windows-exe.md](docs/windows-exe.md)
  (single-executable build, installer, tray, data folder).
- **Operators**: [docs/operations.md](docs/operations.md) (startup,
  configuration, monitoring, backup/restore, troubleshooting),
  [docs/data-sources.md](docs/data-sources.md) (per-source
  redistribution terms), [docs/self-hosted-tiles.md](docs/self-hosted-tiles.md),
  [docs/master-data.md](docs/master-data.md) (operator-supplied
  master datasets), [docs/publishing.md](docs/publishing.md)
  (publish checklist),
  [SECURITY.md](SECURITY.md).
- **Developers**: [DESIGN.md](DESIGN.md) (architecture and
  decisions), [CONTRIBUTING.md](CONTRIBUTING.md) (Google TypeScript
  Style Guide / gts, comment conventions),
  [docs/known-limitations.md](docs/known-limitations.md),
  [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

## Quick start

Requires [Node.js](https://nodejs.org) 22 or newer (Node 22 is the
production and CI assumption; `engines` in `package.json`) with npm, and
outbound network access to the enabled sources. A CJK font is optional (only for PNG flash images;
SVG is used without one). No other services are needed — state is a
single SQLite file.

```sh
npm ci                  # install from package-lock.json (npm workspaces)
cp .env.example .env    # optional; defaults are safe (see below)
npm run build           # tsc build + web console build
npm start               # node: server + ingest + delivery (dry-run)
# npm run dev           # development start instead of npm start
```

Keep real credentials only in `.env` (git-ignored) or your process
manager's environment — never commit them.

Then open http://127.0.0.1:8787/ for the console, or query the API:

```sh
curl http://127.0.0.1:8787/healthz
curl "http://127.0.0.1:8787/api/v1/events?severity=high"
curl http://127.0.0.1:8787/api/v1/sources
curl -N http://127.0.0.1:8787/api/v1/stream   # SSE
```

For servers, deploy the repository (or its build output plus
`node_modules`) with Node >= 22: `npm run build` compiles the
TypeScript with `tsc` and builds the console into
`packages/console/dist`, which the Node process serves at runtime.

For Windows desktops there is also a single-executable build
(`ATLAS.exe`, tray-resident, no Node.js install needed) and an
installer; see [docs/windows-exe.md](docs/windows-exe.md).
Build it with `npm run build:exe`.

## Configuration

All configuration is via environment variables; see
[.env.example](.env.example). Safe defaults: loopback bind, delivery
dry-run, no credentials. Notable settings:

| Variable | Default | Meaning |
|---|---|---|
| `ATLAS_HOST` / `ATLAS_PORT` | `127.0.0.1` / `8787` | bind address |
| `ATLAS_ADMIN_TOKEN` | — | required for non-loopback bind; admin role |
| `ATLAS_OPERATOR_TOKEN` / `ATLAS_VIEWER_TOKEN` | — | RBAC roles (operator: approve/reject + audit; viewer: admin DTOs) |
| `ATLAS_APPROVAL_KINDS` / `ATLAS_APPROVAL_MIN_SEVERITY` | — | approval gate (default off; both set = AND) |
| `ATLAS_FLASH_IMAGE_ATTACH` | `off` | attach flash-image card (PNG preferred, SVG fallback) to Discord deliveries |
| `ATLAS_FLASH_IMAGE_PNG` | `auto` | PNG rasterization via optional `@resvg/resvg-js` (`off` = SVG only) |
| `ATLAS_FLASH_FONT_PATH` | — | CJK font file/dir for PNG rendering (default: discover system fonts) |
| `ATLAS_DISCORD_BOT_TOKEN` / `ATLAS_DISCORD_PUBLIC_KEY` | — | Discord bot fan-out / slash-command interactions (default disabled) |
| `ATLAS_SOURCES` | 19 of 27 routes | comma-separated source ids to enable; empty = implemented except the 8 opt-in routes. Naming ids enables exactly those (including opt-in) |
| `ATLAS_PUBLIC_SOURCES` / `ATLAS_INTERNAL_SOURCES` | — | per-source public-surface visibility overrides (opt-in sources are internal by default even when enabled) |
| `ATLAS_PUBLIC_EEW` | `summary` | EEW on the public surface: `summary` (display fields only) \| `off` \| `full` (needs redistribution permission) |
| `ATLAS_COMPAT_API` / `ATLAS_COMPAT_CLIENTS` | `off` / — | a2s-compatible API (`/v1/events`, `/v1/status`, `/v1/stream`, `/v1/master/<name>`, `/health`) with per-client bearer tokens; see [docs/compat-api.md](docs/compat-api.md) |
| `ATLAS_MASTER_DIR` | — | operator-supplied static master datasets for the compat API (never bundled) |
| `ATLAS_CORS_ORIGINS` | — | explicit CORS origin allowlist (empty = CORS disabled) |
| `ATLAS_PUBLIC_RATE_LIMIT_COUNT` / `_WINDOW_SEC` | `600` / `60` | per-IP public-surface rate limit (authenticated exempt; 0 = unlimited) |
| `ATLAS_DELIVERY_MODE` | `dry-run` | set `live` to actually send |
| `ATLAS_WEBHOOK_URL` / `ATLAS_DISCORD_WEBHOOK_URL` | — | delivery destinations |
| `ATLAS_DELIVERY_MIN_SEVERITY` | `medium` | delivery threshold |
| `ATLAS_DELIVERY_AGGREGATION` | `on` | digest aggregation + rate limiting (`off` = per-event) |
| `ATLAS_DELIVERY_IMMEDIATE_SEVERITY` | `high` | severity that bypasses aggregation |
| `ATLAS_DELIVERY_DIGEST_WINDOW_SEC` | `60` | aggregation window per source × kind |
| `ATLAS_DELIVERY_RATE_LIMIT_COUNT` / `_WINDOW_SEC` | `5` / `600` | non-immediate deliveries per source |
| `ATLAS_DELIVERY_INITIAL_SYNC` | `digest` | first-sync backlog: `digest` \| `silent` \| `normal` |
| `ATLAS_CWA_API_KEY` | — | credential for the CWA source; without it `cwa` waits (naming it in `ATLAS_SOURCES` without a key fails startup) |
| `ATLAS_DMDSS_API_KEY` | — | credential for the dmdata.jp (dmdss) WebSocket source; without it `dmdss` does not connect |
| `ATLAS_DMDSS_CLASSIFICATIONS` | `telegram.earthquake,eew.forecast,eew.warning` | dmdata.jp classifications to subscribe to (comma-separated). All six exist: `eew.forecast`, `eew.warning`, `telegram.earthquake`, `telegram.volcano`, `telegram.weather`, `telegram.scheduled`. Each needs its own contract scope — including one uncontracted classification makes socket creation fail entirely (403), so list only classifications your contract covers |
| `ATLAS_MAP_TILES` | `on` | console map tiles (`off` = self-drawn schematic only) |
| `ATLAS_MAP_TILE_LAYER` | `gsi-pale` | default layer: `gsi-pale` \| `gsi-std` \| `osm` \| `custom` \| `self-hosted` |
| `ATLAS_MAP_TILE_URL` / `ATLAS_MAP_TILE_ATTRIBUTION` | — | custom tile URL template (`{z}/{x}/{y}`) + attribution |
| `ATLAS_MAP_TILE_SOURCE` | — | self-hosted tiles: XYZ directory or `.mbtiles` file served at `/tiles/` (becomes default layer; see docs/self-hosted-tiles.md) |
| `ATLAS_MAP_TILE_SOURCE_ATTRIBUTION` | — | attribution for the self-hosted layer |

Invalid configuration fails startup with all problems listed.

## Safe defaults and exposure

- Delivery is **dry-run** until `ATLAS_DELIVERY_MODE=live` is set
  together with a destination. Run dry-run first and check the
  delivery-decision view before going live. The approval gate is
  **off by default**: in live mode, alerts are sent automatically
  unless `ATLAS_APPROVAL_KINDS` / `ATLAS_APPROVAL_MIN_SEVERITY` are set.
- The server binds **loopback** (`127.0.0.1`) by default. A
  non-loopback bind requires `ATLAS_ADMIN_TOKEN`. The same applies
  behind a reverse proxy: without tokens, every loopback connection
  is treated as admin, so proxied visitors would all be admins —
  set `ATLAS_ADMIN_TOKEN` (and terminate TLS at the proxy) before
  exposing ATLAS. See [SECURITY.md](SECURITY.md).
- The console, public event/archive/source APIs, the SSE stream,
  flash images, and self-hosted tiles (`/tiles/`) are served
  **without authentication** by design. Anyone who can reach the
  server can read them and redistribute what they contain — only
  expose an instance (and only enable sources, and only host tiles)
  whose contents you are allowed to show publicly.
- The Discord bot is disabled until its token / public key are set.
- Sources whose upstream terms grant no redistribution licence, or
  whose terms could not be confirmed (evac-yahoo, soramame,
  telecom-outage, power-outage, bmkg, evac-portal, mlit-road,
  nowphas) are
  **opt-in only** and are not fetched until named in `ATLAS_SOURCES`.
  Even then they stay off the public surface (internal) until also
  named in `ATLAS_PUBLIC_SOURCES`; EEW is summary-only publicly by
  default (`ATLAS_PUBLIC_EEW`). Enabling a source does not grant you
  any rights in its data; see
  [docs/data-sources.md](docs/data-sources.md) for the per-source
  review. Opt-in sources run only when listed explicitly in
  `ATLAS_SOURCES`.

## Data sources, attribution, and licensing

External data stays under each provider's terms; the MIT licence
covers this code only. Attribution from the source catalogue is
carried into the console, notifications, digests, bot embeds, and
flash images — do not strip it. In particular:

- Japanese government sources (JMA, MLIT, FDMA, …) are generally
  under the Public Data License 1.0 (PDL 1.0) with attribution;
  confirm the terms of the specific dataset you redistribute.
- Map tiles are fetched by the browser directly from the provider
  (never proxied or bulk-downloaded): 地理院タイル (「国土地理院」,
  linked to the GSI tile terms) and OpenStreetMap
  (「© OpenStreetMap contributors」, ODbL). No tile data is bundled;
  for self-hosted tiles see
  [docs/self-hosted-tiles.md](docs/self-hosted-tiles.md), including
  the unauthenticated-serving warning above.
- Bundled flash-image geography is Natural Earth (public domain)
  plus municipality boundaries from 国土数値情報 行政区域データ
  (N03, 2025 edition, CC BY 4.0, simplified derivative) and the
  JMA 細分区域 assignment derived from 気象庁「予報区等GISデータ」
  （公共データ利用規約 第1.0版） for the quake intensity
  distribution map; attribution is rendered on the image.
  See THIRD_PARTY_LICENSES.md.
- Utility / carrier / portal sources and community relays
  (P2P地震情報, Wolfx) have their own terms — including EEW-specific
  redistribution limits on the Wolfx/dmdata relays. The full
  per-source table, with the terms checked on 2026-12-12 and the
  poll-rate etiquette, is [docs/data-sources.md](docs/data-sources.md);
  the publish-time checklist is
  [docs/publishing.md](docs/publishing.md).

Third-party software licences are listed in
[THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

## What is implemented

- All 27 sources implemented, including the Wolfx and dmdata.jp
  WebSocket transports. Eight sources are opt-in only (no
  redistribution licence, restricted, unconfirmed terms, or
  collection-etiquette guidance); xroad is
  observation-only by design — see docs/known-limitations.md and
  docs/data-sources.md.
- Core pipeline is complete: ingest → dedup/lifecycle → SQLite →
  delivery queue (cooldown, retries, recovery notices, digest
  aggregation + per-source rate limiting for high-volume sources) →
  API/SSE → console (overview + delivery-decision view). Aggregation
  decisions are auditable at `GET /api/v1/delivery-decisions` (operator;
  `decision`/`source` filters, `limit`/`offset` paging, pending-bucket
  summary) and in the console's 配信判定 tab (`#/delivery`), which asks
  for the admin token when one is configured (kept in sessionStorage).
- Flash-image cards designed for 3-second reading
  (place headline, one primary-metric panel per kind, action/outlook
  supplement only, reader-facing 速報/続報/解除 status) with a real
  map (Natural Earth coastline/prefecture boundaries, affected
  prefectures hatched, epicentre label, zoomed inset + overview
  thumbnail, full-size legend below the map;
  preview at `GET /api/v1/events/:id/image.svg` and `.../image.png`,
  optional Discord attachment — PNG via the optional
  `@resvg/resvg-js` + a system CJK font, SVG fallback),
  console map view (real tile layers — GSI pale/standard and
  OpenStreetMap, plus optional self-hosted directory/MBTiles tiles
  served by ATLAS itself for offline use, switchable, with zoom/pan,
  clusters, popups and filters; self-drawn SVG schematic as
  offline/failure fallback), RBAC
  (admin/operator/viewer) with an opt-in approval queue, archive
  search, raw-payload reprocessing (dry-run default), Discord bot
  slash commands + per-channel subscription fan-out (default
  disabled), and delivery-decision SSE.
- Overseas sources are localized to Japanese at ingest (deterministic
  templates/dictionaries, originals kept in metadata); operations
  hardening includes Japanese startup errors, a single-instance lock,
  `GET /api/v1/ops/status`, online backup + verified restore + drill
  scripts, and secret-redacted errors/logs.
- Domestic quakes with per-station intensity (P2P points) render as
  an intensity distribution map （各地域の震度情報） filled by JMA
  細分区域 (each region colored by its observed maximum intensity,
  stated on the image; unobserved regions are left unfilled);
  other events keep the flash-image card. Discord webhook/bot
  deliveries use structured embeds (limits enforced, mentions
  disabled, image attached inside the embed).
- Known limits and unverified areas are listed in
  [docs/known-limitations.md](docs/known-limitations.md).

## Development

```sh
npm run verify   # check-public + boundaries + lint + typecheck + build + tests
npm test         # node:test suite (533 tests / 43 files at last count)
npm run lint     # gts lint (Google TypeScript Style Guide)
npm run fix      # gts fix
npm run flash-qa # flash-image sample matrix + layout checks (see DESIGN.md)
npm run embed-qa # Discord embed sample matrix (34 kinds x 7 variants + digest)
```

Layout: `packages/{core,ingest,delivery,server,console}` (npm
workspaces) with enforced dependency direction (see DESIGN.md).
All root scripts (`npm run <name>`; pass arguments after `--`):

| Script | Purpose |
|---|---|
| `dev` / `dev:console` | start server (development) / console dev server |
| `build` / `build:console` / `build:server` | tsc build + console build / console only / server packages only |
| `start` | run the built server with Node |
| `typecheck` | `tsc --noEmit` (server packages + console) |
| `test` | `node:test` suite |
| `lint` / `fix` | gts lint / gts fix |
| `verify` | check-public + check-boundaries + lint + typecheck + build + test |
| `check-public` | scan working tree for secrets / personal infrastructure (`-- --history` for full history) |
| `check-boundaries` | enforce package dependency direction |
| `backup` / `restore` / `restore-drill` | online DB backup / verified restore / restore drill |
| `install-master-data` | install operator-supplied master datasets into `ATLAS_MASTER_DIR` (dry-run by default) |
| `flash-qa` / `flash-qa:check` | flash-image QA matrix / SVG-only fast check |
| `embed-qa` / `embed-qa:check` | Discord embed QA matrix / check-only |
| `quake-map-qa` | intensity-distribution map QA sheets |

## License

MIT (see [LICENSE](LICENSE)). External data remains under each
provider's terms (see above); third-party software is listed in
[THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
