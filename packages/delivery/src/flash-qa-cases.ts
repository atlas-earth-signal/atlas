import {KINDS, type Kind} from '@atlas/core';
import type {EventCardInput, EventCardOptions} from './image.ts';

/**
 * ------------------------------------------------------------------
 * 速報画像 QA のケースマトリクス（全正規種別 × 代表的バリアント）。
 * チェック本体は flash-qa.ts。scripts/flash-qa.ts がサンプル生成に、
 * flash-qa.test.ts / embed-qa.ts が CI ゲートとして使う。
 * ------------------------------------------------------------------
 */

export type FlashQaVariant =
  | 'normal'
  | 'long'
  | 'no-location'
  | 'overseas'
  | 'extreme'
  | 'missing'
  | 'hostile';

/**
 * ------------------
 * QAマトリクスの7バリアント（通常・長文・位置なし・海外・極端・欠落・敵対的）。
 * ------------------
 */
export const FLASH_QA_VARIANTS: readonly FlashQaVariant[] = [
  'normal',
  'long',
  'no-location',
  'overseas',
  'extreme',
  'missing',
  'hostile',
];

/**
 * ------------------
 * 速報画像QAの1ケース。idはサンプルファイル名の幹になる。
 * ------------------
 */
export interface FlashQaCase {
  /**
   * ------------------
   * 安定したid、サンプルファイルの幹でもある："<kind>--<variant>"。
   * ------------------
   */
  id: string;
  kind: Kind;
  variant: FlashQaVariant;
  event: EventCardInput;
  options: EventCardOptions;
}

const OCCURRED = '2026-12-12T05:05:00.000Z';
const ACTION = '周囲の状況を確認し、身の安全を確保してください。';
const OUTLOOK = '今後の情報に注意してください。';

/**
 * ------------------
 * 種別ごとの代表的な通常イベント（レンダラー中心のフィクスチャ）。
 * ------------------
 */
const BASE: Record<Kind, EventCardInput> = {
  quake: {
    kind: 'quake',
    title: '石川県能登地方で震度5強の地震',
    body: `震源は石川県能登地方、震源の深さは約10km、地震の規模はM5.9と推定されます。津波の心配はありません。${OUTLOOK}`,
    region: '石川県能登地方',
    severity: 'high',
    magnitude: 5.9,
    depthKm: 10,
    latitude: 37.5,
    longitude: 137.3,
    metadata: {maxScale: 50},
  },
  eew: {
    kind: 'eew',
    title: '緊急地震速報（警報）宮城県沖で強い揺れ',
    body: `宮城県で強い揺れが予想されます。落ち着いて${ACTION}`,
    region: '宮城県沖',
    severity: 'critical',
    magnitude: 7.1,
    depthKm: 40,
    latitude: 38.2,
    longitude: 142.7,
    metadata: {maxIntensity: '6弱'},
  },
  tsunami: {
    kind: 'tsunami',
    title: '津波警報 岩手県・宮城県の沿岸部',
    body: '予想される津波の高さは3mです。沿岸部や川沿いにいる人は、すぐに高台へ避難してください。津波は繰り返し押し寄せます。',
    region: '岩手県・宮城県',
    severity: 'critical',
    latitude: 38.5,
    longitude: 142.0,
    metadata: {tsunamiHeightM: 3},
  },
  warning: {
    kind: 'warning',
    title: '大雨警報（土砂災害）東京都多摩西部',
    body: `土砂災害の危険度が高まっています。${OUTLOOK}`,
    region: '東京都多摩西部',
    severity: 'medium',
    latitude: 35.7,
    longitude: 139.3,
  },
  typhoon: {
    kind: 'typhoon',
    title: '台風第21号 沖縄県宮古島地方に接近',
    body: '暴風や高波に厳重に警戒してください。今後、進路が変わる見込みです。',
    region: '沖縄県宮古島地方',
    severity: 'high',
    latitude: 24.8,
    longitude: 125.3,
  },
  flood: {
    kind: 'flood',
    title: '洪水警報 福岡県筑後川流域',
    body: '河川の水位が上昇しています。川に近づかないでください。',
    region: '福岡県筑後川流域',
    severity: 'high',
    latitude: 33.2,
    longitude: 130.5,
    metadata: {level: 4},
  },
  sediment: {
    kind: 'sediment',
    title: '土砂災害警戒情報 広島県広島市',
    body: '土砂災害の危険度が高まっています。避難してください。',
    region: '広島県広島市',
    severity: 'high',
    latitude: 34.4,
    longitude: 132.5,
    metadata: {level: 4},
  },
  tornado: {
    kind: 'tornado',
    title: '竜巻注意情報 茨城県南部',
    body: '竜巻などの激しい突風に注意してください。頑丈な建物へ移動してください。',
    region: '茨城県南部',
    severity: 'medium',
    latitude: 36.0,
    longitude: 140.1,
  },
  'record-rain': {
    kind: 'record-rain',
    title: '記録的短時間大雨情報 東京都多摩西部',
    body: '数年に一度の大雨となっています。身の安全を確保してください。',
    region: '東京都多摩西部',
    severity: 'critical',
    latitude: 35.7,
    longitude: 139.3,
  },
  'linear-rain': {
    kind: 'linear-rain',
    title: '線状降水帯 鹿児島県薩摩地方',
    body: '大雨災害発生の危険度が急激に高まっています。避難してください。',
    region: '鹿児島県薩摩地方',
    severity: 'high',
    latitude: 31.5,
    longitude: 130.6,
  },
  volcano: {
    kind: 'volcano',
    title: '噴火警報 鹿児島県桜島',
    body: '火口周辺に近づかないでください。今後の火山活動に注意してください。',
    region: '鹿児島県桜島',
    severity: 'high',
    latitude: 31.58,
    longitude: 130.66,
    metadata: {level: 3},
  },
  river: {
    kind: 'river',
    title: '氾濫注意情報 新潟県信濃川',
    body: '水位が上昇しています。川に近づかないでください。',
    region: '新潟県信濃川',
    severity: 'medium',
    latitude: 37.9,
    longitude: 139.0,
  },
  dam: {
    kind: 'dam',
    title: '放流通知 高知県早明浦ダム',
    body: '放流により下流の水位が上昇します。川に近づかないでください。',
    region: '高知県早明浦ダム',
    severity: 'medium',
    latitude: 33.75,
    longitude: 133.58,
  },
  heat: {
    kind: 'heat',
    title: '熱中症警戒アラート 東京都心',
    body: 'こまめな水分補給を心がけ、屋外での活動に注意してください。',
    region: '東京都心',
    severity: 'medium',
    latitude: 35.68,
    longitude: 139.69,
  },
  evacuation: {
    kind: 'evacuation',
    title: '避難指示（警戒レベル4）静岡県静岡市',
    body: '対象地区の方は直ちに指定避難所へ避難してください。夜間の移動は危険なため、周囲の状況を確認しながら行動してください。',
    region: '静岡県静岡市',
    severity: 'critical',
    latitude: 34.98,
    longitude: 138.38,
    metadata: {level: 4, totalHouseholds: 12345, totalPeople: 29876},
  },
  'quake-advisory': {
    kind: 'quake-advisory',
    title: '地震解説情報（石川県能登地方）',
    body: '今後1週間程度は最大震度5強程度の地震に注意してください。',
    region: '石川県能登地方',
    severity: 'low',
    magnitude: 5.9,
    depthKm: 10,
    latitude: 37.5,
    longitude: 137.3,
  },
  'weather-info': {
    kind: 'weather-info',
    title: '大雨に関する気象情報 東北地方',
    body: `前線の影響で大雨となる見込みです。${OUTLOOK}`,
    region: '東北地方',
    severity: 'low',
    latitude: 38.0,
    longitude: 140.8,
  },
  'power-outage': {
    kind: 'power-outage',
    title: '停電情報 千葉県千葉市',
    body: '復旧の見込みは未定です。今後の情報に注意してください。',
    region: '千葉県千葉市',
    severity: 'medium',
    latitude: 35.6,
    longitude: 140.1,
    metadata: {households: 12500},
  },
  'telecom-outage': {
    kind: 'telecom-outage',
    title: '通信障害 北海道札幌市',
    body: '一部の地域で通信サービスが利用しづらい状況です。今後の情報に注意してください。',
    region: '北海道札幌市',
    severity: 'medium',
    latitude: 43.06,
    longitude: 141.35,
  },
  tide: {
    kind: 'tide',
    title: '高潮注意報 愛知県名古屋港',
    body: '高潮に注意してください。海岸に近づかないでください。',
    region: '愛知県名古屋港',
    severity: 'medium',
    latitude: 35.08,
    longitude: 136.88,
  },
  lightning: {
    kind: 'lightning',
    title: '雷注意報 大阪府大阪市',
    body: '落雷に注意してください。屋外では頑丈な建物へ移動してください。',
    region: '大阪府大阪市',
    severity: 'medium',
    latitude: 34.69,
    longitude: 135.5,
    metadata: {level: 2},
  },
  'fdma-report': {
    kind: 'fdma-report',
    title: '消防庁報告（第12報）',
    body: '被害状況を取りまとめています。今後の情報に注意してください。',
    region: '全国',
    severity: 'info',
    latitude: 35.68,
    longitude: 139.69,
  },
  'marine-warning': {
    kind: 'marine-warning',
    title: '海上暴風警報 三陸沖',
    body: '船舶は暴風に警戒してください。',
    region: '三陸沖',
    severity: 'medium',
    latitude: 39.5,
    longitude: 142.5,
  },
  'marine-forecast': {
    kind: 'marine-forecast',
    title: '海上予報 日本海中部',
    body: '波が高くなる見込みです。船舶は注意してください。',
    region: '日本海中部',
    severity: 'low',
    latitude: 38.5,
    longitude: 137.5,
  },
  forecast: {
    kind: 'forecast',
    title: '天気予報 東京都',
    body: '明日は晴れる見込みです。',
    region: '東京都',
    severity: 'info',
    latitude: 35.68,
    longitude: 139.69,
  },
  outlook: {
    kind: 'outlook',
    title: '天気概況 関東地方',
    body: '高気圧に覆われて晴れる見込みです。',
    region: '関東地方',
    severity: 'info',
    latitude: 35.9,
    longitude: 139.8,
  },
  'road-closure': {
    kind: 'road-closure',
    title: '国道230号 通行止め 北海道札幌市',
    body: '迂回路を利用してください。復旧の見込みは未定です。',
    region: '北海道札幌市',
    severity: 'low',
    latitude: 43.06,
    longitude: 141.35,
  },
  userquake: {
    kind: 'userquake',
    title: '地震感知情報 神奈川県横浜市',
    body: `揺れを感じたという情報が寄せられています。${OUTLOOK}`,
    region: '神奈川県横浜市',
    severity: 'medium',
    latitude: 35.44,
    longitude: 139.64,
    metadata: {maxScale: 30},
  },
  'hazard-risk': {
    kind: 'hazard-risk',
    title: '災害リスク 熊本県熊本市',
    body: '大雨による災害の危険度が高まっています。避難してください。',
    region: '熊本県熊本市',
    severity: 'high',
    latitude: 32.8,
    longitude: 130.7,
    metadata: {level: 4},
  },
  'air-quality': {
    kind: 'air-quality',
    title: '大気質情報 埼玉県さいたま市',
    body: 'PM2.5の濃度が高くなっています。屋外での長時間の活動に注意してください。',
    region: '埼玉県さいたま市',
    severity: 'medium',
    latitude: 35.86,
    longitude: 139.65,
  },
  'traffic-anomaly': {
    kind: 'traffic-anomaly',
    title: '交通異常 愛知県名古屋市',
    body: '渋滞が発生しています。今後の情報に注意してください。',
    region: '愛知県名古屋市',
    severity: 'low',
    latitude: 35.18,
    longitude: 136.91,
  },
  wave: {
    kind: 'wave',
    title: '波浪警報 千葉県銚子沖',
    body: '高波に警戒してください。海岸に近づかないでください。',
    region: '千葉県銚子沖',
    severity: 'medium',
    latitude: 35.7,
    longitude: 141.0,
  },
  'global-alert': {
    kind: 'global-alert',
    title: '海外警報 スマトラ島南部でM6.5',
    body: '現地の情報に注意してください。',
    region: 'スマトラ島南部',
    severity: 'high',
    magnitude: 6.5,
    latitude: -2.52,
    longitude: 102.31,
    metadata: {mmi: 6.1},
  },
  'tide-info': {
    kind: 'tide-info',
    title: '潮位情報 神奈川県横須賀港',
    body: '潮位の変化に注意してください。',
    region: '神奈川県横須賀港',
    severity: 'low',
    latitude: 35.28,
    longitude: 139.67,
  },
};

const OVERSEAS: {region: string; latitude: number; longitude: number}[] = [
  {region: 'スマトラ島南部', latitude: -2.52, longitude: 102.31},
  {region: 'チリ中部沿岸', latitude: -33.4, longitude: -71.6},
  {region: 'アラスカ州南部', latitude: 61.2, longitude: -149.9},
  {region: 'トルコ東部', latitude: 38.6, longitude: 39.2},
  {region: 'ニュージーランド南島', latitude: -43.6, longitude: 172.7},
  {region: 'フィリピン・ミンダナオ島', latitude: 7.1, longitude: 126.4},
  {region: 'ハワイ島', latitude: 19.6, longitude: -155.5},
  {region: 'アイスランド南部', latitude: 63.9, longitude: -19.6},
];

const LONG_REGION =
  '東京都多摩西部・埼玉県秩父地方・神奈川県西部・山梨県東部・静岡県東部';
const LONG_BODY =
  '対象地域では災害発生の危険度が非常に高まっています。' +
  '周囲の状況を確認し、危険な場所から離れて、直ちに安全な場所へ避難してください。' +
  '夜間の移動は危険なため、明るいうちに行動し、周囲の人にも声をかけてください。' +
  '今後も状況が悪化する見込みです。最新の情報に注意してください。';

function variantCase(
  kind: Kind,
  variant: FlashQaVariant,
  index: number,
): FlashQaCase {
  const base = BASE[kind];
  const event: EventCardInput = {
    ...base,
    occurredAt: OCCURRED,
    metadata: {...(base.metadata ?? {})},
  };
  const options: EventCardOptions = {
    transition: 'new',
    sourceName: '気象庁',
    attribution: '出典: 気象庁',
  };
  switch (variant) {
    case 'normal':
      break;
    case 'long':
      event.title = `${base.title}（対象範囲は広範囲にわたり、複数の市区町村で影響が確認されています）`;
      event.body = LONG_BODY;
      event.region = LONG_REGION;
      options.transition = 'updated';
      options.sourceName = '非常に長い名称の情報提供機関（公式発表）';
      options.attribution =
        '出典: 非常に長い名称の情報提供機関が公表した公式資料に基づき作成（転載・再配布の条件は提供元の規約に従います）';
      break;
    case 'no-location':
      event.region = null;
      event.latitude = null;
      event.longitude = null;
      options.transition = 'recovered';
      break;
    case 'overseas': {
      const place = OVERSEAS[index % OVERSEAS.length]!;
      event.region = place.region;
      event.latitude = place.latitude;
      event.longitude = place.longitude;
      if (kind === 'quake' || kind === 'eew' || kind === 'global-alert') {
        event.magnitude = 6.5;
        event.depthKm = 33;
        event.metadata = {mmi: 6.1};
      }
      break;
    }
    case 'extreme':
      // ------------------
      // 有限だが馬鹿げた値：上流データが間違っていてもレイアウトが
      // 壊れてはならない。極近く/日付変更線近くの座標で
      // 地図投影の境界を試す。
      // ------------------
      event.magnitude = 999.9;
      event.depthKm = 9999;
      event.latitude = 89.9;
      event.longitude = 179.9;
      event.occurredAt = '9999-12-31T15:00:00.000Z';
      event.metadata = {
        maxScale: 70,
        level: 99,
        households: 999_999_999_999,
        totalHouseholds: 123_456_789,
        totalPeople: 987_654_321,
        tsunamiHeightM: 999,
        mmi: 99.9,
      };
      options.transition = 'updated';
      break;
    case 'missing':
      // ------------------
      // 欠損・不正値：空文字列、null、NaN/Infinity、不正な日付、
      // 負の件数。プレースホルダー様のものが描画されてはならない。
      // ------------------
      event.title = '';
      event.body = null;
      event.region = null;
      event.severity = 'info';
      event.magnitude = Number.NaN;
      event.depthKm = Number.POSITIVE_INFINITY;
      event.latitude = Number.NaN;
      event.longitude = null;
      event.occurredAt = 'not-a-date';
      event.metadata = {
        maxScale: '不明',
        level: Number.NaN,
        households: -5,
        tsunamiHeightM: -3,
        mmi: -1,
      };
      options.transition = 'expired';
      options.sourceName = null;
      options.attribution = null;
      break;
    case 'hostile':
      // ------------------
      // 絵文字・HTML様文字列・制御文字・双方向制御・孤立サロゲート。
      // ------------------
      event.title = `🚨<script>alert("x")</script> & '引用' 👨‍👩‍👧‍👦 ${base.title}\u0001\u202Eevil\uD800`;
      event.body =
        '🌊<b>避難</b>してください &amp; 身の安全を確保してください。\u0007今後の情報に注意してください。';
      event.region = '🚨<東京都>\n多摩\t西部\u202E';
      options.attribution = '出典: <機関> & "公式"\u0001';
      break;
    default:
      // ------------------
      // 型上到達しない。未知バリアントは通常ケースのまま返す。
      // ------------------
      break;
  }
  return {id: `${kind}--${variant}`, kind, variant, event, options};
}

/**
 * ------------------
 * 全マトリクス：34種別 × 7バリアント = 238ケース。
 * ------------------
 */
export function flashQaCases(): FlashQaCase[] {
  const cases: FlashQaCase[] = [];
  KINDS.forEach((kind, i) => {
    for (const variant of FLASH_QA_VARIANTS) {
      cases.push(variantCase(kind, variant, i));
    }
  });
  return cases;
}
