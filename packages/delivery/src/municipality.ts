import {decodeRings} from '@atlas/core';
import {JP_MUNICIPALITIES} from './municipality-data.ts';
import {
  JP_INTENSITY_REGIONS,
  MUNICIPALITY_REGION_PACKED,
} from './region-data.ts';
import {INTENSITY_ORDER, type IntensityPoint} from './intensity.ts';

/**
 * ------------------------------------------------------------------
 * 市区町村ポリゴン基盤：復号・索引・点内包判定・細分区域割り当て・
 * 都道府県境導出。震度分布図と通常カードの地図で同じ基盤を使い、
 * 塗り・強調・県境・海岸線の輪郭を全種別で一致させる。
 * 静的データ（municipality-data / region-data）の読み取り専用層。
 *
 * 復号結果と導出結果はプロセス内で共有されるため、すべて凍結して
 * 返す。呼び出し側の変更で以降の判定・描画を汚染できない。
 * ------------------------------------------------------------------
 */

export interface DecodedMunicipality {
  pref: string;
  name: string;
  ward: string;
  /**
   * ------------------
   * 属する細分区域名（割り当てが無ければnull）。
   * ------------------
   */
  region: string | null;
  rings: [number, number][][];
  /**
   * ------------------
   * リングごとのbbox（点内包判定の早期除外用）。
   * ------------------
   */
  ringBboxes: [number, number, number, number][];
  bbox: [number, number, number, number];
  centroid: [number, number];
  /**
   * ------------------
   * 最大リングの面積（度^2、代表点の重み付け用）。
   * ------------------
   */
  area: number;
}

/**
 * ------------------
 * 割り当て表（2文字36進数）を区域添字へ復号する。
 * ------------------
 */
function regionIndexAt(index: number): number {
  const pair = MUNICIPALITY_REGION_PACKED.slice(index * 2, index * 2 + 2);
  if (pair.length < 2 || pair === '--') return -1;
  const value = parseInt(pair, 36);
  return Number.isNaN(value) ? -1 : value;
}

/**
 * ------------------------------------------------------------------
 * 点がリング集合（偶奇規則）の内側にあるか。リングbboxで
 * 関係ないリングを飛ばす（島嶼を多く持つ市区町村で効く）。
 * ------------------------------------------------------------------
 */
export function pointInRings(
  lon: number,
  lat: number,
  rings: [number, number][][],
  ringBboxes?: [number, number, number, number][],
): boolean {
  let inside = false;
  for (let r = 0; r < rings.length; r++) {
    const bb = ringBboxes?.[r];
    if (bb && (lon < bb[0] || lon > bb[2] || lat < bb[1] || lat > bb[3])) {
      continue;
    }
    const ring = rings[r]!;
    let j = ring.length - 1;
    for (let i = 0; i < ring.length; i++) {
      const [xi, yi] = ring[i]!;
      const [xj, yj] = ring[j]!;
      if (
        yi > lat !== yj > lat &&
        lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi
      ) {
        inside = !inside;
      }
      j = i;
    }
  }
  return inside;
}

interface MunicipalityBase {
  all: DecodedMunicipality[];
  /**
   * ------------------
   * "都道府県|市区町村名(+区名)" の完全一致索引。
   * ------------------
   */
  byName: Map<string, DecodedMunicipality[]>;
  /**
   * ------------------
   * 都道府県ごとの前方一致候補（長い順）。
   * ------------------
   */
  prefixByPref: Map<string, {candidate: string; muni: DecodedMunicipality}[]>;
  /**
   * ------------------
   * 細分区域ごとの構成市区町村。
   * ------------------
   */
  byRegion: Map<string, DecodedMunicipality[]>;
  /**
   * ------------------
   * 0.2度格子の空間索引（点→都道府県判定用）。
   * ------------------
   */
  grid: Map<string, DecodedMunicipality[]>;
}

const GRID_CELL = 0.2;
let baseCache: MunicipalityBase | null = null;

function base(): MunicipalityBase {
  if (baseCache) return baseCache;
  const all: DecodedMunicipality[] = JP_MUNICIPALITIES.map((shape, index) => {
    const rings = decodeRings(shape.rings) as [number, number][][];
    let minLon = 999;
    let maxLon = -999;
    let minLat = 999;
    let maxLat = -999;
    let areaSum = 0;
    let cx = 0;
    let cy = 0;
    const ringBboxes: [number, number, number, number][] = [];
    for (const ring of rings) {
      let rMinLon = 999;
      let rMaxLon = -999;
      let rMinLat = 999;
      let rMaxLat = -999;
      for (const [lon, lat] of ring) {
        if (lon < rMinLon) rMinLon = lon;
        if (lon > rMaxLon) rMaxLon = lon;
        if (lat < rMinLat) rMinLat = lat;
        if (lat > rMaxLat) rMaxLat = lat;
      }
      ringBboxes.push([rMinLon, rMinLat, rMaxLon, rMaxLat]);
      if (rMinLon < minLon) minLon = rMinLon;
      if (rMaxLon > maxLon) maxLon = rMaxLon;
      if (rMinLat < minLat) minLat = rMinLat;
      if (rMaxLat > maxLat) maxLat = rMaxLat;
      // ------------------
      // 最大リングの重心を代表点にする。
      // ------------------
      let a = 0;
      let x = 0;
      let y = 0;
      for (let i = 0; i < ring.length - 1; i++) {
        const [x1, y1] = ring[i]!;
        const [x2, y2] = ring[i + 1]!;
        const f = x1 * y2 - x2 * y1;
        a += f;
        x += (x1 + x2) * f;
        y += (y1 + y2) * f;
      }
      if (Math.abs(a) > Math.abs(areaSum)) {
        areaSum = a;
        cx = Math.abs(a) > 1e-9 ? x / (3 * a) : (rMinLon + rMaxLon) / 2;
        cy = Math.abs(a) > 1e-9 ? y / (3 * a) : (rMinLat + rMaxLat) / 2;
      }
    }
    const regionIndex = regionIndexAt(index);
    // ------------------
    // リング・頂点配列そのものは凍結しない：凍結した配列への
    // アクセスが描画・内包判定を大きく遅くするため（実測で
    // 県境導出が10倍超）。外側のオブジェクトと一覧だけを凍結し、
    // リングは読み取り専用として扱う約束にする。
    // ------------------
    return Object.freeze({
      pref: shape.pref,
      name: shape.name,
      ward: shape.ward,
      region:
        regionIndex >= 0 ? (JP_INTENSITY_REGIONS[regionIndex] ?? null) : null,
      rings,
      ringBboxes: Object.freeze(ringBboxes) as [
        number,
        number,
        number,
        number,
      ][],
      bbox: Object.freeze([minLon, minLat, maxLon, maxLat]) as [
        number,
        number,
        number,
        number,
      ],
      centroid: Object.freeze([cx, cy]) as [number, number],
      area: Math.abs(areaSum) / 2,
    });
  });

  const byName = new Map<string, DecodedMunicipality[]>();
  const prefixByPref = new Map<
    string,
    {candidate: string; muni: DecodedMunicipality}[]
  >();
  const byRegion = new Map<string, DecodedMunicipality[]>();
  const grid = new Map<string, DecodedMunicipality[]>();
  const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => {
    const list = map.get(key) ?? [];
    list.push(value);
    map.set(key, list);
  };
  for (const muni of all) {
    push(byName, `${muni.pref}|${muni.name}`, muni);
    if (muni.ward) push(byName, `${muni.pref}|${muni.name}${muni.ward}`, muni);
    // ------------------
    // 前方一致候補：市区町村名、政令指定都市の市名+区名と
    // 市名を省いた形（「熊本中央区」）。長い順に並べておくと
    // 対応付けは最初に一致した長さで打ち切れる。
    // ------------------
    const candidates = [muni.name];
    if (muni.ward) {
      candidates.push(`${muni.name}${muni.ward}`);
      candidates.push(`${muni.name.replace(/市$/, '')}${muni.ward}`);
    }
    for (const candidate of candidates) {
      push(prefixByPref, muni.pref, {candidate, muni});
    }
    if (muni.region) push(byRegion, muni.region, muni);
    for (
      let gx = Math.floor(muni.bbox[0] / GRID_CELL);
      gx <= Math.floor(muni.bbox[2] / GRID_CELL);
      gx++
    ) {
      for (
        let gy = Math.floor(muni.bbox[1] / GRID_CELL);
        gy <= Math.floor(muni.bbox[3] / GRID_CELL);
        gy++
      ) {
        push(grid, `${gx},${gy}`, muni);
      }
    }
  }
  for (const list of prefixByPref.values()) {
    list.sort((a, b) => b.candidate.length - a.candidate.length);
  }
  baseCache = {
    all: Object.freeze(all) as DecodedMunicipality[],
    byName,
    prefixByPref,
    byRegion,
    grid,
  };
  return baseCache;
}

/**
 * ------------------
 * 全市区町村（凍結済み、内部・描画用）。
 * ------------------
 */
export function municipalities(): DecodedMunicipality[] {
  return base().all;
}

/**
 * ------------------------------------------------------------------
 * 市区町村断片ごとの細分区域割り当て（QA・検証用）。
 * 割り当て表の誤り（県境沿いの誤割り当て・未割り当て断片）を
 * テストで全数点検するために公開する。
 * ------------------------------------------------------------------
 */
export function municipalityRegions(): {
  pref: string;
  name: string;
  ward: string;
  region: string | null;
}[] {
  return base().all.map(m => ({
    pref: m.pref,
    name: m.name,
    ward: m.ward,
    region: m.region,
  }));
}

/**
 * ------------------------------------------------------------------
 * 市区町村ポリゴン（都道府県名・リング・bbox）の公開用ビュー。
 * 通常カードの地図も震度分布図と同じ基盤で描くため、
 * 塗り・強調・県境・海岸線の輪郭が全種別で一致する。
 * 別出典の都道府県ポリゴンを重ねると輪郭が数pxずれるため、
 * 国内地図ではこちらだけを使う。
 * ------------------------------------------------------------------
 */
export interface JapanMunicipalityShape {
  pref: string;
  rings: [number, number][][];
  bbox: [number, number, number, number];
}

let municipalityShapeCache: JapanMunicipalityShape[] | null = null;

/**
 * ------------------
 * 全国市区町村ポリゴン（凍結・キャッシュ済み）。陸地と県境の描画基盤。
 * ------------------
 */
export function japanMunicipalityShapes(): JapanMunicipalityShape[] {
  municipalityShapeCache ??= Object.freeze(
    base().all.map(m =>
      Object.freeze({pref: m.pref, rings: m.rings, bbox: m.bbox}),
    ),
  ) as JapanMunicipalityShape[];
  return municipalityShapeCache;
}

/**
 * ------------------------------------------------------------------
 * 経緯度を含む都道府県名（市区町村ポリゴンで判定）。
 * 海上・国外ではnull。対象地域強調の判定を描画基盤と同じ
 * ポリゴンで行い、強調と輪郭が食い違わないようにする。
 * 空間索引で候補を絞るため、毎描画でも安い。
 * ------------------------------------------------------------------
 */
export function prefectureAtPoint(lon: number, lat: number): string | null {
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  const candidates =
    base().grid.get(
      `${Math.floor(lon / GRID_CELL)},${Math.floor(lat / GRID_CELL)}`,
    ) ?? [];
  for (const shape of candidates) {
    if (
      lon < shape.bbox[0] ||
      lon > shape.bbox[2] ||
      lat < shape.bbox[1] ||
      lat > shape.bbox[3]
    )
      continue;
    if (pointInRings(lon, lat, shape.rings, shape.ringBboxes)) {
      return shape.pref;
    }
  }
  return null;
}

/*
 * ------------------
 * 範囲内陸地による都道府県判定
 * ------------------
 */

/**
 * ------------------------------------------------------------------
 * リングを経緯度bboxで切り取り、残った部分の面積（度^2）を返す。
 * Sutherland–Hodgman法で4辺へ順に切り取るため、範囲の縁を
 * またぐ島嶼・沿岸も、範囲内にある分だけを数える。
 * ------------------------------------------------------------------
 */
function clippedRingArea(
  ring: [number, number][],
  minLon: number,
  minLat: number,
  maxLon: number,
  maxLat: number,
): number {
  let points = ring;
  const edges: {
    inside: (point: [number, number]) => boolean;
    intersect: (
      from: [number, number],
      to: [number, number],
    ) => [number, number];
  }[] = [
    {
      inside: point => point[0] >= minLon,
      intersect: (from, to) => {
        const t = (minLon - from[0]) / (to[0] - from[0]);
        return [minLon, from[1] + t * (to[1] - from[1])];
      },
    },
    {
      inside: point => point[0] <= maxLon,
      intersect: (from, to) => {
        const t = (maxLon - from[0]) / (to[0] - from[0]);
        return [maxLon, from[1] + t * (to[1] - from[1])];
      },
    },
    {
      inside: point => point[1] >= minLat,
      intersect: (from, to) => {
        const t = (minLat - from[1]) / (to[1] - from[1]);
        return [from[0] + t * (to[0] - from[0]), minLat];
      },
    },
    {
      inside: point => point[1] <= maxLat,
      intersect: (from, to) => {
        const t = (maxLat - from[1]) / (to[1] - from[1]);
        return [from[0] + t * (to[0] - from[0]), maxLat];
      },
    },
  ];
  for (const edge of edges) {
    if (!points.length) return 0;
    const clipped: [number, number][] = [];
    let from = points[points.length - 1]!;
    let fromInside = edge.inside(from);
    for (const to of points) {
      const toInside = edge.inside(to);
      if (toInside) {
        if (!fromInside) clipped.push(edge.intersect(from, to));
        clipped.push(to);
      } else if (fromInside) {
        clipped.push(edge.intersect(from, to));
      }
      from = to;
      fromInside = toInside;
    }
    points = clipped;
  }
  let twiceArea = 0;
  for (let i = 0; i < points.length; i++) {
    const [x1, y1] = points[i]!;
    const [x2, y2] = points[(i + 1) % points.length]!;
    twiceArea += x1 * y2 - x2 * y1;
  }
  return Math.abs(twiceArea) / 2;
}

/**
 * ------------------------------------------------------------------
 * 経緯度bbox内にある陸地が最も広い都道府県名（市区町村
 * ポリゴンで判定）。中心が海上のタイルでも、範囲内に島嶼や
 * 沿岸があればその都道府県へ帰属できる。範囲内に陸地が
 * 無ければnullを返し、都道府県を捏造しない。
 *
 * 面積は度^2の近似で、同一範囲内での都道府県間の比較にだけ
 * 使う。穴リングも面積へ含める近似だが、穴は通常その
 * 市区町村と同じ都道府県に囲まれるため、最大の都道府県の
 * 選択は実質的に変わらない。同面積では市区町村データの
 * 並びで先の都道府県を採り、結果を決定的にする。
 * ------------------------------------------------------------------
 */
export function prefectureWithinBounds(
  minLon: number,
  minLat: number,
  maxLon: number,
  maxLat: number,
): string | null {
  if (
    ![minLon, minLat, maxLon, maxLat].every(Number.isFinite) ||
    minLon < -180 ||
    maxLon > 180 ||
    minLat < -90 ||
    maxLat > 90 ||
    minLon >= maxLon ||
    minLat >= maxLat
  ) {
    return null;
  }
  const areaByPref = new Map<string, number>();
  for (const shape of base().all) {
    if (
      shape.bbox[0] > maxLon ||
      shape.bbox[2] < minLon ||
      shape.bbox[1] > maxLat ||
      shape.bbox[3] < minLat
    ) {
      continue;
    }
    let area = 0;
    for (let r = 0; r < shape.rings.length; r++) {
      const ringBbox = shape.ringBboxes[r]!;
      if (
        ringBbox[0] > maxLon ||
        ringBbox[2] < minLon ||
        ringBbox[1] > maxLat ||
        ringBbox[3] < minLat
      ) {
        continue;
      }
      area += clippedRingArea(shape.rings[r]!, minLon, minLat, maxLon, maxLat);
    }
    if (area > 0) {
      areaByPref.set(shape.pref, (areaByPref.get(shape.pref) ?? 0) + area);
    }
  }
  let best: string | null = null;
  let bestArea = 0;
  for (const [pref, area] of areaByPref) {
    if (area > bestArea) {
      bestArea = area;
      best = pref;
    }
  }
  return best;
}

const representativeCache = new Map<string, [number, number] | null>();

/**
 * ------------------------------------------------------------------
 * 細分区域バッジの代表点（経緯度）。構成市区町村の面積加重
 * 重心を、その区域内の市区町村重心のうち最も近いものへ寄せる。
 * 単純平均は島嶼・沿岸・細長い区域で海や隣区域へ出るため
 * 使わない（188区域中30区域で区域外に出ていた）。
 * 結果は区域ごとに不変のためキャッシュする。
 * ------------------------------------------------------------------
 */
export function regionRepresentativePoint(
  region: string,
): [number, number] | null {
  const cached = representativeCache.get(region);
  if (cached !== undefined) return cached;
  const shapes = base().byRegion.get(region) ?? [];
  let result: [number, number] | null = null;
  if (shapes.length) {
    const totalArea = shapes.reduce((sum, m) => sum + m.area, 0) || 1;
    const wx =
      shapes.reduce((sum, m) => sum + m.centroid[0] * m.area, 0) / totalArea;
    const wy =
      shapes.reduce((sum, m) => sum + m.centroid[1] * m.area, 0) / totalArea;
    // ------------------
    // 重心が自ポリゴン内にある市区町村を優先して寄せる。
    // 内包判定はここで初めて必要になるため、復号時には行わない
    // （全2374件の判定が初回描画を重くしていた）。
    // ------------------
    const pool = shapes.filter(m =>
      pointInRings(m.centroid[0], m.centroid[1], m.rings, m.ringBboxes),
    );
    const candidates = pool.length ? pool : shapes;
    let best = candidates[0]!;
    let bestDistance = Infinity;
    for (const shape of candidates) {
      const distance = Math.hypot(
        shape.centroid[0] - wx,
        shape.centroid[1] - wy,
      );
      if (distance < bestDistance) {
        bestDistance = distance;
        best = shape;
      }
    }
    result = best.centroid;
  }
  representativeCache.set(region, result);
  return result;
}

/**
 * ------------------------------------------------------------------
 * 観測点を市区町村へ対応付ける。addrが政令指定都市名のみの場合は
 * その全行政区を同じ震度として扱う（出典が市単位で発表したため）。
 * 地域名（isArea）は市区町村ではないためここでは扱わず、
 * regionScalesOf() が区域発表として直接使う。
 * ------------------------------------------------------------------
 */
export function matchMunicipalities(
  points: IntensityPoint[],
): Map<DecodedMunicipality, string> {
  const {byName, prefixByPref} = base();
  const matched = new Map<DecodedMunicipality, string>();
  const cache = new Map<string, DecodedMunicipality[]>();
  for (const point of points) {
    if (point.isArea) continue;
    const cacheKey = `${point.pref}|${point.addr}`;
    let shapes = cache.get(cacheKey);
    if (!shapes) {
      shapes = byName.get(cacheKey) ?? [];
      if (!shapes.length) {
        // ------------------
        // 実データのaddrは「前橋市大手町」のように市区町村名＋観測点
        // 地名、政令指定都市では「熊本中央区大江」のように市名を
        // 省く形もある。同都道府県内で最長前方一致する市区町村へ
        // 対応付ける（同名の区が複数ある場合は全て塗る）。
        // 候補は長い順に並んでいるため、最長一致より短い候補に
        // 到達したら打ち切れる。
        // ------------------
        let bestLength = 0;
        const found: DecodedMunicipality[] = [];
        for (const {candidate, muni} of prefixByPref.get(point.pref) ?? []) {
          if (candidate.length < bestLength) break;
          if (!point.addr.startsWith(candidate)) continue;
          bestLength = candidate.length;
          if (!found.includes(muni)) found.push(muni);
        }
        shapes = found;
      }
      cache.set(cacheKey, shapes);
    }
    for (const shape of shapes) {
      const current = matched.get(shape);
      if (
        !current ||
        INTENSITY_ORDER.indexOf(
          point.scale as (typeof INTENSITY_ORDER)[number],
        ) > INTENSITY_ORDER.indexOf(current as (typeof INTENSITY_ORDER)[number])
      ) {
        matched.set(shape, point.scale);
      }
    }
  }
  return matched;
}

/**
 * ------------------
 * 区域名の表記ゆれ（全角数字・空白）を吸収する。
 * ------------------
 */
function normalizeRegionName(name: string): string {
  return name
    .replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[\s　]/g, '');
}

const REGION_BY_NORMALIZED = new Map(
  JP_INTENSITY_REGIONS.map(name => [normalizeRegionName(name), name]),
);

/**
 * ------------------------------------------------------------------
 * 細分区域ごとの最大震度を求める。
 *
 * 出典の地域発表（isArea、気象庁の「各地域の震度」そのもの）と、
 * 観測点を市区町村経由で区域へ寄せた最大値の、両方から求めて
 * 大きい方を採る。観測の無い区域は含めない（補間しない）。
 * ------------------------------------------------------------------
 */
export function regionScalesOf(points: IntensityPoint[]): Map<string, string> {
  const scales = new Map<string, string>();
  const raise = (region: string | null, scale: string) => {
    if (!region) return;
    const current = scales.get(region);
    if (
      !current ||
      INTENSITY_ORDER.indexOf(scale as (typeof INTENSITY_ORDER)[number]) >
        INTENSITY_ORDER.indexOf(current as (typeof INTENSITY_ORDER)[number])
    ) {
      scales.set(region, scale);
    }
  };
  for (const point of points) {
    if (point.isArea) {
      raise(
        REGION_BY_NORMALIZED.get(normalizeRegionName(point.addr)) ?? null,
        point.scale,
      );
    }
  }
  for (const [muni, scale] of matchMunicipalities(points)) {
    raise(muni.region, scale);
  }
  return scales;
}

/**
 * ------------------------------------------------------------------
 * 都道府県境・海岸線セグメントを市区町村ポリゴン自体から導出する。
 *
 * 以前は基盤（陸地・県境）をNatural Earth都道府県、塗りを
 * 国土数値情報市区町村で描いており、出典と簡略化の違いで
 * 輪郭が最大約0.045度（表示換算で約6px）ずれ、二重線と
 * 白い隙間が目立っていた。基盤も市区町村データへ統一し、
 * 県境・海岸は各辺の両側0.009度先の所属都道府県が異なる
 * 辺として求める。隣県側にもほぼ同じ位置の辺があるため、
 * 都道府県名の辞書順で小さい側だけを描いて二重線を防ぐ。
 * 結果は市区町村データに対して不変のためキャッシュする。
 * ------------------------------------------------------------------
 */
export interface PrefectureBorderSegment {
  pref: string;
  /**
   * ------------------
   * 隣接都道府県名。海岸線ではnull。
   * ------------------
   */
  otherPref: string | null;
  from: [number, number];
  to: [number, number];
}

let borderCache: PrefectureBorderSegment[] | null = null;
let borderGrid: Map<string, PrefectureBorderSegment[]> | null = null;
const BORDER_CELL = 1;

/**
 * ------------------
 * 都道府県境の線分一覧（キャッシュ済み）。県境描画と範囲抽出の基盤。
 * ------------------
 */
export function prefectureBorderSegments(): PrefectureBorderSegment[] {
  if (borderCache) return borderCache;
  const segments: PrefectureBorderSegment[] = [];
  for (const shape of base().all) {
    for (const ring of shape.rings) {
      for (let i = 0; i < ring.length - 1; i++) {
        const [x1, y1] = ring[i]!;
        const [x2, y2] = ring[i + 1]!;
        const dx = x2 - x1;
        const dy = y2 - y1;
        const length = Math.hypot(dx, dy) || 1;
        const offset = 0.009;
        const mx = (x1 + x2) / 2;
        const my = (y1 + y2) / 2;
        const a = prefectureAtPoint(
          mx - (dy / length) * offset,
          my + (dx / length) * offset,
        );
        const b = prefectureAtPoint(
          mx + (dy / length) * offset,
          my - (dx / length) * offset,
        );
        if (a === b) continue;
        const other = a === shape.pref ? b : a;
        // ------------------
        // 県境は片側だけ描く（隣県側の辺との二重線防止）。
        // ------------------
        if (other !== null && shape.pref > other) continue;
        segments.push(
          Object.freeze({
            pref: shape.pref,
            otherPref: other,
            from: ring[i]!,
            to: ring[i + 1]!,
          }),
        );
      }
    }
  }
  borderCache = Object.freeze(segments) as PrefectureBorderSegment[];
  // ------------------
  // 表示範囲で引けるよう1度格子にも索引する。
  // ------------------
  borderGrid = new Map();
  for (const segment of segments) {
    const minGx = Math.floor(
      Math.min(segment.from[0], segment.to[0]) / BORDER_CELL,
    );
    const maxGx = Math.floor(
      Math.max(segment.from[0], segment.to[0]) / BORDER_CELL,
    );
    const minGy = Math.floor(
      Math.min(segment.from[1], segment.to[1]) / BORDER_CELL,
    );
    const maxGy = Math.floor(
      Math.max(segment.from[1], segment.to[1]) / BORDER_CELL,
    );
    for (let gx = minGx; gx <= maxGx; gx++) {
      for (let gy = minGy; gy <= maxGy; gy++) {
        const key = `${gx},${gy}`;
        const list = borderGrid.get(key) ?? [];
        list.push(segment);
        borderGrid.set(key, list);
      }
    }
  }
  return borderCache;
}

/**
 * ------------------------------------------------------------------
 * 表示範囲（経緯度bbox）と交差し得る県境・海岸線セグメントだけを
 * 返す。毎描画で全1万辺を走査しないための内部用。
 * ------------------------------------------------------------------
 */
export function prefectureBorderSegmentsIn(
  minLon: number,
  minLat: number,
  maxLon: number,
  maxLat: number,
): PrefectureBorderSegment[] {
  prefectureBorderSegments();
  const seen = new Set<PrefectureBorderSegment>();
  for (
    let gx = Math.floor(minLon / BORDER_CELL);
    gx <= Math.floor(maxLon / BORDER_CELL);
    gx++
  ) {
    for (
      let gy = Math.floor(minLat / BORDER_CELL);
      gy <= Math.floor(maxLat / BORDER_CELL);
      gy++
    ) {
      for (const segment of borderGrid!.get(`${gx},${gy}`) ?? []) {
        if (
          Math.max(segment.from[0], segment.to[0]) < minLon ||
          Math.min(segment.from[0], segment.to[0]) > maxLon ||
          Math.max(segment.from[1], segment.to[1]) < minLat ||
          Math.min(segment.from[1], segment.to[1]) > maxLat
        )
          continue;
        seen.add(segment);
      }
    }
  }
  return [...seen];
}
