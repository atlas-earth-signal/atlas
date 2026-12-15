/**
 * ------------------
 * アーカイブ検索画面用の純粋ヘルパー。
 * ------------------
 */
import type {EventDto} from './common.ts';
import {clampPageLimit, clampPageOffset} from './delivery.ts';

/**
 * ------------------
 * アーカイブ検索の条件。期間・情報源・種別・重要度・状態・キーワードとページング。
 * ------------------
 */
export interface ArchiveFilter {
  // ------------------
  // datetime-local値または ""
  // ------------------
  from: string;
  to: string;
  source: string;
  kind: string;
  severity: string;
  status: string;
  q: string;
  limit: number;
  offset: number;
}

/**
 * ------------------
 * アーカイブ検索APIの応答。項目一覧・全件数・ページング情報を持つ。
 * ------------------
 */
export interface ArchiveResponse {
  items: EventDto[];
  total: number;
  limit: number;
  offset: number;
}

/**
 * ------------------
 * datetime-local（現地壁時計時刻）-> ISO文字列。未設定/不正時は ""。
 * ------------------
 */
export function localToIso(value: string): string {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}

/**
 * ------------------
 * 検索条件からアーカイブAPIのパスを作る。空の条件は付けない。
 * ------------------
 */
export function archivePath(filter: ArchiveFilter): string {
  const q = new URLSearchParams();
  const from = localToIso(filter.from);
  const to = localToIso(filter.to);
  if (from) q.set('from', from);
  if (to) q.set('to', to);
  if (filter.source) q.set('source', filter.source);
  if (filter.kind) q.set('kind', filter.kind);
  if (filter.severity) q.set('severity', filter.severity);
  if (filter.status) q.set('status', filter.status);
  if (filter.q.trim()) q.set('q', filter.q.trim());
  q.set('limit', String(clampPageLimit(filter.limit)));
  const offset = clampPageOffset(filter.offset);
  if (offset > 0) q.set('offset', String(offset));
  return `/api/v1/archive?${q.toString()}`;
}

/**
 * ------------------
 * 何か絞り込み条件が付いているか。空結果の案内文の出し分けに使う。
 * ------------------
 */
export function hasActiveFilter(filter: ArchiveFilter): boolean {
  return Boolean(
    filter.from ||
    filter.to ||
    filter.source ||
    filter.kind ||
    filter.severity ||
    filter.status ||
    filter.q.trim(),
  );
}
