# Self-hosted map tiles (offline / LAN)

ATLAS can serve map tiles itself, so the console map works without
contacting external tile providers — useful offline, on a LAN, or
when provider terms do not fit your deployment. No tile data is
bundled with ATLAS (capacity and licensing); you build or obtain
tiles from a source whose licence allows it, then point ATLAS at
them.

## Configure

```sh
# Directory of XYZ tiles, or a single .mbtiles file:
ATLAS_MAP_TILE_SOURCE=/srv/atlas/tiles        # or /srv/atlas/japan.mbtiles
# Attribution shown on the map (required by most data licences).
# Overrides the MBTiles metadata attribution when set.
ATLAS_MAP_TILE_SOURCE_ATTRIBUTION="© OpenStreetMap contributors"
```

When `ATLAS_MAP_TILE_SOURCE` is set, a 「自前ホスト（オフライン）」
layer appears in the console map and becomes the default layer
(unless `ATLAS_MAP_TILE_LAYER` explicitly picks another). Tiles are
served at `GET /tiles/{z}/{x}/{y}.png` with ETag/`Cache-Control`
revalidation; missing tiles return 404 and the map falls back to the
schematic view if no tile loads at all. Tiles are served
unauthenticated, like the console itself — do not host tiles you
would not show to anyone who can reach the console. A configured but
missing/invalid source fails startup with an explicit error.

Supported formats:

| Format | Layout | Notes |
|---|---|---|
| Directory | `{z}/{x}/{y}.png\|jpg\|jpeg\|webp` | What most generators emit; easy to rsync/inspect; many small files |
| MBTiles | single SQLite file | One artifact to copy/backup; `metadata` supplies format/attribution/zoom range; TMS row flip handled by ATLAS |

PMTiles is not supported: it needs range-request directory
parsing (or a client library), and its main benefit — one file —
is already covered by MBTiles for a server that runs SQLite anyway.

## Build tiles from licensed data

Pick a data source first; the licence decides what you may do:

- **OpenStreetMap data** is © OpenStreetMap contributors under the
  [ODbL](https://www.openstreetmap.org/copyright): attribution is
  required, and derived databases carry share-alike obligations.
  Download an extract (e.g. Japan from
  [Geofabrik](https://download.geofabrik.de/asia/japan.html)) rather
  than scraping `tile.openstreetmap.org` — bulk downloading provider
  tiles is prohibited by the
  [OSM tile usage policy](https://operations.osmfoundation.org/policies/tiles/)
  and by GSI's terms alike. Generate your own tiles from the data.
- **国土地理院 (GSI) data**: GSI tiles/data may be used under the
  [地理院タイル利用規約](https://maps.gsi.go.jp/development/ichiran.html)
  and the [国土地理院コンテンツ利用規約](https://www.gsi.go.jp/kikakuchousei/kikakuchousei40182.html)
  (attribution 「国土地理院」; some datasets need source citation or
  approval for derived products). Downloading GSI tiles in bulk to
  re-host them is not the intended use — use their published data
  (e.g. 基盤地図情報) or keep using the online GSI layers ATLAS
  already supports.
- **Natural Earth** is public domain and needs no attribution, but
  it is small-scale reference geography, not street-level mapping.

Typical OSM-based pipelines (run on your own machine; sizes are for
a Japan extract, zoom 5–14 is a practical range for this console):

1. **tilemaker** (vector tiles → MBTiles, then render or serve
   vector): `tilemaker --input japan.osm.pbf --output japan.mbtiles`
   produces *vector* MBTiles (PBF), which this console does not
   render. Use it if you also run a vector renderer.
2. **Planetiler** similarly produces vector MBTiles/PMTiles from an
   OSM extract in minutes. Same vector caveat.
3. **Raster tiles directly**: render with a style + renderer you
   control, e.g. MapLibre GL Native / `tileserver-gl` (serves raster
   from MBTiles), or generate a directory tree with a tool such as
   `gdal2tiles.py` from a georeferenced raster you have rights to
   (e.g. your own hillshade/orthophoto, or GSI 基盤地図情報 rendered
   by QGIS). Output must be XYZ `{z}/{x}/{y}.png` (or jpg/webp).
4. **tippecanoe** builds vector tilesets from GeoJSON — useful for
   overlay data, not a basemap by itself.

Whatever you build, keep the attribution from your data licence in
`ATLAS_MAP_TILE_SOURCE_ATTRIBUTION` (or the MBTiles `metadata`
`attribution` row) so it is displayed on the map, and respect
share-alike terms if you redistribute derived tile databases.

## Sizing

Tile counts grow ×4 per zoom level. Japan at z5–12 is on the order
of 10⁵ tiles (a few hundred MB as PNG); z14 pushes past 10⁶. Prefer
MBTiles for large sets, limit zoom to what the console needs
(overview to city level), and consider jpg/webp for photographic
layers. The server reads tiles on demand; no index or preload step
is needed.
