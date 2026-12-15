import type {AtlasEvent} from '@atlas/core';
import {
  buildAlertEmbed,
  buildDigestEmbed,
  DISCORD_EMBED_LIMITS,
  type DiscordEmbed,
} from './bot.ts';
import {flashQaCases} from './flash-qa.ts';

/**
 * ------------------------------------------------------------------
 * Discord embed QAハーネス。速報画像QAと同じケース行列
 * （全34種別×7変種）でembedを生成し、Discord制限・内部文字列
 * 漏れ・メンション・帰属/免責・タイムスタンプを自動検証する。
 * scripts/embed-qa.ts がサンプルJSONの生成に、embed-qa.test.ts が
 * CIゲートとして使う。実配信は一切しない。
 * ------------------------------------------------------------------
 */

export interface EmbedQaCase {
  id: string;
  embed: DiscordEmbed;
  issues: string[];
}

const describeSource = (sourceId: string) => ({
  displayName: sourceId === 'p2p' ? 'P2P地震情報' : '気象庁',
  attribution: '出典: 気象庁（再配信: P2P地震情報）',
});

/**
 * ------------------
 * embed1件の検証（制限・漏れ・必須要素）。
 * ------------------
 */
export function checkEmbed(embed: DiscordEmbed): string[] {
  const issues: string[] = [];
  const limits = DISCORD_EMBED_LIMITS;
  if (embed.title.length > limits.title) issues.push('title too long');
  if ((embed.description?.length ?? 0) > limits.description) {
    issues.push('description too long');
  }
  if ((embed.fields?.length ?? 0) > limits.fields)
    issues.push('too many fields');
  for (const f of embed.fields ?? []) {
    if (f.name.length > limits.fieldName)
      issues.push(`field name too long: ${f.name}`);
    if (f.value.length > limits.fieldValue)
      issues.push(`field value too long: ${f.name}`);
    if (!f.value.trim()) issues.push(`empty field value: ${f.name}`);
  }
  if ((embed.footer?.text.length ?? 0) > limits.footer)
    issues.push('footer too long');
  const total =
    embed.title.length +
    (embed.description?.length ?? 0) +
    (embed.author?.name.length ?? 0) +
    (embed.footer?.text.length ?? 0) +
    (embed.fields ?? []).reduce(
      (s, f) => s + f.name.length + f.value.length,
      0,
    );
  if (total > limits.total) issues.push(`total too long: ${total}`);
  if ((embed.author?.name.length ?? 0) > 256) {
    issues.push('author name too long');
  }
  if (
    !Number.isInteger(embed.color) ||
    embed.color < 0 ||
    embed.color > 0xffffff
  ) {
    issues.push(`color out of range: ${embed.color}`);
  }
  if (embed.url && !/^https:\/\//.test(embed.url)) {
    issues.push('embed url is not https');
  }
  if (
    embed.image &&
    !/^attachment:\/\/[A-Za-z0-9._-]+$/.test(embed.image.url)
  ) {
    issues.push('image url is not a safe attachment reference');
  }
  const text = JSON.stringify(embed);
  // ------------------
  // URLのクエリ文字列（?a=b）を内部文字列の漏れと誤判定しないよう、
  // URL部分を除いてから key=value 形式を探す。
  // ------------------
  const withoutUrls = text
    .replace(/attachment:\/\/[A-Za-z0-9._-]+/g, '')
    .replace(/https?:\/\/[^"\s]+/g, '');
  if (/[A-Za-z_][A-Za-z0-9_]*=/.test(withoutUrls)) {
    issues.push('key=value internal string leaked');
  }
  if (
    /@(everyone|here)/.test(text.replace(/@\u200b/g, '')) ||
    /<@[!&]?\d+>/.test(text.replace(/<@\u200b/g, ''))
  ) {
    issues.push('mention not neutralized');
  }
  if (
    // ------------------
    // 制御文字の検出・除去自体が目的のため許容する
    // ------------------
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/.test(
      text,
    )
  ) {
    issues.push('control/bidi character leaked');
  }
  if (/NaN|undefined|\[object/.test(text))
    issues.push('placeholder value leaked');
  if (!embed.footer?.text.includes('非公式')) issues.push('disclaimer missing');
  if (!embed.footer?.text.includes('出典')) issues.push('attribution missing');
  if (embed.timestamp && Number.isNaN(Date.parse(embed.timestamp))) {
    issues.push('invalid timestamp');
  }
  return issues;
}

/**
 * ------------------
 * 全ケースのembed生成と検証。
 * ------------------
 */
export function runEmbedQa(): EmbedQaCase[] {
  const cases: EmbedQaCase[] = flashQaCases().map(qaCase => {
    const event: AtlasEvent = {
      id: qaCase.id,
      fingerprint: 'qa',
      contentHash: 'qa',
      sourceId: 'p2p',
      externalId: null,
      kind: qaCase.event.kind,
      title: qaCase.event.title,
      body: qaCase.event.body ?? null,
      region: qaCase.event.region ?? null,
      severity: qaCase.event.severity,
      state: 'active',
      status: 'active',
      magnitude: qaCase.event.magnitude ?? null,
      depthKm: qaCase.event.depthKm ?? null,
      latitude: qaCase.event.latitude ?? null,
      longitude: qaCase.event.longitude ?? null,
      occurredAt: qaCase.event.occurredAt ?? '2026-12-12T05:05:00.000Z',
      expiresAt: null,
      firstSeenAt: qaCase.event.firstSeenAt ?? '2026-12-12T05:06:00.000Z',
      lastSeenAt: '2026-12-12T05:06:00.000Z',
      metadata: qaCase.event.metadata ?? {},
    };
    const embed = buildAlertEmbed(event, describeSource, {
      transition: 'new',
      dashboardUrl: 'https://example.invalid/atlas',
      imageFilename: 'atlas-quake.png',
    });
    return {id: qaCase.id, embed, issues: checkEmbed(embed)};
  });
  const digest = buildDigestEmbed({
    title: '[集約] 気象庁（警報・注意報）: 1300件',
    total: 1300,
    active: 1200,
    recovered: 90,
    offsetPairs: 10,
    carried: 5,
    severityText: '中 1000 / 高 300',
    examples: Array.from(
      {length: 5},
      (_, i) => `・[速報/中] 大雨警報 テスト地域${i}（東京都）`,
    ),
    consoleUrl: 'https://example.invalid/atlas',
    attribution: '出典: 気象庁',
    color: 0xf1c40f,
    timestamp: '2026-12-12T05:10:00.000Z',
  });
  cases.push({id: 'digest--sample', embed: digest, issues: checkEmbed(digest)});
  return cases;
}
