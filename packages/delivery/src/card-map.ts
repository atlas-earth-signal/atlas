import {JP_CITIES, japanPrefectures, worldRings} from './geo-data.ts';
import {
  INTENSITY_COLORS,
  INTENSITY_LABELS,
  INTENSITY_ORDER,
  maxIntensityOf,
  normalizeIntensity,
} from './intensity.ts';
import {
  japanMunicipalityShapes,
  prefectureAtPoint,
  prefectureBorderSegmentsIn,
} from './municipality.ts';
import {cleanText, escapeXml, fitFont, textEm} from './text.ts';
import {
  finiteNumber,
  summarizeRegion,
  type EventCardInput,
} from './card-content.ts';

/**
 * ------------------------------------------------------------------
 * 速報カードの地図インセット描画（国内は市区町村ポリゴン基盤、
 * 海外は Natural Earth 海岸線）。image.ts から分離。
 * ------------------------------------------------------------------
 */

// ------------------
// 沖縄・伊豆諸島・小笠原も国内地図の対象に含める。東端は
// 北海道東方沖・千島海溝側の震源（東経147度付近）まで広げる。
// ここが狭いと国内の大地震が海外扱いになり、通常カードの
// 地図が世界表示へ落ちて震源周辺が読めなくなる。
// ------------------
export const JP_BOX = {
  lonMin: 122.5,
  lonMax: 150.5,
  latMin: 23.5,
  latMax: 47.0,
};

interface MapView {
  x: number;
  y: number;
  w: number;
  h: number;
  centerLon: number;
  centerLat: number;
  /**
   * ------------------
   * 緯度1度あたりのピクセル数。
   * ------------------
   */
  scale: number;
}

function project(view: MapView, lon: number, lat: number): [number, number] {
  const cosLat = Math.cos((view.centerLat * Math.PI) / 180);
  const dLon = ((lon - view.centerLon + 540) % 360) - 180;
  return [
    view.x + view.w / 2 + dLon * view.scale * cosLat,
    view.y + view.h / 2 - (lat - view.centerLat) * view.scale,
  ];
}

function ringPath(
  view: MapView,
  ring: [number, number][],
  thinPx = 1.3,
): string {
  // ------------------
  // ビューの完全に外にあるリングを飛ばす（安価なbbox除去）。
  // ------------------
  let minLon = 999;
  let maxLon = -999;
  let minLat = 999;
  let maxLat = -999;
  for (const [lo, la] of ring) {
    if (lo < minLon) minLon = lo;
    if (lo > maxLon) maxLon = lo;
    if (la < minLat) minLat = la;
    if (la > maxLat) maxLat = la;
  }
  const [x0, y1] = project(view, minLon, maxLat);
  const [x1, y0] = project(view, maxLon, minLat);
  if (
    x1 < view.x - 4 ||
    x0 > view.x + view.w + 4 ||
    y1 < view.y - 4 ||
    y0 > view.y + view.h + 4
  )
    return '';
  let d = '';
  let lastX = -999;
  let lastY = -999;
  for (let i = 0; i < ring.length; i++) {
    const [px, py] = project(view, ring[i]![0], ring[i]![1]);
    // ------------------
    // サブピクセル点を間引く：SVGを小さく、ラスタライズを速く保つ。
    // ------------------
    if (
      i > 0 &&
      i < ring.length - 1 &&
      Math.abs(px - lastX) < thinPx &&
      Math.abs(py - lastY) < thinPx
    )
      continue;
    // ------------------
    // 日付変更線を跨いだ頂点は反対端へ飛ぶ。画面を横切る線を
    // 引かず、新しいサブパスとして始める。
    // ------------------
    const jump = d && Math.abs(px - lastX) > view.w / 2;
    d += `${d && !jump ? 'L' : 'M'}${Math.round(px)},${Math.round(py)}`;
    lastX = px;
    lastY = py;
  }
  return `${d}Z`;
}

function landPaths(
  view: MapView,
  rings: [number, number][][],
  fill: string,
  stroke: string,
  strokeWidth: number,
  strokeOpacity?: number,
  thinPx = 1.3,
): string {
  let d = '';
  for (const ring of rings) d += ringPath(view, ring, thinPx);
  if (!d) return '';
  return (
    `<path d="${d}" fill="${fill}" stroke="${stroke}" ` +
    (strokeOpacity !== undefined ? `stroke-opacity="${strokeOpacity}" ` : '') +
    `stroke-width="${strokeWidth}" stroke-linejoin="round"/>`
  );
}

/**
 * ------------------
 * 出典が提供する場合のメタデータからの地域別震度。
 * ------------------
 */
export function intensityAreasOf(event: EventCardInput): Map<string, string> {
  const out = new Map<string, string>();
  const raw = event.metadata?.intensityAreas;
  if (!Array.isArray(raw)) return out;
  // ------------------
  // 都道府県は47件しかない。長大な配列は頭打ちにする。
  // ------------------
  for (const item of raw.slice(0, 200)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const name =
      typeof rec.name === 'string' && rec.name.length <= 16
        ? rec.name
        : typeof rec.prefecture === 'string' && rec.prefecture.length <= 16
          ? rec.prefecture
          : null;
    const scale = normalizeIntensity(rec.scale ?? rec.intensity);
    if (!name || !scale) continue;
    // ------------------
    // 同じ都道府県が複数あれば強い方を採る（上書きで弱くしない）。
    // ------------------
    const current = out.get(name);
    if (
      !current ||
      INTENSITY_ORDER.indexOf(scale as (typeof INTENSITY_ORDER)[number]) >
        INTENSITY_ORDER.indexOf(current as (typeof INTENSITY_ORDER)[number])
    ) {
      out.set(name, scale);
    }
  }
  return out;
}

/**
 * --------------------------------------------------------------
 * 地図で強調する都道府県：地域テキストに名指しされたもの
 * （岩手県・宮城県・福島県 → 3県）と震源を含む都道府県。
 * 強調は斜線パターン+太い輪郭であり、決して震度色ではないため、
 * 観測された揺れと誤読できない。
 * --------------------------------------------------------------
 */
export function highlightedPrefectures(event: EventCardInput): string[] {
  const out = new Set<string>();
  const region = cleanText(event.region);
  // ------------------
  // 「全国」は特定県の強調ではない。座標（代表点）が置かれた
  // 都道府県だけを塗ると対象範囲を誤読させるため、強調しない。
  // ------------------
  const nationwide = region.includes('全国');
  if (!nationwide) {
    // ------------------
    // 地域リストを区切り、各要素の先頭で都道府県を判定する。
    // ------------------
    const segments = region
      .split(/[・、,／/]/)
      .map(x => x.trim())
      .filter(Boolean);
    for (const pref of japanPrefectures()) {
      const short = pref.name.replace(/[都府県]$/, '');
      if (region.includes(pref.name)) {
        out.add(pref.name);
        continue;
      }
      // ------------------
      // 「大阪市」「京都市」「東京23区」のような接尾辞なし表記も
      // 拾う。ただし「東京都」が京都府に誤判定されないよう、
      // 要素の先頭一致で判定し、東京の要素は京都の対象から外す。
      // ------------------
      if (
        short.length >= 2 &&
        segments.some(
          segment =>
            segment.startsWith(short) &&
            !(short === '京都' && segment.startsWith('東京')),
        )
      ) {
        out.add(pref.name);
      }
    }
  }
  const lat = finiteNumber(event.latitude);
  const lon = finiteNumber(event.longitude);
  if (!nationwide && lat !== null && lon !== null) {
    // ------------------
    // 判定も描画と同じ市区町村ポリゴンで行う。
    // ------------------
    const pref = prefectureAtPoint(lon, lat);
    if (pref) out.add(pref);
  }
  return [...out];
}

function epicentreMarker(cx: number, cy: number, r: number): string {
  const parts = [3.2, 2.1, 1.15].map(
    k =>
      `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(r * k).toFixed(1)}" ` +
      'fill="none" stroke="#e74c3c" stroke-width="2" stroke-opacity="0.35"/>',
  );
  parts.push(
    `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(r * 0.72).toFixed(1)}" ` +
      'fill="#ffffff" fill-opacity="0.75" stroke="#c0392b" stroke-width="2.5"/>',
    '<g stroke="#c0392b" stroke-width="4.5" stroke-linecap="round">' +
      `<line x1="${(cx - r * 0.42).toFixed(1)}" y1="${(cy - r * 0.42).toFixed(1)}" ` +
      `x2="${(cx + r * 0.42).toFixed(1)}" y2="${(cy + r * 0.42).toFixed(1)}"/>` +
      `<line x1="${(cx - r * 0.42).toFixed(1)}" y1="${(cy + r * 0.42).toFixed(1)}" ` +
      `x2="${(cx + r * 0.42).toFixed(1)}" y2="${(cy - r * 0.42).toFixed(1)}"/></g>`,
  );
  return parts.join('');
}

interface BBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

function overlaps(a: BBox, b: BBox, pad = 4): boolean {
  return (
    a.x - pad < b.x + b.w &&
    b.x - pad < a.x + a.w &&
    a.y - pad < b.y + b.h &&
    b.y - pad < a.y + a.h
  );
}

function scaleBar(view: MapView): {svg: string; bbox: BBox} {
  // ------------------
  // 緯度1度 ≈ 111 km。
  // ------------------
  const kmPerPx = 111 / view.scale;
  const target = kmPerPx * 110;
  const nice =
    [10, 20, 50, 100, 200, 500, 1000, 2000].find(v => v >= target) ?? 2000;
  const w = nice / kmPerPx;
  const x = view.x + view.w - w - 14;
  const y = view.y + view.h - 16;
  const svg =
    '<g font-size="16" fill="#33475c">' +
    `<rect x="${x - 6}" y="${y - 22}" width="${w + 12}" height="32" rx="5" ` +
    'fill="#ffffff" fill-opacity="0.85"/>' +
    `<rect x="${x}" y="${y - 5}" width="${w / 2}" height="5" fill="#33475c"/>` +
    `<rect x="${x + w / 2}" y="${y - 5}" width="${w / 2}" height="5" ` +
    'fill="#ffffff" stroke="#33475c" stroke-width="0.8"/>' +
    `<text x="${x + w / 2}" y="${y - 10}" font-weight="bold" text-anchor="middle">${nice}km</text></g>`;
  return {svg, bbox: {x: x - 6, y: y - 22, w: w + 12, h: 32}};
}

function northArrow(x: number, y: number): string {
  return (
    `<g><circle cx="${x}" cy="${y}" r="15" fill="#ffffff" fill-opacity="0.85"/>` +
    `<path d="M${x},${y - 11} L${x + 5},${y + 6} L${x},${y + 2} L${x - 5},${y + 6} Z" ` +
    `fill="#33475c"/><text x="${x}" y="${y + 30}" font-size="16" font-weight="bold" ` +
    'text-anchor="middle" fill="#33475c">N</text></g>'
  );
}

/**
 * ----------------------------------------------------------------
 * 地図下の凡例帯（実寸、地図枠の外）：対象地域の斜線見本、
 * 震源マーカー、気象庁震度尺度。
 * ----------------------------------------------------------------
 */
function mapLegend(
  event: EventCardInput,
  x: number,
  y: number,
  w: number,
  hasHighlight: boolean,
  inJapan: boolean,
): string {
  const parts: string[] = [];
  let cx = x;
  if (hasHighlight) {
    parts.push(
      `<rect x="${cx}" y="${y + 2}" width="32" height="24" rx="3" ` +
        'fill="url(#atlas-target-hatch)" stroke="#c75b12" stroke-width="2"/>',
      `<text x="${cx + 40}" y="${y + 21}" font-size="19" font-weight="bold" fill="#d7e3f2">対象地域</text>`,
    );
    cx += 40 + 4 * 19 + 22;
  }
  const markerLabel =
    event.kind === 'quake' || event.kind === 'eew' ? '震源' : '発生地点';
  parts.push(
    '<g stroke="#e74c3c" stroke-width="3.5" stroke-linecap="round">' +
      `<line x1="${cx + 4}" y1="${y + 5}" x2="${cx + 22}" y2="${y + 25}"/>` +
      `<line x1="${cx + 4}" y1="${y + 25}" x2="${cx + 22}" y2="${y + 5}"/></g>`,
    `<text x="${cx + 30}" y="${y + 21}" font-size="19" font-weight="bold" fill="#d7e3f2">${markerLabel}</text>`,
  );
  if (inJapan && maxIntensityOf(event)) {
    // ------------------
    // 2行目：他の凡例項目の隣に押し込まず、読めるセル幅で
    // 気象庁尺度全体を表示する。
    // ------------------
    const keys = ['1', '2', '3', '4', '5-', '5+', '6-', '6+', '7'];
    const ly = y + 38;
    const cellW = Math.floor((w - 52) / keys.length);
    parts.push(
      `<text x="${x}" y="${ly + 20}" font-size="19" font-weight="bold" fill="#d7e3f2">震度</text>`,
    );
    keys.forEach((key, i) => {
      const color = INTENSITY_COLORS[key]!;
      const cellX = x + 52 + i * cellW;
      parts.push(
        `<rect x="${cellX}" y="${ly}" width="${cellW - 4}" height="28" ` +
          `rx="3" fill="${color}" stroke="#8fa3b5" stroke-width="0.7"/>`,
        `<text x="${cellX + (cellW - 4) / 2}" y="${ly + 21}" font-size="17" ` +
          `font-weight="bold" text-anchor="middle" fill="${textColorOn(color)}">` +
          `${INTENSITY_LABELS[key]}</text>`,
      );
    });
  }
  return parts.join('');
}

// ------------------
// 概観図の陸地パスは配置ごとに不変のためキャッシュする。
// ------------------
const overviewLandCache = new Map<string, string>();

function overviewSvg(
  lat: number,
  lon: number,
  inJapan: boolean,
  main: MapView,
  x: number,
  y: number,
  w: number,
  h: number,
): string {
  const box = inJapan
    ? JP_BOX
    : {lonMin: -180, lonMax: 180, latMin: -58, latMax: 84};
  const centerLon = (box.lonMin + box.lonMax) / 2;
  const centerLat = (box.latMin + box.latMax) / 2;
  const cosLat = Math.cos((centerLat * Math.PI) / 180);
  const scale = Math.min(
    w / ((box.lonMax - box.lonMin) * cosLat),
    h / (box.latMax - box.latMin),
  );
  const view: MapView = {x, y, w, h, centerLon, centerLat, scale};
  const parts = [
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="#cfe2f2" ` +
      'stroke="#ffffff" stroke-width="2.5"/>',
  ];
  if (inJapan) {
    // ------------------
    // 概観図も主地図と同じ市区町村ポリゴンで描く（1本のパスに
    // 束ねる）。別出典の都道府県形状を混ぜると、主地図と
    // 概観図で海岸線の形が食い違って見える。
    // ------------------
    const cacheKey = `${x},${y},${w},${h}`;
    let d = overviewLandCache.get(cacheKey) ?? '';
    if (!d) {
      for (const shape of japanMunicipalityShapes()) {
        // ------------------
        // 概観図の縮尺で1.5px未満の断片は描いても潰れるため省く。
        // ------------------
        const [bx0, by1] = project(view, shape.bbox[0], shape.bbox[3]);
        const [bx1, by0] = project(view, shape.bbox[2], shape.bbox[1]);
        if (bx1 - bx0 < 1.5 && by0 - by1 < 1.5) continue;
        for (const ring of shape.rings) d += ringPath(view, ring, 2);
      }
      // ------------------
      // 配置サイズの種類だけ増えるキャッシュ。呼び出し側が
      // サイズを変え続けても際限なく溜まらないよう上限を付ける。
      // ------------------
      if (overviewLandCache.size >= 8) {
        overviewLandCache.delete(overviewLandCache.keys().next().value!);
      }
      overviewLandCache.set(cacheKey, d);
    }
    if (d) {
      parts.push(
        `<path d="${d}" fill="#f4f1e6" stroke="#9db3c6" ` +
          'stroke-width="0.6" stroke-linejoin="round"/>',
      );
    }
  } else {
    parts.push(landPaths(view, worldRings(), '#f4f1e6', '#9db3c6', 0.6));
  }
  // ------------------
  // メインビューのフットプリント。
  // ------------------
  const halfLat = main.h / 2 / main.scale;
  const halfLon =
    main.w / 2 / (main.scale * Math.cos((main.centerLat * Math.PI) / 180));
  // ------------------
  // ラップされていないフットプリント端（project()は経度をラップし、
  // 日付変更線を跨いでrectが反転してしまう）。
  // ------------------
  const [fcx, fcy] = project(view, main.centerLon, main.centerLat);
  const fx0 = fcx - halfLon * scale * cosLat;
  const fx1 = fcx + halfLon * scale * cosLat;
  const fy0 = fcy - halfLat * scale;
  const fy1 = fcy + halfLat * scale;
  const clampX = (v: number) => Math.min(x + w, Math.max(x, v));
  const clampY = (v: number) => Math.min(y + h, Math.max(y, v));
  // ------------------
  // 日付変更線近くではフットプリントが概観端を跨ぐ：端で切り取られた
  // 細片ではなく両半分が見えるよう、世界幅1つ分ずらして
  // 再描画する。
  // ------------------
  const worldW = 360 * cosLat * scale;
  for (const shift of [0, -worldW, worldW]) {
    const rx0 = fx0 + shift;
    const rx1 = fx1 + shift;
    if (rx1 < x || rx0 > x + w) continue;
    parts.push(
      `<rect x="${clampX(rx0).toFixed(1)}" y="${clampY(fy0).toFixed(1)}" ` +
        `width="${Math.max(0, clampX(rx1) - clampX(rx0)).toFixed(1)}" ` +
        `height="${Math.max(0, clampY(fy1) - clampY(fy0)).toFixed(1)}" fill="none" ` +
        'stroke="#c0392b" stroke-width="2"/>',
    );
  }
  const [rawCx, rawCy] = project(view, lon, lat);
  // ------------------
  // 極・日付変更線近くの点は概観図の枠内へクランプする。
  // ------------------
  const cx = Math.min(x + w - 5, Math.max(x + 5, rawCx));
  const cy = Math.min(y + h - 5, Math.max(y + 5, rawCy));
  parts.push(
    `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="4" fill="#c0392b" ` +
      'stroke="#ffffff" stroke-width="1.2"/>',
    // ------------------
    // ラベル帯は文字が収まる最小幅にし、概観図を覆いすぎない。
    // ------------------
    `<rect x="${x + 5}" y="${y + 5}" width="128" height="46" rx="5" ` +
      'fill="#ffffff" fill-opacity="0.88"/>',
    `<text x="${x + 11}" y="${y + 25}" font-size="16" font-weight="bold" ` +
      `fill="#33475c">${inJapan ? '全国' : '世界'}</text>`,
    `<text x="${x + 11}" y="${y + 45}" font-size="16" font-weight="bold" ` +
      'fill="#43586b">赤枠＝表示範囲</text>',
  );
  return parts.join('');
}

/**
 * ------------------
 * 速報カード右側の地図インセットSVG断片。座標はカード内の配置矩形。
 * ------------------
 */
export function mapSvg(
  event: EventCardInput,
  lat: number,
  lon: number,
  x: number,
  y: number,
  w: number,
  h: number,
): string {
  // ------------------
  // 国内地図として描く判定は概観図の範囲（JP_BOX）より広い
  // 日本周辺の海溝帯。千島・カムチャツカ沖や南鳥島付近の
  // EEW・津波が世界表示へ落ちて震源周辺が読めなくなっていた。
  // 概観図のマーカーは枠端へクランプされる。
  // ------------------
  const inJapan = lon >= 120 && lon <= 162 && lat >= 18 && lat <= 56;
  // ------------------
  // 震源中心のズームインセット：日本では緯度約4.8度（近く、
  // 対象都道府県が枠を満たす）、海外ではより広く。
  // ------------------
  const latSpan = inJapan ? 4.8 : 30;
  // ------------------
  // 極近くの中心緯度では cos がほぼ0になり、経度方向が潰れて
  // 空白地図になる。中心を±70度へ寄せ、マーカーは枠端へ
  // クランプして方向だけ示す（概観図の赤枠も枠内に収まる）。
  // ------------------
  const centerLat = Math.max(-70, Math.min(70, lat));
  const view: MapView = {
    x,
    y,
    w,
    h,
    centerLon: lon,
    centerLat,
    scale: h / latSpan,
  };
  const clipId = 'atlas-map-clip';
  const highlight = inJapan
    ? new Set(highlightedPrefectures(event))
    : new Set<string>();
  const parts: string[] = [
    `<defs><clipPath id="${clipId}">` +
      `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12"/></clipPath>` +
      '<pattern id="atlas-target-hatch" width="9" height="9" ' +
      'patternUnits="userSpaceOnUse" patternTransform="rotate(45)">' +
      '<rect width="9" height="9" fill="#fde3c2"/>' +
      '<line x1="0" y1="0" x2="0" y2="9" stroke="#e67e22" stroke-width="3"/>' +
      '</pattern></defs>',
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="#cfe2f2"/>`,
    `<g clip-path="url(#${clipId})">`,
  ];
  // ------------------
  // 緯度/経度グリッド。
  // ------------------
  const gridStep = inJapan ? 1 : 10;
  const halfLonDeg = Math.min(
    180,
    w /
      2 /
      (view.scale * Math.max(0.087, Math.cos((centerLat * Math.PI) / 180))),
  );
  const lonL = lon - halfLonDeg;
  const lonR = lon + halfLonDeg;
  for (
    let lo = Math.ceil(lonL / gridStep) * gridStep;
    lo <= lonR;
    lo += gridStep
  ) {
    const [gx] = project(view, lo, lat);
    parts.push(
      `<line x1="${gx.toFixed(1)}" y1="${y}" x2="${gx.toFixed(1)}" ` +
        `y2="${y + h}" stroke="#ffffff" stroke-opacity="0.5"/>`,
    );
  }
  for (
    let la = Math.ceil((centerLat - latSpan / 2) / gridStep) * gridStep;
    la <= centerLat + latSpan / 2;
    la += gridStep
  ) {
    const [, gy] = project(view, lon, la);
    parts.push(
      `<line x1="${x}" y1="${gy.toFixed(1)}" x2="${x + w}" ` +
        `y2="${gy.toFixed(1)}" stroke="#ffffff" stroke-opacity="0.5"/>`,
    );
  }

  const [rawMx, rawMy] = project(view, lon, lat);
  const mx = Math.min(x + w - 24, Math.max(x + 24, rawMx));
  const my = Math.min(y + h - 24, Math.max(y + 24, rawMy));
  const ow = inJapan ? 156 : 188;
  const oh = inJapan ? 168 : 112;
  const overviewBox: BBox = {x: x + 10, y: y + h - oh - 10, w: ow, h: oh};
  const bar = scaleBar(view);
  const reserved: BBox[] = [
    // ------------------
    // 地図タイトルのピル
    // ------------------
    {x: x + 10, y: y + 10, w: 150, h: 36},
    // ------------------
    // 方位矢印
    // ------------------
    {x: x + w - 54, y: y + 6, w: 48, h: 68},
    overviewBox,
    bar.bbox,
  ];

  // ------------------
  // 引き出し線付き震源ラベルピル。他のラベルより先に配置し、
  // その空間を勝ち取る。
  // ------------------
  const rawLabel =
    summarizeRegion(event.region) ||
    (event.kind === 'quake' || event.kind === 'eew' ? '震源' : '発生地点');
  const {text: labelText, font: labelFont} = fitFont(rawLabel, 228, 20, 16);
  const labelW = Math.ceil(textEm(labelText) * labelFont) + 28;
  const labelH = 38;
  const labelCandidates: [number, number][] = [
    [mx + 30, my - 58],
    [mx - labelW - 30, my - 58],
    [mx + 30, my + 26],
    [mx - labelW - 30, my + 26],
    [mx - labelW / 2, my - 84],
    [mx - labelW / 2, my + 52],
  ];
  let labelBox: BBox | null = null;
  for (const [lx, ly] of labelCandidates) {
    const box: BBox = {x: lx, y: ly, w: labelW, h: labelH};
    if (
      box.x < x + 6 ||
      box.y < y + 6 ||
      box.x + box.w > x + w - 6 ||
      box.y + box.h > y + h - 6
    )
      continue;
    if (reserved.some(r => overlaps(box, r, 2))) continue;
    labelBox = box;
    break;
  }
  if (labelBox) reserved.push(labelBox);

  if (inJapan) {
    const areas = intensityAreasOf(event);
    // ------------------
    // 基盤・塗り・強調は震度分布図と同じ市区町村ポリゴンで描く。
    // 別出典の都道府県ポリゴンを重ねると輪郭が数pxずれて
    // 二重線・白い隙間になるため、県境・海岸線も市区町村
    // ポリゴンから導出した辺だけを描く。個別簡略化で隣接
    // ポリゴン間に生じる1px前後の隙間は、塗りと同色の太めの
    // 輪郭線で閉じる（斜線強調は下地色で閉じる）。
    // ------------------
    const viewLonHalf =
      w / 2 / (view.scale * Math.cos((view.centerLat * Math.PI) / 180));
    const viewLatHalf = h / 2 / view.scale;
    const inView = japanMunicipalityShapes().filter(
      shape =>
        shape.bbox[2] >= view.centerLon - viewLonHalf &&
        shape.bbox[0] <= view.centerLon + viewLonHalf &&
        shape.bbox[3] >= view.centerLat - viewLatHalf &&
        shape.bbox[1] <= view.centerLat + viewLatHalf,
    );
    const fillOf = (pref: string): string | null => {
      const scale = areas.get(pref);
      if (scale) return INTENSITY_COLORS[scale]!;
      return highlight.has(pref) ? 'url(#atlas-target-hatch)' : null;
    };
    // ------------------
    // 塗りは色ごとに1本のパスへ束ね、点は2px間引きする。
    // 市区町村ごとに描くとSVGが数百KBに膨らみ、配信・描画の
    // 両方で重くなるため（輪郭の一致は頂点列が同じなので保たれる）。
    // ------------------
    const fillGroups = new Map<string, [number, number][][]>();
    for (const shape of inView) {
      const fill = fillOf(shape.pref) ?? '#f7f4ea';
      const group = fillGroups.get(fill) ?? [];
      group.push(...shape.rings);
      fillGroups.set(fill, group);
    }
    // ------------------
    // 基盤を先に、強調・震度塗りを後に描く。
    // ------------------
    const orderedFills = [...fillGroups.entries()].sort(
      (a, b) => (a[0] === '#f7f4ea' ? 0 : 1) - (b[0] === '#f7f4ea' ? 0 : 1),
    );
    for (const [fill, rings] of orderedFills) {
      const gapStroke = fill.startsWith('url(') ? '#fde3c2' : fill;
      parts.push(landPaths(view, rings, fill, gapStroke, 1.6, undefined, 2));
    }
    // ------------------
    // 市区町村境の細線は塗り・強調の内側だけに引く。基盤側は
    // この縮尺では潰れて見えず、SVG容量だけを増やすため。
    // ------------------
    const filledRings: [number, number][][] = [];
    for (const shape of inView) {
      if (fillOf(shape.pref)) filledRings.push(...shape.rings);
    }
    if (filledRings.length) {
      parts.push(landPaths(view, filledRings, 'none', '#ffffff', 0.5, 0.5, 2));
    }
    // ------------------
    // 都道府県境・海岸線は導出辺だけを描くため塗りの輪郭と
    // 完全に一致する。強調都道府県の境界は太い橙線にする。
    // ------------------
    let borderPath = '';
    let highlightBorderPath = '';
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
      // ------------------
      // サブピクセルの辺は描いても見えないため省く。
      // ------------------
      if (Math.hypot(x2 - x1, y2 - y1) < 1.2) continue;
      const d =
        `M${Math.round(x1)},${Math.round(y1)}` +
        `L${Math.round(x2)},${Math.round(y2)}`;
      if (
        highlight.has(segment.pref) ||
        (segment.otherPref !== null && highlight.has(segment.otherPref))
      ) {
        highlightBorderPath += d;
      } else {
        borderPath += d;
      }
    }
    if (borderPath) {
      parts.push(
        `<path d="${borderPath}" fill="none" stroke="#7d94ab" ` +
          'stroke-width="1.1" stroke-linecap="round"/>',
      );
    }
    if (highlightBorderPath) {
      parts.push(
        `<path d="${highlightBorderPath}" fill="none" stroke="#c75b12" ` +
          'stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>',
      );
    }
    // ------------------
    // 都道府県ラベル：近い順、間引き、全予約領域との衝突チェック
    // （山梨がスケールバー/凡例と衝突しないようにする）。
    // ------------------
    const placed: BBox[] = [...reserved];
    const prefCandidates = japanPrefectures()
      .map(pref => ({pref, px: project(view, pref.label[0], pref.label[1])}))
      .filter(
        ({pref}) =>
          Math.abs(pref.label[0] - lon) < 3.4 &&
          Math.abs(pref.label[1] - lat) < 2.8,
      )
      .sort(
        (a, b) =>
          Math.hypot(a.px[0] - mx, a.px[1] - my) -
          Math.hypot(b.px[0] - mx, b.px[1] - my),
      );
    let prefCount = 0;
    const placedPrefNames = new Set<string>();
    for (const {pref, px} of prefCandidates) {
      if (prefCount >= 8) break;
      const short = pref.name.replace(/[都府県]$/, '');
      const box: BBox = {
        x: px[0] - textEm(short) * 9 - 4,
        y: px[1] - 13,
        w: textEm(short) * 18 + 8,
        h: 26,
      };
      if (
        box.x < x + 6 ||
        box.y < y + 6 ||
        box.x + box.w > x + w - 6 ||
        box.y + box.h > y + h - 6
      )
        continue;
      if (Math.hypot(px[0] - mx, px[1] - my) < 52) continue;
      if (placed.some(p => overlaps(box, p))) continue;
      placed.push(box);
      placedPrefNames.add(short);
      prefCount++;
      parts.push(
        `<text x="${px[0].toFixed(1)}" y="${(px[1] + 6).toFixed(1)}" font-size="18" ` +
          'font-weight="bold" ' +
          'text-anchor="middle" fill="#2e3d4a" stroke="#ffffff" stroke-width="3.5" ' +
          `paint-order="stroke" stroke-linejoin="round">${escapeXml(short)}</text>`,
      );
    }
    // ------------------
    // 都市の点+ラベル、近い順、最大4件。
    // ------------------
    const cities = JP_CITIES.map(c => ({...c, px: project(view, c.lon, c.lat)}))
      .filter(c => Math.abs(c.lon - lon) < 3.4 && Math.abs(c.lat - lat) < 2.8)
      .sort(
        (a, b) =>
          Math.hypot(a.px[0] - mx, a.px[1] - my) -
          Math.hypot(b.px[0] - mx, b.px[1] - my),
      );
    let cityCount = 0;
    for (const city of cities) {
      if (cityCount >= 4) break;
      const [cx, cy] = city.px;
      const box: BBox = {
        x: cx - 6,
        y: cy - 12,
        w: textEm(city.name) * 17 + 22,
        h: 24,
      };
      if (
        box.x < x + 6 ||
        box.y < y + 6 ||
        box.x + box.w > x + w - 6 ||
        box.y + box.h > y + h - 6
      )
        continue;
      if (Math.hypot(cx - mx, cy - my) < 58) continue;
      if (placedPrefNames.has(city.name)) continue;
      if (placed.some(p => overlaps(box, p))) continue;
      placed.push(box);
      cityCount++;
      parts.push(
        `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="3.4" fill="#43586b" ` +
          'stroke="#ffffff" stroke-width="1.2"/>',
        `<text x="${(cx + 8).toFixed(1)}" y="${(cy + 6).toFixed(1)}" font-size="17" ` +
          'font-weight="bold" fill="#2e3d4a" stroke="#ffffff" stroke-width="3.5" ' +
          'paint-order="stroke" stroke-linejoin="round">' +
          `${escapeXml(city.name)}</text>`,
      );
    }
  } else {
    // ------------------
    // 海外地図は世界海岸線だけを描く。日本の都道府県形状を
    // 重ねると、簡略化の違う海岸線が二重になってずれて見える
    // ため、方向把握は概観図と発生地点ラベルで担う。
    // ------------------
    parts.push(landPaths(view, worldRings(), '#f7f4ea', '#7d94ab', 1.1));
  }
  parts.push(epicentreMarker(mx, my, 17));
  if (labelBox) {
    const anchorX = Math.min(Math.max(mx, labelBox.x), labelBox.x + labelBox.w);
    const anchorY = Math.min(Math.max(my, labelBox.y), labelBox.y + labelBox.h);
    parts.push(
      `<line x1="${mx.toFixed(1)}" y1="${my.toFixed(1)}" x2="${anchorX.toFixed(1)}" ` +
        `y2="${anchorY.toFixed(1)}" stroke="#c0392b" stroke-width="2.2"/>`,
      `<rect x="${labelBox.x.toFixed(1)}" y="${labelBox.y.toFixed(1)}" ` +
        `width="${labelBox.w}" height="${labelBox.h}" rx="9" fill="#ffffff" ` +
        'fill-opacity="0.94" stroke="#c0392b" stroke-width="1.6"/>',
      `<text x="${(labelBox.x + labelBox.w / 2).toFixed(1)}" ` +
        `y="${(labelBox.y + labelBox.h / 2 + labelFont * 0.36).toFixed(1)}" ` +
        `font-size="${labelFont}" font-weight="bold" text-anchor="middle" ` +
        `fill="#7b1d12">${escapeXml(labelText)}</text>`,
    );
  }
  parts.push('</g>');
  // ------------------
  // 枠+オーバーレイ（ラベルが読めるようクリップの外）。
  // ------------------
  const mapTitle = inJapan
    ? event.kind === 'quake' || event.kind === 'eew'
      ? '震源周辺'
      : '対象地域周辺'
    : '発生地点周辺';
  parts.push(
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="none" ` +
      'stroke="#33506e" stroke-width="1.5"/>',
    `<rect x="${x + 10}" y="${y + 10}" width="${textEm(mapTitle) * 18 + 24}" height="34" ` +
      'rx="7" fill="#ffffff" fill-opacity="0.88"/>',
    `<text x="${x + 22}" y="${y + 34}" font-size="18" font-weight="bold" fill="#33475c">` +
      `${mapTitle}</text>`,
    northArrow(x + w - 28, y + 30),
    bar.svg,
    overviewSvg(lat, lon, inJapan, view, overviewBox.x, overviewBox.y, ow, oh),
  );
  // ------------------
  // 地図枠下の凡例、実寸で。
  // ------------------
  parts.push(mapLegend(event, x, y + h + 12, w, highlight.size > 0, inJapan));
  return parts.join('');
}

/**
 * ------------------
 * 背景色に対してコントラスト比の高い文字色（濃色か白）を選ぶ。
 * ------------------
 */
export function textColorOn(hex: string): string {
  // ------------------
  // 不正な色文字列でも描画を落とさない。
  // ------------------
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return '#111111';
  const channel = (i: number) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const luminance =
    0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  const onBlack = (luminance + 0.05) / 0.05;
  const onWhite = 1.05 / (luminance + 0.05);
  return onBlack >= onWhite ? '#111111' : '#ffffff';
}
