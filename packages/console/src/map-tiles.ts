/* ------------------
   タイル地図の投影・ビューポート・画面クラスタリング。
   模式図側（map.ts）とは分離し、共有の型と判定だけを import する。
   ------------------ */
import type {EventDto} from './common.ts';
import {
  compareEvents,
  hasPosition,
  severityRank,
  type MapRange,
} from './map.ts';

/* ------------------
   実タイルレイヤー用のスリッピーマップ（Web Mercator）ヘルパー。
   Leafletではなく自前実装: タイル計算は小さく、これにより
   コンソールを依存なしに保てる（バンドルサイズ、ライセンス、
   単一バイナリ配布）。タイルはブラウザが提供元から直接読み込み、
   ATLASサーバーが中継することは決してない。
   ------------------ */

/**
 * ------------------
 * タイル1枚のピクセル数（256）。Web Mercatorの標準値。
 * ------------------
 */
export const TILE_SIZE = 256;
/**
 * ------------------
 * タイル地図の最小ズーム。
 * ------------------
 */
export const MIN_ZOOM = 4;
/**
 * ------------------
 * タイル地図の最大ズーム。レイヤーごとの上限でさらに絞る。
 * ------------------
 */
export const MAX_ZOOM = 18;
/**
 * ------------------
 * Web Mercatorの緯度上限。
 * ------------------
 */
export const MAX_MERCATOR_LAT = 85.05112878;

/**
 * ------------------
 * タイル地図の表示状態。中心の経緯度とズームを持つ。
 * ------------------
 */
export interface MapViewState {
  centerLon: number;
  centerLat: number;
  zoom: number;
}

/**
 * ------------------
 * タイルレイヤーのID（地理院淡色・標準、OSM、カスタム、自前ホスト）。
 * ------------------
 */
export type TileLayerId =
  'gsi-pale' | 'gsi-std' | 'osm' | 'custom' | 'self-hosted';

/**
 * ------------------
 * タイルレイヤー1件の定義。URLテンプレートと出典表示を必ず持つ。
 * ------------------
 */
export interface TileLayer {
  id: TileLayerId;
  label: string;
  urlTemplate: string;
  attribution: string;
  attributionUrl: string | null;
  minZoom: number;
  maxZoom: number;
}

/**
 * -----------------------------------------------------------------
 * 組み込みタイルレイヤー。帰属表示は地図上に常時表示すること:
 * GSIタイルはリアルタイム読込時に「国土地理院」のクレジットと
 * タイル一覧ページへのリンクが必要。OSMタイルは
 * 「© OpenStreetMap contributors」が必要。両提供元とも一括ダウンロード/
 * 先読みは禁止 — 現在のビューポート内のタイルだけを、通常の
 * 閲覧頻度で要求する。
 * -----------------------------------------------------------------
 */
export const TILE_LAYERS: TileLayer[] = [
  {
    id: 'gsi-pale',
    label: '地理院地図（淡色）',
    urlTemplate: 'https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png',
    attribution: '国土地理院',
    attributionUrl: 'https://maps.gsi.go.jp/development/ichiran.html',
    minZoom: 5,
    maxZoom: 18,
  },
  {
    id: 'gsi-std',
    label: '地理院地図（標準）',
    urlTemplate: 'https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png',
    attribution: '国土地理院',
    attributionUrl: 'https://maps.gsi.go.jp/development/ichiran.html',
    minZoom: 5,
    maxZoom: 18,
  },
  {
    id: 'osm',
    label: 'OpenStreetMap',
    urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '© OpenStreetMap contributors',
    attributionUrl: 'https://www.openstreetmap.org/copyright',
    minZoom: 0,
    maxZoom: 19,
  },
];

/**
 * ------------------
 * IDから組み込みタイルレイヤーを引く。無ければnull。
 * ------------------
 */
export function tileLayerById(id: string): TileLayer | null {
  return TILE_LAYERS.find(l => l.id === id) ?? null;
}

/**
 * ------------------
 * ズームをレイヤーの許容範囲へ丸める。
 * ------------------
 */
export function clampZoom(zoom: number, layer?: TileLayer | null): number {
  const layerMin =
    layer && Number.isFinite(layer.minZoom) ? layer.minZoom : MIN_ZOOM;
  const layerMax =
    layer && Number.isFinite(layer.maxZoom) ? layer.maxZoom : MAX_ZOOM;
  const min = Math.max(MIN_ZOOM, Math.min(layerMin, MAX_ZOOM));
  const max = Math.max(min, Math.min(MAX_ZOOM, layerMax));
  if (!Number.isFinite(zoom)) return min;
  return Math.min(max, Math.max(min, Math.round(zoom)));
}

/* ------------------
   投影計算用のズーム正規化。UIの表示範囲（MIN/MAX_ZOOM）とは別に、
   数学的には 0..22 を受け付け、NaN/巨大値だけを弾く。
   ------------------ */
function sanitizeZoom(zoom: number): number {
  return Number.isFinite(zoom)
    ? Math.min(22, Math.max(0, Math.round(zoom)))
    : MIN_ZOOM;
}

/**
 * ------------------
 * 緯度をWeb Mercatorで描ける範囲へ丸める。
 * ------------------
 */
export function clampLat(lat: number): number {
  if (!Number.isFinite(lat)) return 0;
  return Math.min(MAX_MERCATOR_LAT, Math.max(-MAX_MERCATOR_LAT, lat));
}

/*
 * ------------------
 * 経度を [-180, 180] へ正規化する（日付変更線跨ぎ対応）。
 * ------------------
 */
/**
 * ------------------
 * 経度を-180〜180度へ正規化する（日付変更線を跨ぐ表示に対応）。
 * ------------------
 */
export function normalizeLon(lon: number): number {
  if (!Number.isFinite(lon)) return 0;
  return ((lon + 540) % 360) - 180;
}

/**
 * ------------------
 * 経緯度 -> `zoom` でのワールドピクセル座標（256pxタイル）。
 * ------------------
 */
export function lonLatToWorldPx(
  lon: number,
  lat: number,
  zoom: number,
): {x: number; y: number} {
  const scale = TILE_SIZE * 2 ** sanitizeZoom(zoom);
  const phi = (clampLat(lat) * Math.PI) / 180;
  return {
    x: ((normalizeLon(lon) + 180) / 360) * scale,
    y: Math.min(
      scale,
      Math.max(
        0,
        (0.5 -
          Math.log((1 + Math.sin(phi)) / (1 - Math.sin(phi))) / (4 * Math.PI)) *
          scale,
      ),
    ),
  };
}

/**
 * ------------------
 * `zoom` でのワールドピクセル座標 -> 経緯度。
 * ------------------
 */
export function worldPxToLonLat(
  x: number,
  y: number,
  zoom: number,
): {lon: number; lat: number} {
  const scale = TILE_SIZE * 2 ** sanitizeZoom(zoom);
  const lon = (x / scale) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * y) / scale;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return {lon, lat: clampLat(lat)};
}

/**
 * ------------------
 * `zoom` で経緯度を含むXYZタイル座標。
 * ------------------
 */
export function tileCoordFor(
  lon: number,
  lat: number,
  zoom: number,
): {z: number; x: number; y: number} {
  const z = sanitizeZoom(zoom);
  const {x, y} = lonLatToWorldPx(lon, lat, z);
  const max = 2 ** z - 1;
  return {
    z,
    x: Math.min(max, Math.max(0, Math.floor(x / TILE_SIZE))),
    y: Math.min(max, Math.max(0, Math.floor(y / TILE_SIZE))),
  };
}

/**
 * ------------------
 * タイル座標からレイヤーのURLを作る。テンプレートの{z}/{x}/{y}を置き換える。
 * ------------------
 */
export function tileUrl(
  template: string,
  z: number,
  x: number,
  y: number,
): string {
  return template
    .replaceAll('{z}', String(z))
    .replaceAll('{x}', String(x))
    .replaceAll('{y}', String(y));
}

/**
 * ------------------
 * ビューポートを覆うタイル1枚分。座標と画面上の配置を持つ。
 * ------------------
 */
export interface ViewportTile {
  z: number;
  x: number;
  y: number;
  /**
   * ------------------
   * ビューポート内でのタイル左上隅の位置（px）。
   * ------------------
   */
  left: number;
  top: number;
  key: string;
}

/**
 * ---------------------------------------------------------------
 * `view` を中心とする `width`×`height` ビューポートを覆うタイル。
 * 返すのはビューポート内タイルのみ（部分表示の端タイル1枚を超える
 * 先読み余白なし）。提供元の一括ダウンロード規則に従う。
 * ---------------------------------------------------------------
 */
export function tilesForViewport(
  view: MapViewState,
  width: number,
  height: number,
): ViewportTile[] {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  )
    return [];
  /*
   * ------------------
   * 巨大なビューポート指定でタイルを無制限に生成しない。
   * ------------------
   */
  width = Math.min(width, 8192);
  height = Math.min(height, 8192);
  const zoom = sanitizeZoom(view.zoom);
  const center = lonLatToWorldPx(view.centerLon, view.centerLat, zoom);
  const originX = center.x - width / 2;
  const originY = center.y - height / 2;
  const maxTile = 2 ** zoom - 1;
  const x0 = Math.max(0, Math.floor(originX / TILE_SIZE));
  const y0 = Math.max(0, Math.floor(originY / TILE_SIZE));
  const x1 = Math.min(maxTile, Math.floor((originX + width - 1) / TILE_SIZE));
  const y1 = Math.min(maxTile, Math.floor((originY + height - 1) / TILE_SIZE));
  const tiles: ViewportTile[] = [];
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      tiles.push({
        z: zoom,
        x: tx,
        y: ty,
        left: tx * TILE_SIZE - originX,
        top: ty * TILE_SIZE - originY,
        key: `${zoom}/${tx}/${ty}`,
      });
    }
  }
  return tiles;
}

/**
 * ------------------
 * 経緯度の画面位置（ビューポート内px）。
 * ------------------
 */
export function lonLatToScreen(
  lon: number,
  lat: number,
  view: MapViewState,
  width: number,
  height: number,
): {x: number; y: number} {
  const center = lonLatToWorldPx(view.centerLon, view.centerLat, view.zoom);
  const p = lonLatToWorldPx(lon, lat, view.zoom);
  return {x: p.x - center.x + width / 2, y: p.y - center.y + height / 2};
}

/**
 * ------------------
 * `range` を `width`×`height` ビューポートへ収めるビュー。
 * ------------------
 */
export function viewForRange(
  range: MapRange,
  width: number,
  height: number,
  layer?: TileLayer | null,
): MapViewState {
  const centerLon = (range.minLon + range.maxLon) / 2;
  const centerLat = (range.minLat + range.maxLat) / 2;
  let zoom = MIN_ZOOM;
  for (let z = MAX_ZOOM; z >= MIN_ZOOM; z--) {
    const nw = lonLatToWorldPx(range.minLon, range.maxLat, z);
    const se = lonLatToWorldPx(range.maxLon, range.minLat, z);
    if (
      se.x - nw.x <= Math.max(width, 1) &&
      se.y - nw.y <= Math.max(height, 1)
    ) {
      zoom = z;
      break;
    }
    zoom = z;
  }
  return {centerLon, centerLat, zoom: clampZoom(zoom, layer)};
}

/**
 * ------------------
 * 位置のある全イベントを収めるビュー。位置が無ければnull。
 * ------------------
 */
export function viewForEvents(
  events: EventDto[],
  width: number,
  height: number,
  layer?: TileLayer | null,
): MapViewState | null {
  const located = events.filter(hasPosition);
  if (!located.length) return null;
  /* ------------------
     日付変更線を跨ぐ集合（179°と-179°）で地球の反対側を中心に
     しないよう、最初の点の経度を基準に ±180° へ展開してから
     範囲を求め、中心は正規化して返す。
     ------------------ */
  const baseLon = located[0]!.longitude!;
  const unwrap = (lon: number) => baseLon + normalizeLon(lon - baseLon);
  let minLon = Infinity,
    maxLon = -Infinity,
    minLat = Infinity,
    maxLat = -Infinity;
  for (const e of located) {
    const lon = unwrap(e.longitude!);
    minLon = Math.min(minLon, lon);
    maxLon = Math.max(maxLon, lon);
    minLat = Math.min(minLat, e.latitude!);
    maxLat = Math.max(maxLat, e.latitude!);
  }
  const padLon = Math.max((maxLon - minLon) * 0.15, 0.05);
  const padLat = Math.max((maxLat - minLat) * 0.15, 0.05);
  const fitted = viewForRange(
    {
      id: 'fit',
      label: '全体',
      minLon: minLon - padLon,
      maxLon: maxLon + padLon,
      minLat: Math.max(minLat - padLat, -MAX_MERCATOR_LAT),
      maxLat: Math.min(maxLat + padLat, MAX_MERCATOR_LAT),
    },
    width,
    height,
    layer,
  );
  return {...fitted, centerLon: normalizeLon(fitted.centerLon)};
}

/**
 * ------------------
 * `view` を画面ピクセル分パンする（地図をdx,dyドラッグすると中心は-dx,-dy移動）。
 * ------------------
 */
export function panView(
  view: MapViewState,
  dx: number,
  dy: number,
): MapViewState {
  const center = lonLatToWorldPx(view.centerLon, view.centerLat, view.zoom);
  const {lon, lat} = worldPxToLonLat(center.x - dx, center.y - dy, view.zoom);
  return {
    ...view,
    centerLon: Math.min(180, Math.max(-180, lon)),
    centerLat: lat,
  };
}

/**
 * ----------------------------------------------------------
 * 画面点(px,py)の下の経緯度を固定してズームする。
 * `width`/`height` はビューポートサイズ（px）。
 * ----------------------------------------------------------
 */
export function zoomViewAt(
  view: MapViewState,
  nextZoom: number,
  px: number,
  py: number,
  width: number,
  height: number,
  layer?: TileLayer | null,
): MapViewState {
  const zoom = clampZoom(nextZoom, layer);
  if (zoom === view.zoom) return view;
  const center = lonLatToWorldPx(view.centerLon, view.centerLat, view.zoom);
  const anchor = worldPxToLonLat(
    center.x + (px - width / 2),
    center.y + (py - height / 2),
    view.zoom,
  );
  const anchorPx = lonLatToWorldPx(anchor.lon, anchor.lat, zoom);
  const newCenter = worldPxToLonLat(
    anchorPx.x - (px - width / 2),
    anchorPx.y - (py - height / 2),
    zoom,
  );
  return {
    centerLon: Math.min(180, Math.max(-180, newCenter.lon)),
    centerLat: newCenter.lat,
    zoom,
  };
}

/**
 * ------------------
 * 画面ピクセルで束ねたイベントのまとまり。代表位置と最大重要度を持つ。
 * ------------------
 */
export interface ScreenCluster {
  key: string;
  /**
   * ------------------
   * ビューポート内の画面px。
   * ------------------
   */
  x: number;
  y: number;
  lon: number;
  lat: number;
  events: EventDto[];
  maxSeverity: string;
}

/**
 * ------------------------------------------------------------------
 * タイル地図用の画面ピクセルでのグリッドクラスタリング。ズームが
 * 上がるとセルサイズが縮みクラスタが自然に分かれる。高ズームでは
 * 大半が個別マーカーになる。O(n) — 1,000件超でも問題ない。
 * ------------------------------------------------------------------
 */
export function clusterEventsScreen(
  events: EventDto[],
  view: MapViewState,
  width: number,
  height: number,
  cellPx = 56,
): ScreenCluster[] {
  if (!Number.isFinite(cellPx) || cellPx <= 0) cellPx = 56;
  const cells = new Map<string, {sx: number; sy: number; events: EventDto[]}>();
  for (const e of events) {
    if (!hasPosition(e)) continue;
    const {x, y} = lonLatToScreen(
      e.longitude!,
      e.latitude!,
      view,
      width,
      height,
    );
    if (x < -cellPx || y < -cellPx || x > width + cellPx || y > height + cellPx)
      continue;
    const key = `${Math.floor(x / cellPx)}:${Math.floor(y / cellPx)}`;
    const cell = cells.get(key) ?? {sx: 0, sy: 0, events: []};
    cell.sx += x;
    cell.sy += y;
    cell.events.push(e);
    cells.set(key, cell);
  }
  return [...cells.entries()]
    .map(([key, cell]) => {
      const x = cell.sx / cell.events.length;
      const y = cell.sy / cell.events.length;
      const center = lonLatToWorldPx(view.centerLon, view.centerLat, view.zoom);
      const {lon, lat} = worldPxToLonLat(
        center.x + (x - width / 2),
        center.y + (y - height / 2),
        view.zoom,
      );
      return {
        key,
        x,
        y,
        lon,
        lat,
        events: [...cell.events].sort(compareEvents),
        maxSeverity: cell.events.reduce(
          (best, e) =>
            severityRank(e.severity) > severityRank(best) ? e.severity : best,
          'info',
        ),
      };
    })
    .sort((a, b) => severityRank(b.maxSeverity) - severityRank(a.maxSeverity));
}
