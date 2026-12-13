import type {EventInput, Kind} from '@atlas/core';
import {
  BoundedCache,
  capText,
  decodeHtmlEntities,
  latitudeOrNull,
  longitudeOrNull,
  numInRange,
  obj,
} from './shared.ts';

/**
 * ------------------------------------------------------------------
 * JMA 電文詳細 XML（各 Atom エントリがリンクする文書）。
 *
 * Atom の内容はごく僅かで、一部種別では1文が加わる程度である。
 * forecast / outlook / marine / 天気概況のエントリには本文が
 * 全くないため、そのカードはほぼ空だった。詳細文書はフィードと
 * 同じ公開の開発者向け XML 配布（docs/data-sources.md: 出典表示
 * 付き PDL 1.0）で、節度を持って取得する。カードに必要な種別
 * のみ、1ポーリングあたり新規文書は最大 JMA_DETAIL_MAX_PER_POLL 件
 * （優先種別が先）、同時実行数に上限を設け、電文 URL でキャッシュ
 * する（文書は不変）ため、定常状態のポーリングでは変更された
 * 電文だけを取得する。生ペイロードに保持するのは以下の構造化
 * サマリのみで、XML 全文ではない。
 * ------------------------------------------------------------------
 */
export const JMA_DETAIL_MAX_PER_POLL = 80;
/** ------- 気象庁詳細XMLの同時取得数。提供元へ負荷をかけすぎない上限。 ----------- */
export const JMA_DETAIL_CONCURRENCY = 4;
const JMA_DETAIL_CACHE_MAX = 4000;

/** ------- 詳細取得の価値がある種別。優先度が高い順。 ----------- */
export const JMA_DETAIL_KIND_PRIORITY: Readonly<Partial<Record<Kind, number>>> =
  Object.freeze({
    volcano: 0,
    warning: 0,
    'marine-warning': 0,
    sediment: 0,
    flood: 0,
    tornado: 0,
    'record-rain': 0,
    'linear-rain': 0,
    typhoon: 0,
    'weather-info': 1,
    'quake-advisory': 1,
    'tide-info': 1,
    forecast: 2,
    outlook: 2,
    'marine-forecast': 2,
  });

/** ------- 気象庁詳細XMLから読めた項目。ない項目は null のままにする。 ----------- */
export interface JmaDetail {
  /** ------- 見出し文（その後の文）。存在する場合。 ----------- */
  headlineText: string | null;
  /** ------- 長文の本文（気象情報・天気概況）。空白を正規化済み。 ----------- */
  bodyText: string | null;
  /** ------- 有効な現象名（例: ["雷注意報"] / ["海上強風警報"]）。 ----------- */
  phenomena: string[];
  /** ------- 現象が適用される地域。 ----------- */
  areas: string[];
  /** ------- 天気サマリ値を順に並べたもの（例: ["晴れ","くもり"]）。 ----------- */
  weather: string[];
  wind: string | null;
  wave: string | null;
  tempMin: number | null;
  tempMax: number | null;
  /** ------- 文から解析した噴火警戒レベルと公式ラベル。 ----------- */
  volcanoLevel: number | null;
  volcanoLevelLabel: string | null;
  volcanoName: string | null;
  latitude: number | null;
  longitude: number | null;
}

// ------- 電文 URL は不変だがフィードの窓は進むため、LRU で上限を保つ。 -----------
const detailCache = new BoundedCache<JmaDetail>(JMA_DETAIL_CACHE_MAX);

/** ------- 詳細XMLの解析結果キャッシュを読む。なければ undefined。 ----------- */
export function jmaDetailCacheGet(url: string): JmaDetail | undefined {
  return detailCache.get(url);
}

/** ------- 詳細XMLの解析結果をキャッシュする（上限付きで古い順に捨てる）。 ----------- */
export function jmaDetailCacheSet(url: string, detail: JmaDetail): void {
  detailCache.set(url, detail);
}

function decodeXml(text: string): string {
  return decodeHtmlEntities(text.replace(/<!\[CDATA\[|\]\]>/g, ''));
}

function tagTexts(xml: string, tag: string): string[] {
  const out: string[] = [];
  for (const m of xml.matchAll(
    new RegExp(
      `<(?:\\w+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${tag}>`,
      'g',
    ),
  )) {
    const text = decodeXml(m[1]!)
      .replace(/<[^>]+>/g, '')
      .trim();
    if (text) out.push(text);
  }
  return out;
}

function section(xml: string, tag: string): string {
  const m = xml.match(
    new RegExp(
      `<(?:\\w+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${tag}>`,
    ),
  );
  return m?.[1] ?? '';
}

/** ------- JMA 座標 "+3047.58+13018.32+704/" = 度 + 分/100。 ----------- */
export function parseJmaCoordinate(
  raw: string | null,
): {latitude: number; longitude: number} | null {
  if (!raw) return null;
  const m = raw.match(/^([+-])(\d{2})(\d{2}\.\d+)([+-])(\d{3})(\d{2}\.\d+)/);
  if (!m) return null;
  const latitude = (Number(m[2]) + Number(m[3]) / 60) * (m[1] === '-' ? -1 : 1);
  const longitude =
    (Number(m[5]) + Number(m[6]) / 60) * (m[4] === '-' ? -1 : 1);
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return {latitude, longitude};
}

/**
 * ------------------------------------------------------------------
 * 海上 Wind/Wave 要素には予報の段落全体が入ることがある。
 * カードの行に載せるのは短い値だけである。
 * ------------------------------------------------------------------
 */
function shortOrNull(text: string | undefined): string | null {
  if (!text) return null;
  const clean = text.replace(/[　\s]+/g, ' ').trim();
  return clean.length <= 60 ? clean : null;
}

const INACTIVE_KIND = /^(なし|発表なし|警報・注意報は発表されていません)$/;

/** ------- 気象庁詳細XMLを解析する。現象名らしい項目だけを拾う。 ----------- */
export function parseJmaDetail(xml: string): JmaDetail {
  const headline = section(xml, 'Headline');
  const headlineText = tagTexts(headline, 'Text')[0]
    ? capText(tagTexts(headline, 'Text')[0]!, 900)
    : null;
  // ------------------------------------------------------------------
  // 本文。見出しの外にある最長の <Text>（気象情報の
  // ［気象概況］［防災事項］…、天気概況）。短いラベル文はノイズ。
  // ------------------------------------------------------------------
  const bodyTexts = tagTexts(xml, 'Text')
    .slice(0, 200)
    .filter(t => t !== headlineText && t.length >= 30)
    .sort((a, b) => b.length - a.length);
  const bodyText = bodyTexts[0]
    ? bodyTexts[0]
        .replace(/[　\s]+/g, ' ')
        .trim()
        .slice(0, 900)
    : null;

  // ----------------------------------------------------------------
  // Item > Kind > Name と Areas > Area > Name の組。予報項目は
  // 時間帯（今夜/明日）にも Kind/Name を使うため、現象らしく見える
  // 名前（…警報/注意報/予報/情報、または既知の名詞）だけを数え、
  // 時間帯の名前は明示的に除外する。
  // ----------------------------------------------------------------
  const phenomena: string[] = [];
  const areas: string[] = [];
  for (const item of xml.matchAll(
    /<(?:\w+:)?Item>([\s\S]*?)<\/(?:\w+:)?Item>/g,
  )) {
    const block = item[1]!;
    const kindBlock = section(block, 'Kind');
    const name = tagTexts(kindBlock, 'Name')[0];
    if (!name || INACTIVE_KIND.test(name)) continue;
    if (
      !/(警報|注意報|予報|情報|降灰|噴石|火砕流|溶岩|泥流|洪水|土砂|竜巻|高潮|波浪|強風|濃霧|着氷|着雪|雷|大雨|大雪|暴風|乾燥|低温|霜|なだれ|融雪|濃霧)/.test(
        name,
      )
    ) {
      continue;
    }
    if (!phenomena.includes(name) && phenomena.length < 32) {
      phenomena.push(capText(name, 100));
    }
    for (const area of tagTexts(section(block, 'Areas'), 'Name').slice(
      0,
      100,
    )) {
      if (!areas.includes(area) && areas.length < 64)
        areas.push(capText(area, 100));
    }
  }

  // ---------------------------------------------------------------
  // 早期注意情報。PossibilityRankOfWarning の条件は、予想される
  // ものがなければ「値なし」、そうでなければ [中]/[高] のようなランク。
  // ---------------------------------------------------------------
  const possibility = new Map<string, string>();
  for (const m of xml.matchAll(
    /PossibilityRankOfWarning[^>]*type="([^"]+)"[^>]*condition="([^"]+)"/g,
  )) {
    if (m[2] !== '値なし' && !possibility.has(m[1]!)) {
      possibility.set(m[1]!, m[2]!);
    }
  }
  const weather: string[] = [];
  for (const w of tagTexts(xml, 'Weather')) {
    if (!weather.includes(w)) weather.push(w);
    if (weather.length >= 4) break;
  }
  const temps = tagTexts(xml, 'Temperature')
    .slice(0, 100)
    .map(t => numInRange(Number(t), -60, 60))
    .filter((n): n is number => n !== null);

  const allText = `${headlineText ?? ''} ${bodyText ?? ''}`;
  const levelMatch = allText.match(
    /噴火警戒レベル\s*([０-９0-9])\s*[（(]([^）)]+)[）)]/,
  );
  const volcanoLevelRaw = levelMatch
    ? Number(
        levelMatch[1]!.replace(/[０-９]/g, c =>
          String('０１２３４５６７８９'.indexOf(c)),
        ),
      )
    : null;
  const volcanoLevel =
    volcanoLevelRaw !== null && volcanoLevelRaw >= 1 && volcanoLevelRaw <= 5
      ? volcanoLevelRaw
      : null;
  const titleText = tagTexts(xml, 'Title').join(' ');
  const volcanoName = titleText.match(/火山名[　\s]+(\S+?)[　\s]/)?.[1] ?? null;
  const coord = parseJmaCoordinate(tagTexts(xml, 'Coordinate')[0] ?? null);

  return {
    headlineText,
    bodyText,
    phenomena: (phenomena.length
      ? phenomena
      : [...possibility.entries()].map(([t, c]) => `${t}${c}`)
    ).slice(0, 8),
    areas: areas.slice(0, 12),
    weather,
    wind: shortOrNull(tagTexts(xml, 'Wind')[0]),
    wave: shortOrNull(tagTexts(xml, 'Wave')[0]),
    tempMin: temps.length ? Math.min(...temps) : null,
    tempMax: temps.length ? Math.max(...temps) : null,
    volcanoLevel,
    volcanoLevelLabel: levelMatch?.[2] ?? null,
    volcanoName,
    latitude: coord?.latitude ?? null,
    longitude: coord?.longitude ?? null,
  };
}

/**
 * ------------------------------------------------------------------
 * 詳細サマリをフィードイベントへ統合する。まず構造化された本文行
 * （速報補足の事実文が存在するように）、次に見出し／本文テキスト。
 * 値を捏造することは決してなく、ないフィールドはないままにする。
 * ------------------------------------------------------------------
 */
export function applyJmaDetail(
  event: EventInput,
  detail: JmaDetail,
): EventInput {
  const lines: string[] = [];
  if (detail.phenomena.length) {
    const label =
      event.kind === 'volcano'
        ? '発表内容'
        : event.kind.includes('marine')
          ? '海上警報・予報'
          : '発表中';
    lines.push(
      `${label}：${detail.phenomena.join('・')}` +
        (detail.areas.length
          ? `（${detail.areas.slice(0, 6).join('、')}` +
            `${detail.areas.length > 6 ? 'ほか' : ''}）`
          : ''),
    );
  }
  if (
    detail.weather.length &&
    (event.kind === 'forecast' ||
      event.kind === 'outlook' ||
      event.kind === 'marine-forecast')
  ) {
    lines.push(
      `天気：${detail.weather.join(' → ')}` +
        (detail.tempMin !== null && detail.tempMax !== null
          ? `。気温は${detail.tempMin}度から${detail.tempMax}度です。`
          : '。'),
    );
  }
  if (detail.wind) lines.push(`風：${detail.wind}`);
  if (detail.wave) lines.push(`波：${detail.wave}`);
  if (
    detail.volcanoLevel !== null &&
    !(detail.headlineText ?? '').includes('噴火警戒レベル')
  ) {
    lines.push(
      `噴火警戒レベル${detail.volcanoLevel}` +
        (detail.volcanoLevelLabel ? `（${detail.volcanoLevelLabel}）` : '') +
        'です。',
    );
  }
  if (
    event.kind === 'outlook' &&
    !detail.phenomena.length &&
    !detail.weather.length &&
    !detail.bodyText
  ) {
    lines.push('対象期間に警報級の可能性は発表されていません。');
  }
  const text = detail.bodyText ?? detail.headlineText;
  if (text && !(event.body ?? '').includes(text.slice(0, 40))) {
    lines.push(text);
  } else if (event.body) {
    lines.push(event.body);
  }
  const metadata: Record<string, unknown> = {
    ...(event.metadata ?? {}),
    detail: true,
    ...(detail.phenomena.length ? {phenomena: detail.phenomena} : {}),
    ...(detail.areas.length ? {detailAreas: detail.areas} : {}),
    ...(detail.weather.length ? {weather: detail.weather} : {}),
    ...(detail.tempMin !== null ? {tempMin: detail.tempMin} : {}),
    ...(detail.tempMax !== null ? {tempMax: detail.tempMax} : {}),
    ...(detail.volcanoLevel !== null
      ? {
          level: detail.volcanoLevel,
          volcanoLevelLabel: detail.volcanoLevelLabel,
        }
      : {}),
  };
  return {
    ...event,
    body: lines.filter(Boolean).join('\n') || event.body || null,
    region:
      event.region ??
      detail.volcanoName ??
      (detail.areas.length ? detail.areas.slice(0, 3).join('、') : null),
    latitude: event.latitude ?? detail.latitude,
    longitude: event.longitude ?? detail.longitude,
    metadata,
  };
}

/**
 * ------------------------------------------------------------------
 * 生ペイロードに埋め込まれた詳細サマリ（再処理経路）を検証する。
 * 形が崩れていれば null を返し、見出しのみのイベントに落とす
 * （型の合わない値で applyJmaDetail が例外を投げない）。
 * ------------------------------------------------------------------
 */
export function validateJmaDetail(value: unknown): JmaDetail | null {
  const d = obj(value);
  const textOrNull = (v: unknown, max: number): string | null =>
    typeof v === 'string' && v.trim() ? capText(v, max) : null;
  const stringList = (v: unknown, maxItems: number): string[] =>
    Array.isArray(v)
      ? v
          .filter((item): item is string => typeof item === 'string')
          .slice(0, maxItems)
          .map(item => capText(item, 100))
      : [];
  if (!('phenomena' in d) && !('headlineText' in d) && !('bodyText' in d)) {
    return null;
  }
  return {
    headlineText: textOrNull(d.headlineText, 900),
    bodyText: textOrNull(d.bodyText, 900),
    phenomena: stringList(d.phenomena, 8),
    areas: stringList(d.areas, 12),
    weather: stringList(d.weather, 4),
    wind: textOrNull(d.wind, 60),
    wave: textOrNull(d.wave, 60),
    tempMin: numInRange(
      typeof d.tempMin === 'number' ? d.tempMin : null,
      -60,
      60,
    ),
    tempMax: numInRange(
      typeof d.tempMax === 'number' ? d.tempMax : null,
      -60,
      60,
    ),
    volcanoLevel: numInRange(
      typeof d.volcanoLevel === 'number' ? d.volcanoLevel : null,
      1,
      5,
    ),
    volcanoLevelLabel: textOrNull(d.volcanoLevelLabel, 100),
    volcanoName: textOrNull(d.volcanoName, 100),
    latitude: latitudeOrNull(
      typeof d.latitude === 'number' ? d.latitude : null,
    ),
    longitude: longitudeOrNull(
      typeof d.longitude === 'number' ? d.longitude : null,
    ),
  };
}
