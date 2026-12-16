/* ==============================
   コンソール共通（純粋ヘルパー）
   ============================== */
/* ------------------
   Reactに依存しない定数・ラベル・整形・応答検証だけを置く。
   Node.jsのテストランナーは.tsx（JSX）を読めないため、
   テスト対象の純粋処理はこちらへ分離し、フックと部品は
   common.tsxに残す。
   ------------------ */

/**
 * ------------------
 * 管理者トークンをsessionStorageへ置くキー。全画面で共有する。
 * ------------------
 */
export const TOKEN_KEY = 'atlas-admin-token';

/**
 * ------------------
 * 重要度の全段階（情報から重大まで、弱い順）。
 * ------------------
 */
export const SEVERITIES = [
  'info',
  'low',
  'medium',
  'high',
  'critical',
] as const;

/**
 * ------------------
 * 重要度の日本語表示。
 * ------------------
 */
export const SEVERITY_LABEL: Record<string, string> = {
  info: '情報',
  low: '低',
  medium: '中',
  high: '高',
  critical: '重大',
};

/**
 * ------------------
 * イベント状態の日本語表示（有効・復旧／解除・失効）。
 * ------------------
 */
export const STATUS_LABEL: Record<string, string> = {
  active: '有効',
  resolved: '復旧・解除',
  expired: '失効',
};

/**
 * ------------------
 * 報告値の確定度（coreのReviewStatusを反映）。
 * ------------------
 */
export const REVIEW_STATUS_LABEL: Record<string, string> = {
  preliminary: '速報値',
  reviewed: '精査値',
  final: '最終報',
};

/* ------------------
   ラベル辞書の安全な参照。"constructor" 等の未知キーで
   Object.prototype のメンバーをラベルとして返さない。
   ------------------ */
/**
 * ------------------
 * ラベル辞書を安全に引く。未知キーではundefinedを返し、原型のメンバーを出さない。
 * ------------------
 */
export function labelOf(
  dict: Record<string, string>,
  key: string | null | undefined,
): string | undefined {
  return key && Object.hasOwn(dict, key) ? dict[key] : undefined;
}

/**
 * ------------------
 * "M4.9 (mb)・精査値" 形式のマグニチュード文字列。無い場合はnull。
 * ------------------
 */
export function magnitudeText(e: {
  magnitude?: number | null;
  magnitudeType?: string | null;
  reviewStatus?: string | null;
}): string | null {
  if (typeof e.magnitude !== 'number' || !Number.isFinite(e.magnitude)) {
    return null;
  }
  const type = e.magnitudeType ? ` (${e.magnitudeType})` : '';
  const status = labelOf(REVIEW_STATUS_LABEL, e.reviewStatus);
  return `M${e.magnitude}${type}${status ? `・${status}` : ''}`;
}

/* ------------------
   API応答の最小限の形検証。サーバー側の変更やプロキシの
   エラーページで items が無い応答を受けても画面を落とさない。
   ------------------ */
/**
 * ------------------
 * 値が素のオブジェクトか。API応答の形検証に使う。
 * ------------------
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * ------------------
 * API応答からitems配列を取り出す。形が壊れていれば空配列にする。
 * ------------------
 */
export function itemsOf<T>(value: unknown): T[] {
  return isRecord(value) && Array.isArray(value.items)
    ? (value.items as T[])
    : [];
}

/**
 * ------------------
 * API応答からtotalを取り出す。不正な値なら代替値を使う。
 * ------------------
 */
export function totalOf(value: unknown, fallback: number): number {
  return isRecord(value) &&
    typeof value.total === 'number' &&
    Number.isFinite(value.total) &&
    value.total >= 0
    ? value.total
    : fallback;
}

/**
 * ------------------
 * 正規のイベント種別（@atlas/coreのKINDSを反映。コンソールは疎結合を維持）。
 * ------------------
 */
export const KINDS = [
  'quake',
  'eew',
  'tsunami',
  'warning',
  'typhoon',
  'flood',
  'sediment',
  'tornado',
  'record-rain',
  'linear-rain',
  'volcano',
  'river',
  'dam',
  'heat',
  'evacuation',
  'quake-advisory',
  'weather-info',
  'power-outage',
  'telecom-outage',
  'tide',
  'lightning',
  'fdma-report',
  'marine-warning',
  'marine-forecast',
  'forecast',
  'outlook',
  'road-closure',
  'userquake',
  'hazard-risk',
  'air-quality',
  'traffic-anomaly',
  'wave',
  'global-alert',
  'tide-info',
] as const;

/**
 * ------------------
 * コンソールが受け取るイベント1件分。出典・発生時刻・地域・マグニチュードを含む。
 * ------------------
 */
export interface EventDto {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  region: string | null;
  severity: string;
  status: string;
  magnitude: number | null;
  magnitudeType?: string | null;
  reviewStatus?: string | null;
  sourceUpdatedAt?: string | null;
  /**
   * ------------------
   * 最大震度の表示ラベル（"1"〜"7"、"5弱"等）。無い場合はnull。
   * ------------------
   */
  maxIntensity?: string | null;
  /**
   * ------------------
   * 津波区分キー（none / checking / watch / warning等）。
   * ------------------
   */
  tsunamiStatus?: string | null;
  eewState?: string | null;
  updatedAt?: string | null;
  /**
   * ------------------
   * 観測点・細分区域ごとの震度。常時表示の震度分布図に使う。
   * ------------------
   */
  intensityPoints?: {
    pref: string;
    addr: string;
    scale: string;
    isArea: boolean;
  }[];
  depthKm?: number | null;
  latitude: number | null;
  longitude: number | null;
  occurredAt: string | null;
  source: {
    displayName: string;
    attribution: string | null;
    coverageNote: string | null;
  } | null;
  /**
   * ------------------
   * Admin DTOの追加項目（有効なadminトークンがある場合のみ存在）。
   * ------------------
   */
  sourceId?: string;
  firstSeenAt?: string;
  lastSeenAt?: string;
  expiresAt?: string | null;
}

/**
 * ------------------
 * トークンがあればAuthorizationヘッダーを作る。無ければ空にする。
 * ------------------
 */
export function authHeaders(token: string): Record<string, string> {
  return token ? {Authorization: `Bearer ${token}`} : {};
}
