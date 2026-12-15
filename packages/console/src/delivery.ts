/**
 * ------------------
 * 配信判定画面用の純粋ヘルパー（ラベル、整形、クエリ）。
 * ------------------
 */

/*
 * ------------------
 * core の DELIVERY_DECISION_KINDS と同じ14種（承認系を含む）。
 * ------------------
 */
/**
 * ------------------
 * 配信判定の全14種（即時配信から承認系・重複抑制まで）。coreと揃える。
 * ------------------
 */
export const DECISION_KINDS = [
  'immediate',
  'aggregated',
  'digested',
  'carried',
  'offset',
  'dropped-overflow',
  'suppressed-initial',
  'cooldown',
  'below-threshold',
  'approval-pending',
  'approval-approved',
  'approval-rejected',
  'approval-expired',
  'duplicate-suppressed',
] as const;

/**
 * ------------------
 * 配信判定の種別。
 * ------------------
 */
export type DecisionKind = (typeof DECISION_KINDS)[number];

/**
 * ------------------
 * 配信判定の日本語表示。
 * ------------------
 */
export const DECISION_LABEL: Record<string, string> = {
  immediate: '即時配信',
  aggregated: '集約待ち',
  digested: 'ダイジェスト送信',
  carried: '繰り越し',
  offset: '相殺（発生→復旧）',
  'dropped-overflow': '上限超過で破棄',
  'suppressed-initial': '初期同期で抑制',
  cooldown: 'クールダウン中',
  'below-threshold': '閾値未満',
  'duplicate-suppressed': '経路横断の重複で抑制',
  'approval-pending': '承認待ち',
  'approval-approved': '承認済み',
  'approval-rejected': '却下',
  'approval-expired': '承認期限切れ',
};

/**
 * ------------------
 * イベント遷移（新規・更新・復旧・失効）の日本語表示。
 * ------------------
 */
export const TRANSITION_LABEL: Record<string, string> = {
  new: '新規',
  updated: '更新',
  recovered: '復旧',
  expired: '失効',
  digest: 'ダイジェスト',
};

/**
 * ------------------
 * 配信判定履歴1件分。判定・遷移・重要度・試行モードかどうかを含む。
 * ------------------
 */
export interface DeliveryDecisionDto {
  id: string;
  eventId: string | null;
  sourceId: string;
  kind: string | null;
  transition: string | null;
  severity: string | null;
  decision: string;
  detail: string | null;
  jobId: string | null;
  jobStatus: string | null;
  dryRun: boolean | null;
  createdAt: string;
}

/**
 * ------------------
 * 集約待ちグループ1件分。件数・相殺・繰り越し回数・集約締切を含む。
 * ------------------
 */
export interface PendingBucketDto {
  bucketKey: string;
  sourceId: string;
  kinds: string[];
  count: number;
  offsetCount: number;
  initialSyncCount: number;
  maxCarriedCount: number;
  windowEndsAt: string;
  oldestCreatedAt: string;
}

/**
 * ------------------
 * 配信判定APIの応答。履歴・集計・集約待ちグループを含む。
 * ------------------
 */
export interface DeliveryDecisionsResponse {
  items: DeliveryDecisionDto[];
  total: number;
  limit: number;
  offset: number;
  stats: {
    pendingDigestItems: number;
    pendingDigestBuckets: number;
    decisions: Record<string, number>;
  };
  pendingBuckets: PendingBucketDto[];
}

/**
 * ------------------
 * 配信判定履歴の絞り込み条件。判定・情報源・ページング。
 * ------------------
 */
export interface DecisionFilter {
  decision: string;
  source: string;
  limit: number;
  offset: number;
}

/*
 * ------------------
 * ページング値の正規化。NaN/負数をそのまま送らない。
 * ------------------
 */
/**
 * ------------------
 * 表示件数を1〜500へ丸める。不正な値は既定値へ倒す。
 * ------------------
 */
export function clampPageLimit(limit: number, fallback = 50): number {
  const n = Math.trunc(limit);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 500) : fallback;
}

/**
 * ------------------
 * ページング開始位置を0以上へ丸める。不正な値は0にする。
 * ------------------
 */
export function clampPageOffset(offset: number): number {
  const n = Math.trunc(offset);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * ------------------
 * 絞り込み条件から配信判定APIのパスを作る。
 * ------------------
 */
export function decisionsPath(filter: DecisionFilter): string {
  const q = new URLSearchParams();
  if (filter.decision) q.set('decision', filter.decision);
  if (filter.source) q.set('source', filter.source);
  q.set('limit', String(clampPageLimit(filter.limit)));
  const offset = clampPageOffset(filter.offset);
  if (offset > 0) q.set('offset', String(offset));
  return `/api/v1/delivery-decisions?${q.toString()}`;
}

/**
 * ------------------
 * 安定した順序のカウンタ行。未出現の種別は0で埋める。
 * ------------------
 */
export function counterRows(
  decisions: Record<string, number>,
): {kind: DecisionKind; label: string; count: number}[] {
  return DECISION_KINDS.map(kind => {
    const count = decisions[kind];
    return {
      kind,
      label: DECISION_LABEL[kind] ?? kind,
      count:
        typeof count === 'number' && Number.isFinite(count) && count > 0
          ? Math.trunc(count)
          : 0,
    };
  });
}

/**
 * ------------------
 * 日時を日本時間で表示する。無い場合は「—」、不正な値は原文を出す。
 * ------------------
 */
export function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('ja-JP', {
    timeZone: 'Asia/Tokyo',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/**
 * ------------------
 * ウィンドウ終了に対する "in 42s" / "3分前" のような相対ラベル。
 * ------------------
 */
export function relativeWindow(iso: string, now: Date): string {
  const diffSec = Math.round((new Date(iso).getTime() - now.getTime()) / 1000);
  if (Number.isNaN(diffSec)) return '';
  if (diffSec >= 0) {
    return diffSec < 90
      ? `あと${diffSec}秒`
      : `あと${Math.round(diffSec / 60)}分`;
  }
  const ago = -diffSec;
  return ago < 90 ? `${ago}秒前に終了` : `${Math.round(ago / 60)}分前に終了`;
}

/**
 * ------------------
 * 配信ジョブの状態表示。試行（未送信）・送信済み・送信待ち・送信失敗を出し分ける。
 * ------------------
 */
export function dryRunLabel(d: DeliveryDecisionDto): string {
  if (d.dryRun === true) return '試行（未送信）';
  if (d.dryRun === false) {
    if (d.jobStatus === 'sent') return '送信済み';
    if (d.jobStatus === 'pending') return '送信待ち';
    if (d.jobStatus === 'failed') return '送信失敗';
    return d.jobStatus ?? '—';
  }
  return '—';
}

/**
 * ------------------
 * "1–50 / 1,276件" のようなページラベル。
 * ------------------
 */
export function pageLabel(
  total: number,
  _limit: number,
  offset: number,
  shown: number,
): string {
  if (!Number.isFinite(total) || total <= 0 || shown <= 0) return '0件';
  const safeOffset = clampPageOffset(offset);
  const from = safeOffset + 1;
  const to = Math.min(safeOffset + shown, total);
  return `${from.toLocaleString('ja-JP')}–${to.toLocaleString('ja-JP')} / ${total.toLocaleString('ja-JP')}件`;
}
