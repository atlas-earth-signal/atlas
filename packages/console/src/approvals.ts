/**
 * ------------------
 * 承認キュー画面用の純粋ヘルパー。
 * ------------------
 */

export interface ApprovalItem {
  id: string;
  eventId: string | null;
  sourceId: string;
  kind: string | null;
  severity: string | null;
  transition: string | null;
  status: string;
  createdAt: string;
  decidedAt?: string | null;
  note?: string | null;
  event: {
    title: string;
    region: string | null;
    occurredAt: string | null;
    body?: string | null;
    magnitude?: number | null;
    magnitudeType?: string | null;
    reviewStatus?: string | null;
  } | null;
}

/**
 * ------------------
 * 承認一覧APIの応答。項目一覧と全件数を持つ。
 * ------------------
 */
export interface ApprovalsResponse {
  items: ApprovalItem[];
  total: number;
}

/**
 * ------------------
 * 承認状態の日本語表示（承認待ち・承認済み・却下済み・期限切れ）。
 * ------------------
 */
export const APPROVAL_STATUS_LABEL: Record<string, string> = {
  pending: '承認待ち',
  approved: '承認済み',
  rejected: '却下済み',
  expired: '期限切れ',
};

/* ------------------
   操作可能なのは承認待ちだけ。未知のステータス（将来の追加等）で
   承認ボタンを出して誤操作させるより、操作不可へ倒す。
   ------------------ */
/**
 * ------------------
 * 承認・却下を操作できるか。承認待ちの場合だけ真で、未知の状態は操作不可に倒す。
 * ------------------
 */
export function isActionable(item: ApprovalItem): boolean {
  return item.status === 'pending';
}

/**
 * ------------------
 * 承認・却下APIのパスを作る。IDはURLエンコードする。
 * ------------------
 */
export function approvalActionPath(
  id: string,
  action: 'approve' | 'reject',
): string {
  return `/api/v1/approvals/${encodeURIComponent(id)}/${action}`;
}

/**
 * ------------------
 * 項目を操作後の版へ置換する（未知のidなら一覧は不変）。
 * ------------------
 */
export function applyDecision(
  items: ApprovalItem[],
  updated: ApprovalItem,
): ApprovalItem[] {
  if (!items.some(i => i.id === updated.id)) return items;
  return items.map(i => (i.id === updated.id ? {...i, ...updated} : i));
}

/**
 * ------------------
 * 承認待ちの件数を数える。
 * ------------------
 */
export function pendingCount(items: ApprovalItem[]): number {
  return items.filter(i => i.status === 'pending').length;
}
