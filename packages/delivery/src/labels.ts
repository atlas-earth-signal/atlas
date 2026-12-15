import type {Kind, Lifecycle, Severity} from '@atlas/core';

/**
 * ------------------------------------------------------------------
 * 種別・状態・重要度の表示ラベルと色。速報画像・Embed・配信文で
 * 共通に使う唯一の定義。
 * ------------------------------------------------------------------
 */

/**
 * ------------------
 * 速報画像を添付する種別。
 * ------------------
 */
export const FLASH_IMAGE_KINDS: readonly Kind[] = Object.freeze([
  'quake',
  'eew',
  'tsunami',
  'volcano',
  'evacuation',
]);

/**
 * ------------------
 * 種別が速報画像添付の対象か。未知種別はfalse。
 * ------------------
 */
export function shouldAttachFlashImage(kind: string): boolean {
  return (FLASH_IMAGE_KINDS as readonly string[]).includes(kind);
}

/**
 * ------------------
 * 34正規種別の日本語表示名。
 * ------------------
 */
export const KIND_LABELS: Record<Kind, string> = {
  quake: '地震',
  eew: '緊急地震速報',
  tsunami: '津波',
  warning: '警報・注意報',
  typhoon: '台風',
  flood: '洪水',
  sediment: '土砂災害',
  tornado: '竜巻',
  'record-rain': '記録的短時間大雨',
  'linear-rain': '線状降水帯',
  volcano: '火山',
  river: '河川',
  dam: 'ダム',
  heat: '熱中症',
  evacuation: '避難情報',
  'quake-advisory': '地震解説',
  'weather-info': '気象情報',
  'power-outage': '停電',
  'telecom-outage': '通信障害',
  tide: '潮位',
  lightning: '落雷',
  'fdma-report': '消防庁報告',
  'marine-warning': '海上警報',
  'marine-forecast': '海上予報',
  forecast: '天気予報',
  outlook: '天気概況',
  'road-closure': '道路規制',
  userquake: '地震感知情報',
  'hazard-risk': '災害リスク',
  'air-quality': '大気質',
  'traffic-anomaly': '交通異常',
  wave: '波浪',
  'global-alert': '海外警報',
  'tide-info': '潮位情報',
};

/**
 * ------------------
 * 種別の日本語表示名。未知種別はそのまま返す。
 * ------------------
 */
export function kindLabel(kind: string): string {
  // ------------------
  // "constructor" 等のプロトタイプ由来キーをラベルと誤認しない。
  // 未知種別はそのまま返す（呼び出し側でエスケープされる）。
  // ------------------
  return Object.hasOwn(KIND_LABELS, kind)
    ? (KIND_LABELS as Record<string, string>)[kind]!
    : kind;
}

/**
 * ------------------
 * 重要度色（16進文字列。Embed 数値色と同じパレット）。
 * ------------------
 */
export const SEVERITY_COLOR: Record<Severity, string> = {
  info: '#95a5a6',
  low: '#3498db',
  medium: '#f1c40f',
  high: '#e67e22',
  critical: '#e74c3c',
};

/**
 * ----------------------------------------------------------------
 * 読者向け状態語。内部ライフサイクル用語（新規/更新/復旧/失効）は
 * 読者には意味がなく、日本の警報で実際に使われる語は
 * 速報/続報/解除である。
 * ----------------------------------------------------------------
 */
export function statusLabel(transition: Lifecycle | undefined): string | null {
  switch (transition) {
    case 'new':
      return '速報';
    case 'updated':
      return '続報';
    case 'recovered':
      return '解除';
    case 'expired':
      return '終了';
    default:
      return null;
  }
}

/**
 * ----------------------------------------------------------------
 * 種別を踏まえた状態語。停電・通信のrecoveredは「解除」ではなく
 * 「復旧」と読者に伝える。
 * ----------------------------------------------------------------
 */
export function statusLabelFor(
  kind: string,
  transition: Lifecycle | undefined,
): string | null {
  if (
    transition === 'recovered' &&
    (kind === 'power-outage' || kind === 'telecom-outage')
  ) {
    return '復旧';
  }
  return statusLabel(transition);
}

/**
 * ------------------
 * 重要度色（Discord embed の数値色）。
 * ------------------
 */
export const SEVERITY_COLOR_NUM: Record<Severity, number> = {
  info: 0x95a5a6,
  low: 0x3498db,
  medium: 0xf1c40f,
  high: 0xe67e22,
  critical: 0xe74c3c,
};

/**
 * ------------------
 * 重要度ラベル（ダイジェスト文用）。
 * ------------------
 */
export const SEVERITY_LABEL_JA: Record<Severity, string> = {
  info: '情報',
  low: '低',
  medium: '中',
  high: '高',
  critical: '重大',
};

/**
 * ------------------
 * 遷移ラベル（配信文の接頭辞）。
 * ------------------
 */
export const TRANSITION_LABEL_JA: Record<string, string> = {
  new: '速報',
  updated: '続報',
  recovered: '解除',
  expired: '終了',
};

/**
 * ------------------
 * 遷移接頭辞（Embed タイトル用）。
 * ------------------
 */
export const TRANSITION_PREFIX_JA: Record<string, string> = {
  new: '\u3010\u901f\u5831\u3011',
  updated: '\u3010\u7d9a\u5831\u3011',
  recovered: '\u3010\u89e3\u9664\u3011',
  expired: '\u3010\u7d42\u4e86\u3011',
};

/**
 * ------------------------------------------------------------------
 * 重要度色の引き（不正な重要度でも描画を落とさない）。
 * 上流・DB 由来の値が型を裏切っても "undefined" を塗りに使わない。
 * ------------------------------------------------------------------
 */
export function severityColorOf(severity: string): string {
  return Object.hasOwn(SEVERITY_COLOR, severity)
    ? SEVERITY_COLOR[severity as Severity]
    : SEVERITY_COLOR.info;
}

/**
 * ------------------
 * 重要度のDiscord数値色。不正な重要度はinfo色へ落とす。
 * ------------------
 */
export function severityColorNumOf(severity: string): number {
  return Object.hasOwn(SEVERITY_COLOR_NUM, severity)
    ? SEVERITY_COLOR_NUM[severity as Severity]
    : SEVERITY_COLOR_NUM.info;
}

/**
 * ------------------
 * 重要度の日本語ラベル。不正な重要度はそのまま返す。
 * ------------------
 */
export function severityLabelOf(severity: string): string {
  return Object.hasOwn(SEVERITY_LABEL_JA, severity)
    ? SEVERITY_LABEL_JA[severity as Severity]
    : severity;
}

/**
 * ------------------
 * 遷移の読者向けラベル（速報/続報/解除/終了）。未知値はそのまま返す。
 * ------------------
 */
export function transitionLabelOf(transition: string): string {
  return Object.hasOwn(TRANSITION_LABEL_JA, transition)
    ? TRANSITION_LABEL_JA[transition]!
    : transition;
}

/**
 * ------------------
 * Embedタイトル用の遷移接頭辞（【速報】等）。未知値は空文字。
 * ------------------
 */
export function transitionPrefixOf(transition: string): string {
  return Object.hasOwn(TRANSITION_PREFIX_JA, transition)
    ? TRANSITION_PREFIX_JA[transition]!
    : '';
}
