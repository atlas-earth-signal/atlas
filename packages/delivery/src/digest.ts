import {
  severityRank,
  SEVERITIES,
  type DigestItem,
  type Lifecycle,
  type Severity,
} from '@atlas/core';
import {
  buildDigestEmbed,
  cleanEmbedText,
  truncateEmbedText,
  type DescribeSource,
  type DiscordEmbed,
} from './embed.ts';
import {
  kindLabel,
  severityColorNumOf,
  severityLabelOf,
  transitionLabelOf,
} from './labels.ts';

/**
 * ------------------------------------------------------------------
 * 集約ダイジェストの要約・文面・ペイロード構築（純粋関数）。
 * ウィンドウ管理とレート制限は delivery.ts が所有する。
 * ------------------------------------------------------------------
 */

export interface DigestSummary {
  sourceId: string;
  kind: string;
  initialSync: boolean;
  total: number;
  /**
   * ------------------
   * フラッシュ時点でまだアクティブな項目（new/updated、相殺されていない）。
   * ------------------
   */
  active: number;
  recovered: number;
  /**
   * ------------------
   * 同じウィンドウ内で発生し復旧した。
   * ------------------
   */
  offsetPairs: number;
  carried: number;
  forcedByMaxAge: boolean;
  bySeverity: Partial<Record<Severity, number>>;
  byTransition: Partial<Record<Lifecycle, number>>;
  examples: DigestItem[];
  windowStart: string;
  windowEnd: string;
  /**
   * ------------------
   * 代表例のうち最も高い重要度（Embed色用）。
   * ------------------
   */
  topSeverity: Severity;
}

/**
 * ------------------
 * ダイジェスト項目群を件数内訳と代表例へ要約する。項目は1件以上前提。
 * ------------------
 */
export function summarizeDigest(
  items: DigestItem[],
  maxExamples: number,
  forcedByMaxAge: boolean,
  now: Date,
): DigestSummary {
  const bySeverity: Partial<Record<Severity, number>> = {};
  const byTransition: Partial<Record<Lifecycle, number>> = {};
  let active = 0;
  let recovered = 0;
  let offsetPairs = 0;
  let carried = 0;
  let windowStart = items[0]!.createdAt;
  for (const item of items) {
    bySeverity[item.severity] = (bySeverity[item.severity] ?? 0) + 1;
    byTransition[item.transition] = (byTransition[item.transition] ?? 0) + 1;
    if (item.offsetAt) offsetPairs++;
    else if (item.transition === 'new' || item.transition === 'updated') {
      active++;
    } else if (
      item.transition === 'recovered' ||
      item.transition === 'expired'
    ) {
      recovered++;
    }
    if (item.carriedCount > 0) carried++;
    if (item.createdAt < windowStart) windowStart = item.createdAt;
  }
  const examples = [...items]
    .sort(
      (a, b) =>
        severityRank(b.severity) - severityRank(a.severity) ||
        b.createdAt.localeCompare(a.createdAt) ||
        a.eventId.localeCompare(b.eventId),
    )
    .slice(0, Math.max(0, Math.floor(maxExamples) || 0));
  return {
    sourceId: items[0]!.sourceId,
    kind: items[0]!.kind,
    initialSync: items.some(i => i.initialSync),
    total: items.length,
    active,
    recovered,
    offsetPairs,
    carried,
    forcedByMaxAge,
    bySeverity,
    byTransition,
    examples,
    windowStart,
    windowEnd: now.toISOString(),
    topSeverity: SEVERITIES.filter(s => bySeverity[s]).at(-1) ?? 'info',
  };
}

/**
 * ------------------
 * 代表例1件の表示行。相殺済みは「発生→復旧」と示す。
 * ------------------
 */
export function digestExampleLine(item: DigestItem): string {
  const label = item.offsetAt
    ? '発生→復旧'
    : transitionLabelOf(item.transition);
  const title = cleanEmbedText(item.title) || kindLabel(item.kind);
  const region = cleanEmbedText(item.region);
  const line =
    `・[${label}/${severityLabelOf(item.severity)}] ${title}` +
    (region ? `（${region}）` : '');
  // ------------------
  // サロゲートペアを割らずに200文字へ収める。
  // ------------------
  return truncateEmbedText(line, 200);
}

function severityTextOf(summary: DigestSummary): string {
  return SEVERITIES.filter(s => summary.bySeverity[s])
    .map(s => `${severityLabelOf(s)} ${summary.bySeverity[s]}`)
    .join(' / ');
}

function digestTitle(
  summary: DigestSummary,
  describeSource: DescribeSource,
): string {
  const src = describeSource(summary.sourceId);
  return summary.initialSync
    ? `[初期同期] ${src.displayName}: ${summary.total}件`
    : `[集約] ${src.displayName}（${kindLabel(summary.kind)}）: ${summary.total}件`;
}

/**
 * ------------------
 * 両チャンネルで共有するプレーンテキストのダイジェスト本文。
 * ------------------
 */
export function formatDigestText(
  summary: DigestSummary,
  describeSource: DescribeSource,
  consoleUrl: string | null,
): string {
  const src = describeSource(summary.sourceId);
  const severityText = severityTextOf(summary);
  const lines = [
    digestTitle(summary, describeSource),
    `内訳: 継続中 ${summary.active} / 復旧・失効 ${summary.recovered}` +
      (summary.offsetPairs ? ` / 発生→復旧 ${summary.offsetPairs}` : '') +
      (summary.carried ? ` / 繰り越し ${summary.carried}` : ''),
    severityText ? `重要度: ${severityText}` : null,
    ...summary.examples.map(digestExampleLine),
    summary.total > summary.examples.length
      ? `ほか${summary.total - summary.examples.length}件`
      : null,
    consoleUrl ? `詳細: ${consoleUrl}` : '詳細はコンソールで確認してください。',
    src.attribution ?? `情報源: ${src.displayName}`,
  ].filter(Boolean);
  return lines.join('\n');
}

/**
 * ------------------
 * ダイジェストEmbed（webhook・bot共通）。
 * ------------------
 */
export function digestEmbed(
  summary: DigestSummary,
  describeSource: DescribeSource,
  consoleUrl: string | null,
): DiscordEmbed {
  const src = describeSource(summary.sourceId);
  return buildDigestEmbed({
    title: digestTitle(summary, describeSource),
    total: summary.total,
    active: summary.active,
    recovered: summary.recovered,
    offsetPairs: summary.offsetPairs,
    carried: summary.carried,
    severityText: severityTextOf(summary) || null,
    examples: summary.examples.map(digestExampleLine),
    consoleUrl,
    attribution: src.attribution ?? `情報源: ${src.displayName}`,
    color: severityColorNumOf(summary.topSeverity),
    timestamp: summary.windowEnd,
  });
}

/**
 * ------------------------------------------------------------------
 * チャンネル別のダイジェストペイロード。宛先チャンネルの決定は
 * delivery.ts が行い、ここでは本文の構築だけを担う。
 * ------------------------------------------------------------------
 */
export function digestPayload(
  channel: 'webhook' | 'discord',
  summary: DigestSummary,
  describeSource: DescribeSource,
  consoleUrl: string | null,
): string {
  if (channel === 'discord') {
    return JSON.stringify({
      embeds: [digestEmbed(summary, describeSource, consoleUrl)],
      // ------------------
      // 上流テキスト由来のメンションで通知を飛ばさない。
      // ------------------
      allowed_mentions: {parse: []},
    });
  }
  return JSON.stringify({
    type: 'atlas.digest',
    digest: {
      source: describeSource(summary.sourceId).displayName,
      sourceId: summary.sourceId,
      kind: summary.kind,
      initialSync: summary.initialSync,
      total: summary.total,
      active: summary.active,
      recovered: summary.recovered,
      offsetPairs: summary.offsetPairs,
      carried: summary.carried,
      forcedByMaxAge: summary.forcedByMaxAge,
      bySeverity: summary.bySeverity,
      byTransition: summary.byTransition,
      windowStart: summary.windowStart,
      windowEnd: summary.windowEnd,
      consoleUrl,
      examples: summary.examples.map(i => ({
        id: i.eventId,
        kind: i.kind,
        title: i.title,
        region: i.region,
        severity: i.severity,
        transition: i.transition,
        offset: i.offsetAt !== null,
        occurredAt: i.occurredAt,
      })),
    },
    message: formatDigestText(summary, describeSource, consoleUrl),
  });
}
