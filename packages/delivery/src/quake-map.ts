import {depthKmOf, magnitudeOf} from './card-content.ts';
import {JP_CITIES, japanPrefectures, worldRings} from './geo-data.ts';
import {
  DISTRIBUTION_COLORS,
  INTENSITY_ORDER,
  intensityCounts,
  intensityPointsOf,
  SCALE_LABEL,
  tsunamiStatusOf,
  TSUNAMI_STATUS_LABEL_JA,
} from './intensity.ts';
import {
  municipalities,
  pointInRings,
  prefectureBorderSegmentsIn,
  regionRepresentativePoint,
  regionScalesOf,
} from './municipality.ts';
import {cleanText, escapeXml, FONT_STACK, jstParts} from './text.ts';

/**
 * ------------------
 * 震度・市区町村基盤の公開API（実体はintensity.ts/municipality.ts）。
 * ------------------
 */
export {
  DISTRIBUTION_COLORS,
  INTENSITY_ORDER,
  intensityCounts,
  intensityPointsOf,
  maxIntensityByPrefecture,
  tsunamiStatusOf,
  TSUNAMI_STATUS_LABEL_JA,
  type IntensityPoint,
} from './intensity.ts';
export {
  japanMunicipalityShapes,
  matchMunicipalities,
  municipalityRegions,
  prefectureAtPoint,
  prefectureBorderSegments,
  prefectureWithinBounds,
  regionRepresentativePoint,
  regionScalesOf,
  type JapanMunicipalityShape,
  type PrefectureBorderSegment,
} from './municipality.ts';

/**
 * ------------------------------------------------------------------
 * 震度分布図（各地域の震度情報）レンダラー。
 *
 * 観測点別震度（metadata.intensityPoints、P2P地震情報のpoints由来）
 * がある国内地震では、気象庁の細分区域（各地域の震度情報の
 * 発表単位、188件。気象庁GISデータ、region-data.ts）
 * ごとに区域内の最大震度を求め、構成市区町村（国土数値情報
 * N03、CC BY 4.0、municipality-data.ts）を束ねて区域単位で
 * 塗り分ける。左に大きな地図、下部に震度別観測地点数、
 * 右パネルに最大震度・規模・発生時刻・震源地・深さ・津波、
 * 右下に概観図を置く形式で描く。
 * 区域の色は「その区域で観測された最大震度」であり、区域内の
 * 全地点がその震度だったという意味ではない（図中にも明記する）。
 * 観測の無い区域は塗らず、補間や推定で塗り広げない。
 * 観測点データが無い・区域へ対応付けできない・海外・位置なし
 * の場合はnullを返し、呼び出し側が通常の速報カードへ
 * フォールバックする。津波は出典区分がある場合のみ表示し、
 * 無いのに「心配なし」と断定しない。
 *
 * 市区町村基盤は municipality.ts、震度クラスの定義は
 * intensity.ts。本ファイルは分布図のレイアウト描画を担う。
 * ------------------------------------------------------------------
 */

export interface QuakeMapInput {
  kind: string;
  title: string;
  region?: string | null;
  magnitude?: number | null;
  depthKm?: number | null;
  latitude?: number | null;
  longitude?: number | null;
  occurredAt?: string | null;
  firstSeenAt?: string | null;
  /**
   * ------------------
   * 保存状態。終了時は掲載終了注記を出す。
   * ------------------
   */
  status?: 'active' | 'resolved' | 'expired';
  metadata?: Record<string, unknown>;
}

/**
 * ------------------
 * 震度分布図の任意指定。出典・帰属・値の確定度注記と寸法。
 * ------------------
 */
export interface QuakeMapOptions {
  sourceName?: string | null;
  attribution?: string | null;
  /**
   * ------------------
   * 値の確定度注記（速報値/精査値等）。フッターに載せる。
   * ------------------
   */
  valueNote?: string | null;
  width?: number;
  height?: number;
}

/**
 * ------------------
 * バッジ配置の試行オフセット（12px刻み、代表点に近い順）。
 * ------------------
 */
const BADGE_OFFSETS: [number, number][] = (() => {
  const offsets: [number, number][] = [];
  for (let dx = -72; dx <= 72; dx += 12) {
    for (let dy = -72; dy <= 72; dy += 12) offsets.push([dx, dy]);
  }
  return offsets.sort(
    (a, b) => Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1]),
  );
})();

/**
 * ------------------
 * 分布図形式で描けるイベントかどうか。
 * ------------------
 */
export function hasIntensityDistribution(event: QuakeMapInput): boolean {
  if (event.kind !== 'quake') return false;
  const lat = event.latitude;
  const lon = event.longitude;
  // ------------------
  // NaN は範囲比較をすべて素通りするため、有限性を先に確認する
  // （NaN中心の分布図が描かれる不具合があった）。
  // ------------------
  if (
    typeof lat !== 'number' ||
    typeof lon !== 'number' ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon)
  )
    return false;
  // ------------------
  // 震源が陸域の外でも、国内の震度観測があれば分布図で描く。
  // 北海道東方沖・千島海溝・カムチャツカ沖の大地震は震源が
  // 東経147度以東や北緯47度以北になり、国内地図の範囲で
  // 切ると最も重要な地震ほど分布図にならなかった。範囲は
  // 日本周辺の海溝帯まで広げ、それより遠い海外地震は
  // 通常カードへ戻す（区域対応付けが2区域以上あることも
  // 下で必須のため、国内観測のない海外地震は描かれない）。
  // ------------------
  if (lon < 120 || lon > 162 || lat < 18 || lat > 56) return false;
  return regionScalesOf(intensityPointsOf(event)).size >= 2;
}

interface View {
  x: number;
  y: number;
  w: number;
  h: number;
  centerLon: number;
  centerLat: number;
  scale: number;
}

function project(view: View, lon: number, lat: number): [number, number] {
  const cosLat = Math.cos((view.centerLat * Math.PI) / 180);
  return [
    view.x + view.w / 2 + (lon - view.centerLon) * view.scale * cosLat,
    view.y + view.h / 2 - (lat - view.centerLat) * view.scale,
  ];
}

function ringPath(view: View, ring: [number, number][]): string {
  let d = '';
  let lastX = -999;
  let lastY = -999;
  for (let i = 0; i < ring.length; i++) {
    const [px, py] = project(view, ring[i]![0], ring[i]![1]);
    if (
      i > 0 &&
      i < ring.length - 1 &&
      Math.abs(px - lastX) < 1.2 &&
      Math.abs(py - lastY) < 1.2
    )
      continue;
    d += `${d ? 'L' : 'M'}${Math.round(px)},${Math.round(py)}`;
    lastX = px;
    lastY = py;
  }
  return d ? `${d}Z` : '';
}

function shapesPath(view: View, rings: [number, number][][]): string {
  let d = '';
  for (const ring of rings) d += ringPath(view, ring);
  return d;
}

let overviewLandCache: string | null = null;

/**
 * ------------------------------------------------------------------
 * 概観図の陸地パス。表示範囲は固定（東アジア）のため、世界海岸線と
 * 都道府県形状のパス文字列は一度だけ作って使い回す。
 * ------------------------------------------------------------------
 */
function overviewLandPaths(view: View): string {
  if (overviewLandCache !== null) return overviewLandCache;
  const parts: string[] = [];
  for (const ring of worldRings()) {
    const d = ringPath(view, ring);
    if (d)
      parts.push(
        `<path d="${d}" fill="#e6dfc9" stroke="#8fa5b8" stroke-width="0.8"/>`,
      );
  }
  for (const pref of japanPrefectures()) {
    const d = shapesPath(view, pref.rings);
    if (d)
      parts.push(
        `<path d="${d}" fill="#f5f3ea" stroke="#9db3c6" stroke-width="0.5"/>`,
      );
  }
  overviewLandCache = parts.join('');
  return overviewLandCache;
}

function textOn(hex: string): string {
  const v = parseInt(hex.slice(1), 16);
  const lum =
    0.2126 * ((v >> 16) & 255) + 0.7152 * ((v >> 8) & 255) + 0.0722 * (v & 255);
  return lum > 150 ? '#1a1a1a' : '#ffffff';
}

/**
 * ------------------------------------------------------------------
 * 震度分布図SVG（1200x675基準、他サイズは等比縮小）。
 * 描けない場合はnull（呼び出し側が通常カードへフォールバック）。
 * ------------------------------------------------------------------
 */
export function renderQuakeDistributionSvg(
  event: QuakeMapInput,
  opts: QuakeMapOptions = {},
): string | null {
  if (!hasIntensityDistribution(event)) return null;
  const W = opts.width ?? 1200;
  const H = opts.height ?? 675;
  if (
    !Number.isFinite(W) ||
    !Number.isFinite(H) ||
    W < 900 ||
    H < 500 ||
    W > 2400 ||
    H > 2400
  )
    return null;
  const lat = event.latitude!;
  const lon = event.longitude!;
  const points = intensityPointsOf(event);
  const regionScales = regionScalesOf(points);
  if (regionScales.size < 2) return null;
  // ------------------
  // 地点数は観測点のみで数える（地域発表と二重に数えない）。
  // ------------------
  const stationPoints = points.filter(p => !p.isArea);
  const counts = intensityCounts(stationPoints.length ? stationPoints : points);
  const maxScale = [...regionScales.values()].sort(
    (a, b) =>
      INTENSITY_ORDER.indexOf(b as (typeof INTENSITY_ORDER)[number]) -
      INTENSITY_ORDER.indexOf(a as (typeof INTENSITY_ORDER)[number]),
  )[0]!;
  const regionShapes = municipalities().filter(
    m => m.region !== null && regionScales.has(m.region),
  );

  // ------------------
  // 表示範囲：塗り分け区域＋震源を含む範囲に余白を付ける。
  // ------------------
  let minLon = lon;
  let maxLon = lon;
  let minLat = lat;
  let maxLat = lat;
  // ------------------
  // 表示範囲は震度3以上の区域を基準にし、遠方の震度1・2で引き伸ばさない。
  // ------------------
  const boundShapes = regionShapes.filter(
    shape =>
      INTENSITY_ORDER.indexOf(
        regionScales.get(shape.region!) as (typeof INTENSITY_ORDER)[number],
      ) >= 2,
  );
  for (const shape of boundShapes.length >= 3 ? boundShapes : regionShapes) {
    minLon = Math.min(minLon, shape.bbox[0]);
    minLat = Math.min(minLat, shape.bbox[1]);
    maxLon = Math.max(maxLon, shape.bbox[2]);
    maxLat = Math.max(maxLat, shape.bbox[3]);
  }
  const mapW = 908;
  const mapH = 560;
  const cosLat = Math.cos((((minLat + maxLat) / 2) * Math.PI) / 180);
  // ------------------
  // 上限は広域震度（北海道〜関東で震度3以上）でも基準範囲が
  // 切り取られない広さ。狭い上限では南北端の塗り・バッジが
  // 地図外へ出ていた。
  // ------------------
  const latSpan = Math.min(
    16,
    Math.max(
      2.4,
      Math.max(
        (maxLat - minLat) * 1.45,
        ((maxLon - minLon) * 1.45 * cosLat * mapH) / mapW,
      ),
    ),
  );
  const view: View = {
    x: 0,
    y: 0,
    w: mapW,
    h: mapH,
    centerLon: (minLon + maxLon) / 2,
    centerLat: (minLat + maxLat) / 2,
    scale: mapH / latSpan,
  };
  const viewLonHalf =
    mapW / 2 / (view.scale * Math.cos((view.centerLat * Math.PI) / 180));
  const viewLatHalf = mapH / 2 / view.scale;

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" ` +
      `viewBox="0 0 ${W} ${H}" font-family="${FONT_STACK}">`,
    `<rect width="${W}" height="${H}" fill="#10151c"/>`,
    `<g transform="scale(${(W / 1200).toFixed(4)},${(H / 675).toFixed(4)})">`,
    '<defs><clipPath id="atlas-quake-map-clip">' +
      `<rect x="0" y="0" width="${mapW}" height="${mapH}"/></clipPath></defs>`,
    `<rect x="0" y="0" width="${mapW}" height="${mapH}" fill="#a8c8e4"/>`,
    '<g clip-path="url(#atlas-quake-map-clip)">',
  ];

  // ------------------
  // 基盤は塗りと同じ市区町村データで描く。別出典の都道府県
  // ポリゴンを重ねると輪郭が数pxずれて二重線・隙間になるため、
  // 陸地・県境・海岸線まで全て市区町村ポリゴンから導出する。
  // 個別簡略化で隣接ポリゴン間に生じる1px前後の隙間は、
  // 塗りと同色の太めの輪郭線で閉じる。
  // ------------------
  const inView = municipalities().filter(
    m =>
      m.bbox[2] >= view.centerLon - viewLonHalf &&
      m.bbox[0] <= view.centerLon + viewLonHalf &&
      m.bbox[3] >= view.centerLat - viewLatHalf &&
      m.bbox[1] <= view.centerLat + viewLatHalf,
  );
  // ------------------
  // 塗りは色ごとに1本のパスへ束ねる。市区町村ごとに要素を出すと
  // SVGが膨らみ、ラスタライズも遅くなる（見た目は変わらない）。
  // ------------------
  const baseRings: [number, number][][] = [];
  for (const muni of inView) {
    if (muni.region !== null && regionScales.has(muni.region)) continue;
    baseRings.push(...muni.rings);
  }
  const basePath = shapesPath(view, baseRings);
  if (basePath) {
    parts.push(
      `<path d="${basePath}" fill="#f5f3ea" stroke="#f5f3ea" ` +
        'stroke-width="1.6" stroke-linejoin="round"/>',
    );
  }
  // ------------------
  // 区域塗り分け：構成市区町村を束ねて区域の最大震度色で塗る。
  // 市区町村境は細い白線、区域境は後段の輪郭で際立たせる。
  // 弱い順に描き、強い色を上にする。
  // ------------------
  const filledShapes = inView
    .filter(m => m.region !== null && regionScales.has(m.region))
    .sort(
      (a, b) =>
        INTENSITY_ORDER.indexOf(
          regionScales.get(a.region!) as (typeof INTENSITY_ORDER)[number],
        ) -
        INTENSITY_ORDER.indexOf(
          regionScales.get(b.region!) as (typeof INTENSITY_ORDER)[number],
        ),
    );
  const fillGroups = new Map<string, [number, number][][]>();
  for (const muni of filledShapes) {
    const color = DISTRIBUTION_COLORS[regionScales.get(muni.region!)!]!;
    const group = fillGroups.get(color) ?? [];
    group.push(...muni.rings);
    fillGroups.set(color, group);
  }
  for (const [color, rings] of fillGroups) {
    const d = shapesPath(view, rings);
    if (d) {
      parts.push(
        `<path d="${d}" fill="${color}" stroke="${color}" ` +
          'stroke-width="1.6" stroke-linejoin="round"/>',
      );
    }
  }
  // ------------------
  // 市区町村境の細線（塗りの上では白、未観測区域では灰）。
  // ------------------
  const filledRings: [number, number][][] = [];
  const unfilledRings: [number, number][][] = [];
  for (const muni of inView) {
    const filled = muni.region !== null && regionScales.has(muni.region);
    (filled ? filledRings : unfilledRings).push(...muni.rings);
  }
  const unfilledPath = shapesPath(view, unfilledRings);
  if (unfilledPath) {
    parts.push(
      `<path d="${unfilledPath}" fill="none" stroke="#c3ccd4" ` +
        'stroke-opacity="0.8" stroke-width="0.5"/>',
    );
  }
  const filledPath = shapesPath(view, filledRings);
  if (filledPath) {
    parts.push(
      `<path d="${filledPath}" fill="none" stroke="#ffffff" ` +
        'stroke-opacity="0.5" stroke-width="0.5"/>',
    );
  }
  // ------------------
  // 都道府県境・海岸線は市区町村ポリゴンから導出した辺だけを
  // 描くため、塗りの輪郭と完全に一致し二重線にならない。
  // ------------------
  let borderPath = '';
  for (const segment of prefectureBorderSegmentsIn(
    view.centerLon - viewLonHalf,
    view.centerLat - viewLatHalf,
    view.centerLon + viewLonHalf,
    view.centerLat + viewLatHalf,
  )) {
    const [fx, fy] = segment.from;
    const [tx, ty] = segment.to;
    const [x1, y1] = project(view, fx, fy);
    const [x2, y2] = project(view, tx, ty);
    borderPath +=
      `M${x1.toFixed(1)},${y1.toFixed(1)}` +
      `L${x2.toFixed(1)},${y2.toFixed(1)}`;
  }
  if (borderPath) {
    parts.push(
      `<path d="${borderPath}" fill="none" stroke="#6b7a89" ` +
        'stroke-opacity="0.65" stroke-width="1.1" stroke-linecap="round"/>',
    );
  }

  // ------------------
  // 主要都市名（震源・タイトル帯と重なるものは落とす）。
  // ------------------
  const [mx, my] = project(view, lon, lat);
  const labelBoxes: [number, number, number, number][] = [
    // ------------------
    // タイトル帯。
    // ------------------
    [0, 0, 622, 92],
    // ------------------
    // 塗りの意味の注記帯。
    // ------------------
    [10, mapH - 38, 330, 28],
    // ------------------
    // 震源ラベル。
    // ------------------
    [mx - 27, my + 17, 54, 26],
  ];
  for (const city of JP_CITIES) {
    const [cx, cy] = project(view, city.lon, city.lat);
    if (cx < 30 || cx > mapW - 30 || cy < 24 || cy > mapH - 16) continue;
    if (Math.hypot(cx - mx, cy - my) < 64) continue;
    const flip = cx + 9 + city.name.length * 18 > mapW - 4;
    const box: [number, number, number, number] = flip
      ? [
          cx - 9 - city.name.length * 18,
          cy - 20,
          city.name.length * 18 + 22,
          26,
        ]
      : [cx - 8, cy - 20, city.name.length * 18 + 22, 26];
    if (
      labelBoxes.some(
        ([x, y, w, h]) =>
          box[0] < x + w &&
          x < box[0] + box[2] &&
          box[1] < y + h &&
          y < box[1] + box[3],
      )
    )
      continue;
    labelBoxes.push(box);
    parts.push(
      `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="3" fill="#44515e"/>`,
      `<text x="${(flip ? cx - 9 : cx + 9).toFixed(1)}" y="${(cy + 6).toFixed(1)}" ` +
        `font-size="17" font-weight="bold" ${flip ? 'text-anchor="end" ' : ''}` +
        'fill="#2e3d4a" stroke="#ffffff" stroke-width="3.5" paint-order="stroke" stroke-linejoin="round">' +
        `${escapeXml(city.name)}</text>`,
    );
  }

  // ------------------
  // 区域バッジ：震度2以上の区域に、その区域の最大震度を丸印で
  // 置く。位置は構成市区町村の重心平均で、タイトル帯・震源・
  // 都市名・他のバッジと重なるものは落とす（強い区域を優先）。
  // ------------------
  const badgeRegions = [...regionScales.entries()]
    .filter(
      ([, scale]) =>
        INTENSITY_ORDER.indexOf(scale as (typeof INTENSITY_ORDER)[number]) >= 1,
    )
    .sort(
      (a, b) =>
        INTENSITY_ORDER.indexOf(b[1] as (typeof INTENSITY_ORDER)[number]) -
        INTENSITY_ORDER.indexOf(a[1] as (typeof INTENSITY_ORDER)[number]),
    )
    .slice(0, 12);
  const filledByRegion = new Map<string, typeof filledShapes>();
  for (const muni of filledShapes) {
    const list = filledByRegion.get(muni.region!) ?? [];
    list.push(muni);
    filledByRegion.set(muni.region!, list);
  }
  for (const [region, scale] of badgeRegions) {
    const representative = regionRepresentativePoint(region);
    if (!representative) continue;
    const [cx0, cy0] = project(view, representative[0], representative[1]);
    const r = scale === maxScale ? 17 : 15;
    // ------------------
    // 代表点が画面外の区域は、端へ寄せたバッジを出さない。
    // ------------------
    if (cx0 < r || cx0 > mapW - r || cy0 < r || cy0 > mapH - r) continue;
    // ------------------
    // 重なる場合は周辺へずらして置く（最大震度を落とさない）。
    // ずらした先がその区域の塗りの外（海・隣区域）になる候補は
    // 後回しにし、塗りの内側に置ける候補を優先する。
    // ------------------
    const regionShapesForBadge = filledByRegion.get(region) ?? [];
    const insideFilled = (bx: number, by: number): boolean => {
      // ------------------
      // 画面座標を経緯度へ戻して塗り内包を判定する。
      // ------------------
      const cosLat = Math.cos((view.centerLat * Math.PI) / 180);
      const lon =
        view.centerLon + (bx - view.x - view.w / 2) / (view.scale * cosLat);
      const lat = view.centerLat - (by - view.y - view.h / 2) / view.scale;
      return regionShapesForBadge.some(
        m =>
          lon >= m.bbox[0] &&
          lon <= m.bbox[2] &&
          lat >= m.bbox[1] &&
          lat <= m.bbox[3] &&
          pointInRings(lon, lat, m.rings, m.ringBboxes),
      );
    };
    let placed: [number, number] | null = null;
    let placedOutside: [number, number] | null = null;
    for (const [dx, dy] of BADGE_OFFSETS) {
      const bx = cx0 + dx;
      const by = cy0 + dy;
      if (bx < r + 4 || bx > mapW - r - 4 || by < r + 4 || by > mapH - r - 4) {
        continue;
      }
      if (Math.hypot(bx - mx, by - my) < r + 20) continue;
      const box: [number, number, number, number] = [
        bx - r,
        by - r,
        r * 2,
        r * 2,
      ];
      if (
        labelBoxes.some(
          ([x, y, w, h]) =>
            box[0] < x + w &&
            x < box[0] + box[2] &&
            box[1] < y + h &&
            y < box[1] + box[3],
        )
      )
        continue;
      if (insideFilled(bx, by)) {
        labelBoxes.push(box);
        placed = [bx, by];
        break;
      }
      placedOutside ??= [bx, by];
    }
    if (!placed && placedOutside) {
      placed = placedOutside;
      labelBoxes.push([placed[0] - r, placed[1] - r, r * 2, r * 2]);
    }
    if (!placed) continue;
    const [bx, by] = placed;
    const color = DISTRIBUTION_COLORS[scale]!;
    parts.push(
      `<circle cx="${bx.toFixed(1)}" cy="${by.toFixed(1)}" r="${r}" fill="${color}" ` +
        'stroke="#ffffff" stroke-width="2.2"/>',
      `<text x="${bx.toFixed(1)}" y="${by.toFixed(1)}" font-size="17" ` +
        `font-weight="bold" text-anchor="middle" dominant-baseline="central" fill="${textOn(color)}">` +
        `${escapeXml(scale)}</text>`,
    );
  }

  // ------------------
  // 震源×マーカー＋ラベル（白縁で塗りの上でも判別できる形）。
  // ------------------
  const cross = (half: number, width: number, color: string) =>
    `<g stroke="${color}" stroke-width="${width}" stroke-linecap="round">` +
    `<line x1="${(mx - half).toFixed(1)}" y1="${(my - half).toFixed(1)}" ` +
    `x2="${(mx + half).toFixed(1)}" y2="${(my + half).toFixed(1)}"/>` +
    `<line x1="${(mx - half).toFixed(1)}" y1="${(my + half).toFixed(1)}" ` +
    `x2="${(mx + half).toFixed(1)}" y2="${(my - half).toFixed(1)}"/></g>`;
  parts.push(
    cross(11, 8, '#ffffff'),
    cross(11, 4.5, '#d90429'),
    `<rect x="${(mx - 27).toFixed(1)}" y="${(my + 17).toFixed(1)}" width="54" ` +
      'height="26" rx="4" fill="#1a1a1a" fill-opacity="0.85"/>',
    `<text x="${mx.toFixed(1)}" y="${(my + 36).toFixed(1)}" font-size="17" ` +
      'font-weight="bold" text-anchor="middle" fill="#ffffff">震源</text>',
    // ------------------
    // 塗りの意味の明記（区域内全地点の震度ではない）。
    // ------------------
    `<rect x="10" y="${mapH - 38}" width="330" height="28" rx="5" ` +
      'fill="#10151c" fill-opacity="0.78"/>',
    `<text x="20" y="${mapH - 18}" font-size="15" font-weight="bold" fill="#e8eef4">` +
      '区域の色は各地域の最大震度です</text>',
    '</g>',
  );

  // ------------------
  // 左上タイトル帯（発表時刻は出典更新時刻、無ければ検知時刻）。
  // ------------------
  const announced =
    jstParts(
      typeof event.metadata?.sourceUpdatedAt === 'string'
        ? event.metadata.sourceUpdatedAt
        : null,
    ) ?? jstParts(event.firstSeenAt);
  parts.push(
    '<rect x="10" y="10" width="612" height="82" rx="10" fill="#10151c" fill-opacity="0.82"/>',
    '<text x="26" y="52" font-size="38" font-weight="bold" fill="#ffffff">' +
      '各地域の震度情報</text>',
    '<text x="342" y="52" font-size="16" letter-spacing="0.4" fill="#c8d4e0">Seismic Intensity Area Report</text>',
    announced
      ? `<text x="26" y="82" font-size="23" font-weight="bold" fill="#e8eef4">${announced.full}</text>`
      : '',
  );

  // ------------------
  // 終了注記：掲載終了・解除済みの分布図を現在の警報と誤読
  // させない。タイトル帯の下に明示する。
  // ------------------
  if (event.status === 'resolved' || event.status === 'expired') {
    parts.push(
      '<rect x="10" y="100" width="612" height="40" rx="8" fill="#14532d" fill-opacity="0.92"/>',
      '<text x="26" y="128" font-size="23" font-weight="bold" fill="#ffffff">' +
        'この情報の掲載は終了しています</text>',
    );
  }

  // ------------------
  // 下部：震度別観測地点数バー。
  // ------------------
  const areaOnly = points.every(p => p.isArea);
  const barY = mapH;
  const barH = 82;
  parts.push(
    `<rect x="0" y="${barY}" width="${mapW}" height="${barH}" fill="#10151c"/>`,
  );
  parts.push(
    `<text x="14" y="${barY + 36}" font-size="21" font-weight="bold" fill="#ffffff">` +
      `震度別 ${areaOnly ? '地域数' : '観測地点数'}</text>`,
    `<text x="14" y="${barY + 62}" font-size="14" letter-spacing="0.3" fill="#9fb0c0">` +
      `${areaOnly ? 'Areas by Intensity' : 'Stations by Intensity'}</text>`,
  );
  const cellAreaX = 196;
  const cellW = (mapW - cellAreaX - 10) / Math.max(1, counts.length);
  counts.forEach(({scale, count}, i) => {
    const cx = cellAreaX + i * cellW;
    const color = DISTRIBUTION_COLORS[scale]!;
    parts.push(
      `<rect x="${(cx + 3).toFixed(1)}" y="${barY + 10}" width="${(cellW - 6).toFixed(1)}" ` +
        `height="${barH - 20}" rx="6" fill="${color}"/>`,
      `<text x="${(cx + cellW / 2).toFixed(1)}" y="${barY + 34}" font-size="17" ` +
        `font-weight="bold" text-anchor="middle" fill="${textOn(color)}">` +
        `震度${SCALE_LABEL[scale]}</text>`,
      `<text x="${(cx + cellW / 2).toFixed(1)}" y="${barY + 64}" font-size="26" ` +
        `font-weight="bold" text-anchor="middle" fill="${textOn(color)}">${count}</text>`,
    );
  });

  // ------------------
  // 右パネル。
  // ------------------
  const panelX = mapW;
  const panelW = 1200 - mapW;
  parts.push(
    `<rect x="${panelX}" y="0" width="${panelW}" height="675" fill="#141a21"/>`,
    `<rect x="${panelX}" y="0" width="4" height="675" fill="#ed7d31"/>`,
  );
  const px = panelX + 22;
  let py = 44;
  const field = (
    labelJa: string,
    labelEn: string,
    value: string,
    valueFont: number,
    valueColor = '#ffffff',
  ) => {
    parts.push(
      `<text x="${px}" y="${py}" font-size="19" font-weight="bold" fill="#e8eef4">` +
        `${escapeXml(labelJa)} <tspan font-size="15" font-weight="normal" fill="#9fb0c0">` +
        `${escapeXml(labelEn)}</tspan></text>`,
    );
    py += valueFont + 8;
    const lines = value.split('\n');
    lines.forEach((line, i) => {
      parts.push(
        `<text x="${px}" y="${py + i * (valueFont + 4)}" font-size="${valueFont}" ` +
          `font-weight="bold" fill="${valueColor}">${escapeXml(line)}</text>`,
      );
    });
    py += (lines.length - 1) * (valueFont + 4) + 24;
  };
  field('最大震度', 'Max Intensity', maxScale, 68);
  const magnitude = magnitudeOf(event.magnitude);
  if (magnitude !== null) {
    field('規模', 'Magnitude', `M${magnitude.toFixed(1)}`, 40);
  }
  const occurred = jstParts(event.occurredAt ?? event.firstSeenAt);
  if (occurred)
    field('発生時刻', 'Date', `${occurred.date}\n${occurred.time}`, 33);
  const regionText = cleanText(event.region, 36);
  if (regionText) {
    const chars = [...regionText];
    const region =
      chars.length > 9
        ? `${chars.slice(0, 9).join('')}\n${chars.slice(9, 18).join('')}`
        : regionText;
    field('震源地', 'Epicenter', region, 30);
  }
  const depthKm = depthKmOf(event.depthKm);
  if (depthKm !== null) {
    parts.push(
      `<text x="${px}" y="${py + 8}" font-size="19" font-weight="bold" fill="#e8eef4">` +
        `深さ <tspan font-size="20" fill="#ffffff">約${Math.round(depthKm)}km</tspan></text>`,
    );
    py += 42;
  }
  const tsunami = tsunamiStatusOf(event);
  if (tsunami) {
    field(
      '津波',
      'Tsunami',
      TSUNAMI_STATUS_LABEL_JA[tsunami]!,
      36,
      tsunami === 'warning' || tsunami === 'watch' ? '#ff8a80' : '#ffffff',
    );
  }

  // ------------------
  // 右下：概観図。日本列島だけでは横長の枠に収まらず小さくなる
  // ため、東アジア範囲を描いて表示範囲の赤枠と震源を大きく示す。
  // ------------------
  const ovX = panelX + 16;
  const ovY = 675 - 168;
  const ovW = panelW - 32;
  const ovH = 140;
  const ovView: View = {
    x: ovX,
    y: ovY,
    w: ovW,
    h: ovH,
    centerLon: 133.5,
    centerLat: 36.5,
    scale: Math.min(ovW / (40 * Math.cos((36.5 * Math.PI) / 180)), ovH / 21),
  };
  parts.push(
    `<rect x="${ovX}" y="${ovY}" width="${ovW}" height="${ovH}" fill="#a8c8e4" ` +
      'stroke="#3a4654" stroke-width="1.5"/>',
    '<defs><clipPath id="atlas-quake-overview-clip">' +
      `<rect x="${ovX}" y="${ovY}" width="${ovW}" height="${ovH}"/></clipPath></defs>`,
    '<g clip-path="url(#atlas-quake-overview-clip)">',
  );
  parts.push(overviewLandPaths(ovView));
  // ------------------
  // 八重山・カムチャツカ・南鳥島付近の震源は概観図の範囲外に
  // なる。マーカーと赤枠を端へクランプして方向だけでも示す。
  // ------------------
  const clampOvX = (v: number) => Math.min(ovX + ovW - 4, Math.max(ovX + 4, v));
  const clampOvY = (v: number) => Math.min(ovY + ovH - 4, Math.max(ovY + 4, v));
  const [rawOvMx, rawOvMy] = project(ovView, lon, lat);
  const ovMx = clampOvX(rawOvMx);
  const ovMy = clampOvY(rawOvMy);
  const [ovX0, ovY0] = project(
    ovView,
    view.centerLon - viewLonHalf,
    view.centerLat + viewLatHalf,
  );
  const [ovX1, ovY1] = project(
    ovView,
    view.centerLon + viewLonHalf,
    view.centerLat - viewLatHalf,
  );
  parts.push(
    `<rect x="${clampOvX(ovX0).toFixed(1)}" y="${clampOvY(ovY0).toFixed(1)}" ` +
      `width="${Math.max(8, clampOvX(ovX1) - clampOvX(ovX0)).toFixed(1)}" ` +
      `height="${Math.max(8, clampOvY(ovY1) - clampOvY(ovY0)).toFixed(1)}" fill="none" ` +
      'stroke="#d90429" stroke-width="2.5"/>',
    '<g stroke="#d90429" stroke-width="3" stroke-linecap="round">' +
      `<line x1="${(ovMx - 6).toFixed(1)}" y1="${(ovMy - 6).toFixed(1)}" ` +
      `x2="${(ovMx + 6).toFixed(1)}" y2="${(ovMy + 6).toFixed(1)}"/>` +
      `<line x1="${(ovMx - 6).toFixed(1)}" y1="${(ovMy + 6).toFixed(1)}" ` +
      `x2="${(ovMx + 6).toFixed(1)}" y2="${(ovMy - 6).toFixed(1)}"/></g>`,
    '</g>',
  );

  // ------------------
  // フッター：帰属＋免責。
  // ------------------
  const attribution =
    cleanText(opts.attribution, 120) ||
    (cleanText(opts.sourceName, 60)
      ? `情報源: ${cleanText(opts.sourceName, 60)}`
      : '情報源: 気象庁');
  const footer = [
    '地図: 国土数値情報（CC BY 4.0）・区域: 気象庁GISデータ',
    attribution,
    opts.valueNote?.includes('速報値')
      ? '速報値'
      : opts.valueNote?.includes('精査値')
        ? '精査値'
        : opts.valueNote?.includes('最終報')
          ? '最終報'
          : null,
    event.status === 'resolved' || event.status === 'expired'
      ? '掲載終了'
      : null,
    'ATLAS（非公式）・公式発表を確認してください',
  ]
    .filter(Boolean)
    .join('｜');
  // ------------------
  // 全角換算の概算幅でフッターの文字サイズを決める。帰属が長い
  // 場合はキャンバスからはみ出すより小さくする（下限10px）。
  // ------------------
  const footerUnits = [...footer].reduce(
    // eslint-disable-next-line no-control-regex -- ASCII範囲の判定が目的
    (sum, ch) => sum + (/[\x00-\x7f]/.test(ch) ? 0.55 : 1),
    0,
  );
  const footerFont = Math.max(
    10,
    Math.min(15, Math.floor((mapW - 24) / Math.max(1, footerUnits))),
  );
  parts.push(
    `<rect x="0" y="642" width="${mapW}" height="33" fill="#10151c"/>`,
    // ------------------
    // フッターは字形を歪めるtextLengthを使わず、幅に合わせて字送りだけ調整する。
    // ------------------
    `<text x="${mapW / 2}" y="664" font-size="${footerFont}" text-anchor="middle" ` +
      `fill="#c8d4e0">${escapeXml(footer)}</text>`,
    '</g></svg>',
  );
  return parts.join('\n');
}
