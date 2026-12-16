# Changelog

## Unreleased

- Windows single-executable platform: `ATLAS.exe` (tray-resident,
  opens the console, high-severity tray notifications, login
  auto-start) and `ATLAS-CLI.exe`, plus an Inno Setup installer.
  Data and config live under `%LOCALAPPDATA%\ATLAS`; safe defaults
  (loopback, delivery dry-run) are unchanged. See
  docs/windows-exe.md.
- `ATLAS_CONSOLE_DIR` overrides the console static-file directory
  (used by the single-executable build).
- Always-on display mode (`#/display`, `ATLAS.exe --display`, tray
  menu): a fullscreen projector view that watches every source and
  kind, auto-focuses the most important recent event, shows the
  latest quake intensity distribution, a situation summary, source
  health, a quake list and an all-kinds ticker, with optional
  speech announcements for new high-severity events. The
  `#/broadcast` variant (`ATLAS.exe --broadcast`) is a 16:9
  OBS browser-source layout for earthquake livestreaming, with
  alert sounds and a full-screen EEW overlay. Broadcast extras:
  rotating info panels (summary with an hourly quake chart,
  alert list, per-point intensities), map zoom rotation, quake
  telops, hourly time signals, keyboard controls, URL parameters
  (`voice`/`sound`/`rotate`) and `demo=eew|quake` test displays.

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
