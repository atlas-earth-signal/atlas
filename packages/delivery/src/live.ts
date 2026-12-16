import type {AtlasEvent, Severity, SourceHealth} from '@atlas/core';
import {kindLabel, SEVERITY_COLOR_NUM} from './labels.ts';

/**
 * ------------------
 * Discordライブ投稿: 配信画面の要約を1件のメッセージとして投稿し、
 * 一定間隔で編集し続けることで疑似ライブ画面にする。
 * Go Live（画面共有）は公式APIでボットに開放されていないため、
 * 公式の範囲ではこの形が上限になる。
 * ------------------
 */

const SEVERITY_RANK: Record<Severity, number> = {
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

export interface LiveSnapshot {
  events: AtlasEvent[];
  sources: {sourceId: string; health: SourceHealth}[];
  now: Date;
}

function jst(date: Date): string {
  return new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}

function eventTime(event: AtlasEvent): number {
  const parsed = Date.parse(event.occurredAt ?? event.firstSeenAt);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * ------------------
 * ライブ投稿用Embedを組み立てる。総合警戒レベル、最新地震、
 * 警戒情報、情報源の稼働を1枚にまとめる。
 * ------------------
 */
export function buildLiveEmbed(snapshot: LiveSnapshot) {
  const {events, sources, now} = snapshot;
  const dayAgo = now.getTime() - 24 * 3_600_000;
  const recent = events.filter(e => eventTime(e) >= dayAgo);
  const quakes = recent
    .filter(
      e =>
        e.kind === 'quake' && e.region && e.region.trim() !== '震源・震度情報',
    )
    .sort((a, b) => eventTime(b) - eventTime(a));
  const alerts = recent
    .filter(
      e =>
        e.status === 'active' &&
        e.kind !== 'quake' &&
        e.kind !== 'global-alert' &&
        SEVERITY_RANK[e.severity] >= SEVERITY_RANK.high,
    )
    .sort((a, b) => eventTime(b) - eventTime(a));
  const topSeverity = recent
    .filter(e => e.kind !== 'global-alert')
    .reduce<Severity>(
      (best, e) =>
        SEVERITY_RANK[e.severity] > SEVERITY_RANK[best] ? e.severity : best,
      'info',
    );
  const level =
    topSeverity === 'critical'
      ? '危険・警戒中'
      : topSeverity === 'high'
        ? '警戒中'
        : topSeverity === 'medium'
          ? '注意'
          : '平常監視中';
  const ok = sources.filter(s => s.health === 'ok').length;
  const error = sources.filter(s => s.health === 'error').length;
  const latest = quakes[0];
  const fields = [
    {
      name: '最新地震',
      value: latest
        ? `${latest.title}\n${jst(new Date(eventTime(latest)))}ごろ`
        : '直近24時間に地震情報はありません',
    },
    {
      name: '警戒情報',
      value: alerts.length
        ? alerts
            .slice(0, 5)
            .map(e => `・[${kindLabel(e.kind)}] ${e.title}`)
            .join('\n')
            .slice(0, 1024)
        : '重要度の高い警戒情報は現在ありません',
    },
    {
      name: '監視状況',
      value:
        `直近24時間の地震 ${quakes.length}件 / ` +
        `情報源 ${ok}/${sources.length} 正常` +
        (error ? `（異常${error}経路）` : ''),
    },
  ];
  return {
    title: `● ATLAS 地震・災害ライブ（${level}）`,
    description:
      '全情報源を監視中です。このメッセージは自動で更新されます。\n' +
      '避難判断には自治体・気象庁の公式発表を確認してください。',
    color: SEVERITY_COLOR_NUM[topSeverity],
    fields,
    footer: {text: `最終更新 ${jst(now)}（日本時間）`},
    timestamp: now.toISOString(),
  };
}

export type LiveFetch = (
  url: string,
  init: {method: string; headers: Record<string, string>; body: string},
) => Promise<{ok: boolean; status: number; json(): Promise<unknown>}>;

/**
 * ------------------
 * ライブメッセージの投稿・編集。初回は投稿し、以降は同じ
 * メッセージを編集する。編集に失敗したら次回に投稿し直す。
 * ------------------
 */
export class DiscordLivePoster {
  private messageId: string | null = null;
  private readonly token: string;
  private readonly channelId: string;
  private readonly fetchFn: LiveFetch;

  constructor(
    token: string,
    channelId: string,
    fetchFn: LiveFetch = (url, init) => fetch(url, init),
  ) {
    this.token = token;
    this.channelId = channelId;
    this.fetchFn = fetchFn;
  }

  async update(snapshot: LiveSnapshot): Promise<'posted' | 'edited'> {
    const body = JSON.stringify({embeds: [buildLiveEmbed(snapshot)]});
    const headers = {
      Authorization: `Bot ${this.token}`,
      'Content-Type': 'application/json',
    };
    if (this.messageId) {
      const res = await this.fetchFn(
        `https://discord.com/api/v10/channels/${this.channelId}` +
          `/messages/${this.messageId}`,
        {method: 'PATCH', headers, body},
      );
      if (res.ok) return 'edited';
      this.messageId = null;
    }
    const res = await this.fetchFn(
      `https://discord.com/api/v10/channels/${this.channelId}/messages`,
      {method: 'POST', headers, body},
    );
    if (!res.ok) {
      throw new Error(`Discordライブ投稿に失敗しました (HTTP ${res.status})`);
    }
    const data = (await res.json()) as {id?: string};
    this.messageId = data.id ?? null;
    return 'posted';
  }
}
