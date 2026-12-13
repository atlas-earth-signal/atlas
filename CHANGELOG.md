# Changelog

## 0.1.0

Initial release.

- Aggregation of disaster and infrastructure information from 27
  source routes into a single normalized event model (34 kinds),
  with deduplication, lifecycle tracking, and SQLite storage.
- Delivery via webhook and Discord (dry-run by default), with
  digest aggregation, rate limiting, cooldowns, retries, recovery
  notices, and an opt-in approval gate.
- HTTP API, SSE stream, and web console (overview, map, archive,
  approvals, delivery decisions).
- Flash-image cards and quake intensity distribution maps.
- Optional a2s-compatible API (`/v1/*`) for existing clients,
  disabled by default.
- Safe defaults: loopback bind, delivery dry-run, opt-in sources
  for data without a redistribution licence.
