/**
 * ------------------
 * 自前描画SVG地図用の純粋ヘルパー（投影、クラスタリング、海岸線）。
 * ------------------
 */
import {SEVERITIES, type EventDto} from './common.ts';

/**
 * ------------------
 * 概略図の表示範囲。経緯度の上下限と表示名を持つ。
 * ------------------
 */
export interface MapRange {
  id: string;
  label: string;
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
}

/**
 * ------------------------------------------------------------------
 * 概略図の表示範囲一覧（全国と地方別）。全国は与那国島から
 * 北海道東方沖まで、地方別も海溝側の震源（北海道東方沖・
 * 三陸沖・千葉県東方沖・南海トラフ側）を含む範囲にする。
 * 狭い範囲では、その地方で最も重要な海溝型地震の震源が
 * 範囲外として落ちていた。
 * ------------------------------------------------------------------
 */
export const MAP_RANGES: MapRange[] = [
  {
    id: 'japan',
    label: '全国',
    minLon: 122.5,
    maxLon: 150.5,
    minLat: 23.5,
    maxLat: 47.0,
  },
  {
    id: 'hokkaido',
    label: '北海道',
    minLon: 139.3,
    maxLon: 149.5,
    minLat: 41.3,
    maxLat: 47.0,
  },
  {
    id: 'tohoku',
    label: '東北',
    minLon: 139.3,
    maxLon: 144.5,
    minLat: 36.7,
    maxLat: 41.6,
  },
  {
    id: 'kanto',
    label: '関東',
    minLon: 138.7,
    maxLon: 142.5,
    minLat: 34.5,
    maxLat: 37.0,
  },
  {
    id: 'chubu',
    label: '中部',
    minLon: 135.4,
    maxLon: 139.2,
    minLat: 33.0,
    maxLat: 37.9,
  },
  {
    id: 'kinki',
    label: '近畿',
    minLon: 134.2,
    maxLon: 136.9,
    minLat: 32.0,
    maxLat: 35.9,
  },
  {
    id: 'chugoku-shikoku',
    label: '中国・四国',
    minLon: 130.7,
    maxLon: 134.9,
    minLat: 32.5,
    maxLat: 35.7,
  },
  {
    id: 'kyushu-okinawa',
    label: '九州・沖縄',
    minLon: 122.5,
    maxLon: 132.4,
    minLat: 23.5,
    maxLat: 34.2,
  },
];

/**
 * ------------------
 * 概略図SVGのviewBox幅。
 * ------------------
 */
export const MAP_WIDTH = 820;
/**
 * ------------------
 * 概略図SVGのviewBox高さ。
 * ------------------
 */
export const MAP_HEIGHT = 680;

/**
 * ------------------------------------------------------------------
 * SVG viewBoxへの正距円筒投影（y反転）。cos(中緯度)による東西補正で
 * 島の形状が横に伸びないようにする。投影範囲はviewBox内で
 * 中央に配置される。
 * ------------------------------------------------------------------
 */
export function project(
  lon: number,
  lat: number,
  range: MapRange,
  width = MAP_WIDTH,
  height = MAP_HEIGHT,
): {x: number; y: number} {
  /*
   * ------------------
   * 退化した範囲/サイズでは中央を返し、NaN座標を描かせない。
   * ------------------
   */
  if (
    ![
      lon,
      lat,
      range.minLon,
      range.maxLon,
      range.minLat,
      range.maxLat,
      width,
      height,
    ].every(Number.isFinite) ||
    range.maxLon <= range.minLon ||
    range.maxLat <= range.minLat ||
    width <= 0 ||
    height <= 0
  ) {
    return {x: Math.max(width, 0) / 2, y: Math.max(height, 0) / 2};
  }
  const cosLat = Math.cos(
    (((range.minLat + range.maxLat) / 2) * Math.PI) / 180,
  );
  const lonSpan = (range.maxLon - range.minLon) * cosLat;
  const latSpan = range.maxLat - range.minLat;
  const scale = Math.min(width / lonSpan, height / latSpan);
  const offsetX = (width - lonSpan * scale) / 2;
  const offsetY = (height - latSpan * scale) / 2;
  return {
    x: offsetX + (lon - range.minLon) * cosLat * scale,
    y: offsetY + (range.maxLat - lat) * scale,
  };
}

/**
 * ------------------
 * 経緯度が表示範囲の中にあるか。
 * ------------------
 */
export function inRange(lon: number, lat: number, range: MapRange): boolean {
  return (
    lon >= range.minLon &&
    lon <= range.maxLon &&
    lat >= range.minLat &&
    lat <= range.maxLat
  );
}

/**
 * ------------------
 * イベントに妥当な緯度・経度があるか。地図に置けるかの判定に使う。
 * ------------------
 */
export function hasPosition(e: EventDto): boolean {
  return (
    typeof e.latitude === 'number' &&
    typeof e.longitude === 'number' &&
    Number.isFinite(e.latitude) &&
    Number.isFinite(e.longitude) &&
    Math.abs(e.latitude) <= 90 &&
    Math.abs(e.longitude) <= 180
  );
}

/**
 * ------------------
 * 重要度の強さを数値化する（情報が最小、重大が最大）。未知の値は最小に倒す。
 * ------------------
 */
export function severityRank(severity: string): number {
  const i = (SEVERITIES as readonly string[]).indexOf(severity);
  return i < 0 ? 0 : i;
}

/**
 * ------------------
 * 重要度ごとのマーカー色。
 * ------------------
 */
export const SEVERITY_COLOR: Record<string, string> = {
  info: '#4da3ff',
  low: '#3fb68b',
  medium: '#e8a13a',
  high: '#e5534b',
  critical: '#ff2d55',
};

/**
 * ------------------
 * 概略図で束ねたイベントのまとまり。代表位置・件数・最大重要度を持つ。
 * ------------------
 */
export interface MapCluster {
  key: string;
  x: number;
  y: number;
  events: EventDto[];
  maxSeverity: string;
}

/**
 * -----------------------------------------------------------------
 * 投影ピクセルでのグリッドクラスタリング。同じ `cellPx` 正方形に
 * 入るイベントは重心位置の1マーカーへ集約される。
 * -----------------------------------------------------------------
 */
export function clusterEvents(
  events: EventDto[],
  range: MapRange,
  cellPx = 54,
): MapCluster[] {
  if (!Number.isFinite(cellPx) || cellPx <= 0) cellPx = 54;
  const cells = new Map<string, {sx: number; sy: number; events: EventDto[]}>();
  for (const e of events) {
    if (!hasPosition(e) || !inRange(e.longitude!, e.latitude!, range)) continue;
    const {x, y} = project(e.longitude!, e.latitude!, range);
    const key = `${Math.floor(x / cellPx)}:${Math.floor(y / cellPx)}`;
    const cell = cells.get(key) ?? {sx: 0, sy: 0, events: []};
    cell.sx += x;
    cell.sy += y;
    cell.events.push(e);
    cells.set(key, cell);
  }
  return [...cells.entries()]
    .map(([key, cell]) => ({
      key,
      x: cell.sx / cell.events.length,
      y: cell.sy / cell.events.length,
      events: [...cell.events].sort(compareEvents),
      maxSeverity: cell.events.reduce(
        (best, e) =>
          severityRank(e.severity) > severityRank(best) ? e.severity : best,
        'info',
      ),
    }))
    .sort((a, b) => severityRank(b.maxSeverity) - severityRank(a.maxSeverity));
}

/**
 * ------------------
 * 深刻度の降順、次に新しい順 — 地図一覧とクラスタで共有。
 * ------------------
 */
export function compareEvents(a: EventDto, b: EventDto): number {
  const bySeverity = severityRank(b.severity) - severityRank(a.severity);
  if (bySeverity !== 0) return bySeverity;
  /* ------------------
     日時は文字列比較しない（+09:00 と Z が混ざると順序が壊れる）。
     解析不能・欠落は最古として扱い、同点はidで安定化する。
     ------------------ */
  const time = (e: EventDto) => {
    const t = e.occurredAt ? Date.parse(e.occurredAt) : NaN;
    return Number.isFinite(t) ? t : -Infinity;
  };
  return time(b) - time(a) || a.id.localeCompare(b.id);
}

/**
 * ------------------
 * 地図表示の件数内訳。位置あり・位置なし・範囲外を分けて数える。
 * ------------------
 */
export interface MapCounts {
  total: number;
  located: number;
  noPosition: number;
  outOfRange: number;
  shown: number;
}

/**
 * ------------------
 * 重要度で絞ったうえで、表示範囲内の件数と表示対象を返す。
 * ------------------
 */
export function mapCounts(
  events: EventDto[],
  range: MapRange,
  minSeverity: string,
): {counts: MapCounts; visible: EventDto[]} {
  const min = minSeverity ? severityRank(minSeverity) : 0;
  const filtered = events.filter(e => severityRank(e.severity) >= min);
  const located = filtered.filter(hasPosition);
  const visible = located
    .filter(e => inRange(e.longitude!, e.latitude!, range))
    .sort(compareEvents);
  return {
    visible,
    counts: {
      total: filtered.length,
      located: located.length,
      noPosition: filtered.length - located.length,
      outOfRange: located.length - visible.length,
      shown: visible.length,
    },
  };
}

/**
 * ------------------------------------------------------------------
 * 方位把握専用の大まかな手描き海岸線ポリゴン（[lon, lat]の組）。
 * 意図的に粗い: この地図は模式図であり、航行や計測には使わず、
 * 外部タイルも使わない。
 * ------------------------------------------------------------------
 */
export const COASTLINE: [number, number][][] = [
  // ------------------
  // 北海道
  // ------------------
  [
    [140.4, 41.75],
    [140.1, 41.4],
    [139.9, 42.05],
    [140.35, 42.6],
    [140.45, 43.35],
    [141.0, 43.25],
    [141.6, 43.3],
    [141.65, 43.9],
    [141.75, 44.95],
    [142.05, 45.4],
    [142.75, 44.65],
    [143.85, 44.35],
    [144.35, 44.1],
    [145.55, 44.05],
    [145.85, 43.35],
    [145.05, 43.3],
    [144.4, 43.0],
    [143.75, 42.3],
    [143.25, 42.0],
    [142.2, 42.15],
    [141.55, 42.55],
    [140.9, 42.35],
    [140.58, 42.1],
    [140.4, 41.75],
  ],
  // ------------------
  // 本州
  // ------------------
  [
    [140.3, 40.9],
    [140.55, 41.25],
    [141.0, 41.15],
    [141.45, 41.3],
    [141.5, 40.95],
    [141.55, 40.5],
    [141.95, 39.95],
    [141.75, 39.3],
    [141.5, 38.35],
    [141.05, 37.8],
    [140.95, 36.85],
    [140.9, 36.3],
    [140.45, 35.75],
    [140.35, 35.05],
    [139.95, 35.25],
    [139.9, 35.62],
    [139.7, 35.3],
    [139.62, 35.12],
    [139.15, 35.0],
    [138.95, 34.65],
    [138.85, 34.95],
    [138.4, 35.0],
    [137.9, 34.62],
    [137.05, 34.68],
    [136.9, 35.08],
    [136.85, 34.62],
    [136.9, 33.92],
    [136.1, 33.72],
    [135.8, 33.42],
    [135.15, 33.68],
    [135.05, 34.28],
    [135.45, 34.62],
    [135.05, 34.7],
    [134.55, 34.65],
    [134.15, 34.68],
    [133.4, 34.42],
    [132.55, 34.22],
    [131.95, 34.0],
    [130.95, 33.92],
    [131.65, 34.42],
    [132.35, 34.9],
    [133.05, 35.48],
    [133.35, 35.58],
    [134.25, 35.52],
    [135.05, 35.52],
    [135.8, 35.78],
    [136.15, 35.72],
    [136.25, 36.2],
    [136.9, 36.8],
    [137.0, 37.32],
    [137.35, 37.52],
    [137.42, 37.0],
    [138.15, 37.18],
    [139.05, 37.92],
    [139.85, 38.62],
    [140.05, 39.72],
    [140.3, 40.9],
  ],
  // ------------------
  // 四国
  // ------------------
  [
    [134.75, 34.18],
    [134.05, 34.32],
    [133.6, 34.12],
    [132.85, 34.02],
    [132.0, 33.92],
    [131.88, 33.5],
    [132.3, 33.18],
    [132.72, 33.42],
    [133.35, 33.42],
    [134.18, 33.32],
    [134.62, 33.85],
    [134.75, 34.18],
  ],
  // ------------------
  // 九州
  // ------------------
  [
    [130.95, 33.92],
    [130.4, 33.62],
    [129.72, 33.32],
    [129.95, 32.82],
    [130.22, 32.62],
    [130.02, 32.18],
    [130.32, 31.72],
    [130.62, 31.18],
    [130.95, 31.52],
    [131.12, 31.32],
    [131.42, 31.92],
    [131.88, 32.82],
    [132.02, 33.48],
    [131.35, 33.72],
    [130.95, 33.92],
  ],
  // ------------------
  // 沖縄本島（模式図）
  // ------------------
  [
    [127.72, 26.88],
    [128.22, 26.92],
    [128.32, 26.62],
    [127.92, 26.22],
    [127.68, 26.12],
    [127.78, 26.55],
    [127.72, 26.88],
  ],
  // ------------------
  // 佐渡/対馬の目安
  // ------------------
  [
    [138.25, 37.85],
    [138.55, 38.32],
    [138.48, 38.05],
    [138.35, 37.72],
    [138.25, 37.85],
  ],
  [
    [129.18, 34.28],
    [129.42, 34.42],
    [129.45, 34.15],
    [129.22, 34.05],
    [129.18, 34.28],
  ],
];

/**
 * ------------------
 * 海岸線を概略図SVGのパス文字列へ変換する。目安の線であり測量用途ではない。
 * ------------------
 */
export function coastlinePath(range: MapRange): string[] {
  return COASTLINE.map(
    poly =>
      poly
        .map(([lon, lat], i) => {
          const {x, y} = project(lon, lat, range);
          return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
        })
        .join(' ') + ' Z',
  );
}

/**
 * ------------------
 * 範囲内で `step` 度ごとの経緯線。
 * ------------------
 */
export function graticule(
  range: MapRange,
  step?: number,
): {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  label: string;
  lx: number;
  ly: number;
}[] {
  /*
   * ------------------
   * step が0以下/NaNだと無限ループになるため既定へ倒す。
   * ------------------
   */
  if (step === undefined || !Number.isFinite(step) || step <= 0) {
    step =
      range.maxLon - range.minLon > 10
        ? 2
        : range.maxLon - range.minLon > 4
          ? 1
          : 0.5;
  }
  const lines = [];
  const label = (v: number, suffix: string) =>
    `${Number(v.toFixed(4))}°${suffix}`;
  for (
    let lon = Math.ceil(range.minLon / step) * step;
    lon <= range.maxLon && lines.length < 200;
    lon += step
  ) {
    const {x} = project(lon, range.minLat, range);
    lines.push({
      x1: x,
      y1: 0,
      x2: x,
      y2: MAP_HEIGHT,
      label: label(lon, 'E'),
      lx: x + 3,
      ly: MAP_HEIGHT - 6,
    });
  }
  for (
    let lat = Math.ceil(range.minLat / step) * step;
    lat <= range.maxLat && lines.length < 400;
    lat += step
  ) {
    const {y} = project(range.minLon, lat, range);
    lines.push({
      x1: 0,
      y1: y,
      x2: MAP_WIDTH,
      y2: y,
      label: label(lat, 'N'),
      lx: 4,
      ly: y - 4,
    });
  }
  return lines;
}

/**
 * ------------------
 * 地図の絞り込み条件。最低重要度・種別・情報源表示名。
 * ------------------
 */
export interface MapFilters {
  minSeverity: string;
  kind: string;
  /**
   * ------------------
   * ソース表示名（公開DTOには内部ソースidが無い）。
   * ------------------
   */
  sourceName: string;
}

/**
 * ------------------
 * 深刻度/種別/ソースのフィルタを適用する（位置の扱いは別）。
 * ------------------
 */
export function filterMapEvents(
  events: EventDto[],
  filters: MapFilters,
): EventDto[] {
  const min = filters.minSeverity ? severityRank(filters.minSeverity) : 0;
  return events.filter(
    e =>
      severityRank(e.severity) >= min &&
      (!filters.kind || e.kind === filters.kind) &&
      (!filters.sourceName || e.source?.displayName === filters.sourceName),
  );
}

/**
 * ------------------
 * 読み込み済みイベントに存在するフィルタ選択肢（重複なし）。
 * ------------------
 */
export function mapFilterOptions(events: EventDto[]): {
  kinds: string[];
  sources: string[];
} {
  const kinds = new Set<string>();
  const sources = new Set<string>();
  for (const e of events) {
    if (e.kind) kinds.add(e.kind);
    if (e.source?.displayName) sources.add(e.source.displayName);
  }
  return {kinds: [...kinds].sort(), sources: [...sources].sort()};
}
