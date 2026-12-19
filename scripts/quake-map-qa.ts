#!/usr/bin/env node
/**
 * ------------------------------------------------------------------
 * 震度分布図QA生成：全188細分区域の塗り確認シートと地域サンプル。
 *
 * 使い方: node scripts/quake-map-qa.ts [出力先ディレクトリ]
 * 既定の出力先は ./quake-map-qa-out。
 * 各区域を単独で赤く塗ったセルを区域名付きで並べ、塗り漏れ・
 * はみ出し・飛び地の不自然さを目視で全域確認できるようにする。
 * あわせて全国を区域ごとに色分けしたシートも出す（白抜け確認用）。
 * ------------------------------------------------------------------
 */
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {decodeRings} from '../packages/delivery/src/geo-data.ts';
import {JP_MUNICIPALITIES} from '../packages/delivery/src/municipality-data.ts';
import {JP_INTENSITY_REGIONS} from '../packages/delivery/src/region-data.ts';
import {
  municipalityRegions,
  renderQuakeDistributionSvg,
} from '../packages/delivery/src/quake-map.ts';
import {renderSvgPng} from '../packages/delivery/src/png.ts';

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(
    '使い方: node scripts/quake-map-qa.ts [出力先ディレクトリ]\n' +
      '既定の出力先は ./quake-map-qa-out です。全細分区域の塗り確認シートを生成します。',
  );
  process.exit(0);
}

const outDir = process.argv[2] ?? 'quake-map-qa-out';
mkdirSync(outDir, {recursive: true});

const assignments = municipalityRegions();
const shapes = JP_MUNICIPALITIES.map((m, i) => {
  const rings = decodeRings(m.rings);
  const pts = rings.flat();
  /*
   * ------------------
   * 空リングでInfinity bboxを作らない
   * ------------------
   */
  const bbox: [number, number, number, number] = pts.length
    ? [
        Math.min(...pts.map(p => p[0])),
        Math.min(...pts.map(p => p[1])),
        Math.max(...pts.map(p => p[0])),
        Math.max(...pts.map(p => p[1])),
      ]
    : [0, 0, 0, 0];
  return {...m, region: assignments[i]!.region, rings, bbox};
});

// ------------------
// 経緯度→セル内座標（緯度で経度を圧縮する簡易投影）。
// ------------------
function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function cellSvg(region: string, w: number, h: number): string {
  const target = shapes.filter(s => s.region === region);
  // ------------------
  // 飛び地（小笠原等）で全体が潰れないよう外れ値を除いた範囲を使う。
  // ------------------
  const boxes = target
    .map(s => s.bbox)
    .sort(
      (a, b) => (b[2] - b[0]) * (b[3] - b[1]) - (a[2] - a[0]) * (a[3] - a[1]),
    );
  const main = boxes.slice(0, Math.max(1, Math.ceil(boxes.length * 0.9)));
  let [minLon, minLat, maxLon, maxLat] = [
    Math.min(...main.map(b => b[0])),
    Math.min(...main.map(b => b[1])),
    Math.max(...main.map(b => b[2])),
    Math.max(...main.map(b => b[3])),
  ];
  const padLon = Math.max(0.15, (maxLon - minLon) * 0.35);
  const padLat = Math.max(0.12, (maxLat - minLat) * 0.35);
  minLon -= padLon;
  maxLon += padLon;
  minLat -= padLat;
  maxLat += padLat;
  const cosLat = Math.cos((((minLat + maxLat) / 2) * Math.PI) / 180);
  const scale = Math.min(
    w / ((maxLon - minLon) * cosLat),
    (h - 28) / (maxLat - minLat),
  );
  const ox = w / 2 - ((minLon + maxLon) / 2) * scale * cosLat;
  const oy = (h - 28) / 2 + ((minLat + maxLat) / 2) * scale;
  const path = (rings: [number, number][][]) =>
    rings
      .map(
        ring =>
          ring
            .map(
              ([lon, lat], i) =>
                `${i ? 'L' : 'M'}${(ox + lon * scale * cosLat).toFixed(1)},` +
                `${(oy - lat * scale).toFixed(1)}`,
            )
            .join('') + 'Z',
      )
      .join('');
  const inView = shapes.filter(
    s =>
      s.bbox[2] >= minLon &&
      s.bbox[0] <= maxLon &&
      s.bbox[3] >= minLat &&
      s.bbox[1] <= maxLat,
  );
  const parts = [
    `<rect width="${w}" height="${h}" fill="#a8c8e4"/>`,
    `<clipPath id="c-${escapeXml(region)}"><rect width="${w}" height="${h - 28}"/></clipPath>`,
    `<g clip-path="url(#c-${escapeXml(region)})">`,
  ];
  for (const s of inView) {
    if (s.region === region) continue;
    parts.push(
      `<path d="${path(s.rings)}" fill="#f5f3ea" ` +
        'stroke="#c3ccd4" stroke-width="0.5"/>',
    );
  }
  for (const s of target) {
    parts.push(
      `<path d="${path(s.rings)}" fill="#e5484d" ` +
        'stroke="#e5484d" stroke-width="1.2" stroke-linejoin="round"/>',
    );
  }
  parts.push(
    `</g><rect y="${h - 28}" width="${w}" height="28" fill="#10151c"/>`,
    `<text x="8" y="${h - 9}" font-size="16" font-weight="bold" ` +
      `fill="#ffffff">${escapeXml(region)}（${target.length}断片）</text>`,
  );
  return parts.join('');
}

async function writePng(name: string, svg: string, width: number) {
  writeFileSync(join(outDir, `${name}.svg`), svg);
  writeFileSync(join(outDir, `${name}.png`), await renderSvgPng(svg, {width}));
  console.log(name);
}

// ------------------
// 全188区域シート（24区域×8枚）。
// ------------------
const perSheet = 24,
  cols = 6,
  cellW = 400,
  cellH = 300;
for (let start = 0; start < JP_INTENSITY_REGIONS.length; start += perSheet) {
  const chunk = JP_INTENSITY_REGIONS.slice(start, start + perSheet);
  const rows = Math.ceil(chunk.length / cols);
  const cells = chunk.map(
    (region, i) =>
      `<g transform="translate(${(i % cols) * cellW},` +
      `${Math.floor(i / cols) * cellH})">${cellSvg(region, cellW, cellH)}</g>`,
  );
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" ' +
    `width="${cols * cellW}" height="${rows * cellH}" ` +
    `viewBox="0 0 ${cols * cellW} ${rows * cellH}" ` +
    "font-family=\"'Noto Sans CJK JP','Noto Sans JP',sans-serif\">" +
    cells.join('') +
    '</svg>';
  await writePng(
    `regions-sheet-${String(start / perSheet + 1).padStart(2, '0')}`,
    svg,
    cols * cellW,
  );
}

// ------------------
// 全国色分けシート（白抜け・未割り当ての目視確認）。
// ------------------
{
  const w = 1600,
    h = 1400;
  // ------------------
  // 北海道東方・択捉側まで含む全国範囲（カードのJP_BOXと揃える）。
  // ------------------
  const minLon = 122.5,
    maxLon = 150.5,
    minLat = 23.5,
    maxLat = 47.0;
  const cosLat = Math.cos((36 * Math.PI) / 180);
  const scale = Math.min(
    w / ((maxLon - minLon) * cosLat),
    h / (maxLat - minLat),
  );
  const ox = w / 2 - ((minLon + maxLon) / 2) * scale * cosLat;
  const oy = h / 2 + ((minLat + maxLat) / 2) * scale;
  const hue = (region: string | null) =>
    region === null
      ? '#ffffff'
      : `hsl(${(JP_INTENSITY_REGIONS.indexOf(region) * 47) % 360},65%,62%)`;
  const parts = [`<rect width="${w}" height="${h}" fill="#a8c8e4"/>`];
  for (const s of shapes) {
    const d = s.rings
      .map(
        ring =>
          ring
            .map(
              ([lon, lat], i) =>
                `${i ? 'L' : 'M'}${(ox + lon * scale * cosLat).toFixed(1)},` +
                `${(oy - lat * scale).toFixed(1)}`,
            )
            .join('') + 'Z',
      )
      .join('');
    parts.push(
      `<path d="${d}" fill="${hue(s.region)}" ` +
        'stroke="#ffffff" stroke-width="0.4"/>',
    );
  }
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" ` +
    `height="${h}" viewBox="0 0 ${w} ${h}">${parts.join('')}</svg>`;
  await writePng('regions-national', svg, w);
}

// ------------------
// 地域サンプル（区域発表のみの合成イベント）。
// ------------------
const samples: [string, string, number, number, [string, string][]][] = [
  [
    'dummy-gunma',
    '群馬県南部',
    36.4,
    139.0,
    [
      ['群馬県南部', '5+'],
      ['群馬県北部', '4'],
      ['栃木県南部', '4'],
      ['栃木県北部', '4'],
      ['埼玉県北部', '3'],
      ['埼玉県南部', '3'],
      ['東京都２３区', '3'],
      ['千葉県北西部', '2'],
      ['神奈川県東部', '2'],
      ['山梨県中・西部', '2'],
      ['長野県北部', '4'],
      ['長野県中部', '4'],
    ],
  ],
  [
    'sample-tohoku',
    '宮城県沖',
    38.3,
    141.7,
    [
      ['宮城県中部', '5+'],
      ['宮城県北部', '4'],
      ['宮城県南部', '4'],
      ['岩手県沿岸南部', '4'],
      ['山形県村山', '2'],
      ['福島県中通り', '3'],
      ['福島県浜通り', '4'],
      ['秋田県沿岸北部', '2'],
      ['青森県三八上北', '3'],
    ],
  ],
  [
    'sample-kyushu',
    '熊本県天草・芦北',
    32.4,
    130.2,
    [
      ['熊本県天草・芦北', '5+'],
      ['熊本県熊本', '5-'],
      ['熊本県球磨', '4'],
      ['鹿児島県薩摩', '3'],
      ['鹿児島県大隅', '2'],
      ['宮崎県南部平野部', '2'],
      ['長崎県南西部', '3'],
      ['福岡県福岡', '2'],
      ['佐賀県南部', '2'],
      ['大分県中部', '2'],
    ],
  ],
  [
    'sample-hokkaido',
    '十勝地方南部',
    42.2,
    143.2,
    [
      ['十勝地方南部', '5+'],
      ['十勝地方中部', '5-'],
      ['十勝地方北部', '4'],
      ['釧路地方中南部', '3'],
      ['日高地方中部', '3'],
      ['日高地方東部', '2'],
      ['石狩地方中部', '2'],
      ['空知地方南部', '2'],
    ],
  ],
  [
    'sample-chubu',
    '岐阜県美濃中西部',
    35.4,
    136.7,
    [
      ['岐阜県美濃中西部', '5+'],
      ['岐阜県飛騨', '3'],
      ['愛知県西部', '4'],
      ['愛知県東部', '3'],
      ['三重県北部', '4'],
      ['滋賀県北部', '3'],
      ['福井県嶺南', '2'],
      ['長野県南部', '2'],
    ],
  ],
  [
    'sample-okinawa',
    '沖縄本島近海',
    26.3,
    127.8,
    [
      ['沖縄県本島中南部', '5-'],
      ['沖縄県本島北部', '4'],
      ['沖縄県久米島', '3'],
      ['沖縄県宮古島', '2'],
      ['沖縄県石垣島', '2'],
      ['沖縄県西表島', '2'],
    ],
  ],
];
for (const [name, region, lat, lon, areas] of samples) {
  const svg = renderQuakeDistributionSvg(
    {
      kind: 'quake',
      title: `${region}で地震`,
      region,
      magnitude: 5.4,
      depthKm: 40,
      latitude: lat,
      longitude: lon,
      occurredAt: '2099-01-01T01:00:00Z',
      firstSeenAt: '2099-01-01T01:03:00Z',
      metadata: {
        tsunamiStatus: 'none',
        intensityPoints: areas.map(([addr, scale]) => ({
          pref: addr.slice(0, 3),
          addr,
          scale,
          isArea: true,
        })),
      },
    },
    {sourceName: '気象庁（再配信: P2P地震情報）', valueNote: '速報値'},
  );
  if (!svg) throw new Error(`サンプル生成に失敗しました: ${name}`);
  await writePng(name, svg, 1200);
  if (name === 'dummy-gunma') {
    writeFileSync(
      join(outDir, 'dummy-gunma-400.png'),
      await renderSvgPng(svg, {width: 400}),
    );
  }
}
console.log(`完了: ${JP_INTENSITY_REGIONS.length}区域のサンプルを生成しました`);
