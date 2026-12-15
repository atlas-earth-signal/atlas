import {
  magnitudeTypeOf,
  reviewStatusLabelJa,
  reviewStatusOf,
  valueStatusNoteJa,
  type AtlasEvent,
  type Lifecycle,
} from '@atlas/core';
import {
  depthKmOf,
  magnitudeOf,
  mmiOf,
  primaryMetricOf,
} from './card-content.ts';
import {
  DISTRIBUTION_COLORS,
  INTENSITY_LABELS,
  intensityPointsOf,
  maxIntensityByPrefecture,
  maxIntensityOf,
  tsunamiStatusOf,
  TSUNAMI_STATUS_LABEL_JA,
} from './intensity.ts';
import {kindLabel, severityColorNumOf, transitionPrefixOf} from './labels.ts';
import {capCodePoints, jstText} from './text.ts';

/**
 * ------------------------------------------------------------------
 * Discord Embed の構築と制限強制。bot チャンネル投稿と Discord
 * webhook の両方で使う。コマンド処理（bot.ts）から分離。
 * ------------------------------------------------------------------
 */

/**
 * ------------------
 * 出典表示名・帰属の参照（取り込みカタログから）。
 * ------------------
 */
export type DescribeSource = (sourceId: string) => {
  displayName: string;
  attribution: string | null;
};

/**
 * ------------------
 * Discord Embedのフィールド1件分。inlineは横並び表示の可否。
 * ------------------
 */
export interface DiscordEmbedField {
  name: string;
  value: string;
  inline: boolean;
}

/**
 * ------------------
 * 送信するDiscord Embed。制限の強制はenforceEmbedLimitsが担う。
 * ------------------
 */
export interface DiscordEmbed {
  title: string;
  description?: string;
  url?: string;
  color: number;
  author?: {name: string};
  fields?: DiscordEmbedField[];
  timestamp?: string;
  footer?: {text: string};
  /**
   * ------------------
   * 添付画像の大表示（attachment://ファイル名）。
   * ------------------
   */
  image?: {url: string};
  thumbnail?: {url: string};
}

/**
 * ------------------------------------------------------------------
 * Discord embed制限（公式ドキュメント）: タイトル256、説明4096、
 * フィールド名256・値1024・最大25件、フッター2048、合計6000。
 * 切り詰めは文・区切り境界を優先し、サロゲートペアを割らない。
 * 長さは文字列の .length（UTF-16単位）で数える：制限判定側
 * （enforceEmbedLimits / checkEmbed）と同じ物差しにするため。
 * ------------------------------------------------------------------
 */
export const DISCORD_EMBED_LIMITS = {
  title: 256,
  description: 4096,
  fieldName: 256,
  fieldValue: 1024,
  fields: 25,
  footer: 2048,
  total: 6000,
} as const;

/**
 * ------------------
 * 境界を優先して切り詰め、切れた場合は「…」を付ける。
 * ------------------
 */
export function truncateEmbedText(text: string, max: number): string {
  if (!Number.isFinite(max) || max <= 0) return '';
  max = Math.floor(max);
  if (text.length <= max) return text;
  if (max === 1) return '…';
  // ------------------
  // 上限内に収まるコードポイント列を取る（ペアを割らない）。
  // ------------------
  let head = '';
  for (const ch of text) {
    if (head.length + ch.length > max - 1) break;
    head += ch;
  }
  const boundary = Math.max(
    head.lastIndexOf('。'),
    head.lastIndexOf('、'),
    head.lastIndexOf('\n'),
    head.lastIndexOf(' '),
  );
  const cut = boundary > max * 0.6 ? head.slice(0, boundary + 1) : head;
  return `${cut.trimEnd()}…`;
}

/**
 * ------------------------------------------------------------------
 * embedへ載せる前の本文整形。内部文字列（key=value形式の文）と
 * 制御文字・双方向制御を落とし、@everyone等のメンション文字列を
 * 無効化する（送信側でもallowed_mentionsで二重に防ぐ）。
 * ------------------------------------------------------------------
 */
export function cleanEmbedText(text: string | null | undefined): string {
  if (!text) return '';
  return capCodePoints(text, 20000)
    .replace(
      // ------------------
      // 制御文字の検出・除去自体が目的のため許容する
      // ------------------
      // eslint-disable-next-line no-control-regex
      /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069\uFFFE\uFFFF]/g,
      '',
    )
    .replace(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
      '',
    )
    .split(/(?<=[。！？\n])/)
    .filter(sentence => !/[A-Za-z_][A-Za-z0-9_]*=/.test(sentence))
    .join('')
    .replace(/@(everyone|here)/g, '@\u200b$1')
    .replace(/<@([!&]?\d+)>/g, '<@\u200b$1>')
    .trim();
}

/**
 * ------------------------------------------------------------------
 * Discord embed制限を全て強制する。入力は変更せず、新しい
 * オブジェクトを返す（呼び出し側が同じembedを再利用しても安全）。
 * 色・URL・タイムスタンプの不正値もここで落とす：Discord API の
 * 400 で配信全体が失敗するより、欠けた要素で送る方がよい。
 * ------------------------------------------------------------------
 */
export function enforceEmbedLimits(input: DiscordEmbed): DiscordEmbed {
  const embed: DiscordEmbed = {
    ...input,
    title: truncateEmbedText(input.title ?? '', DISCORD_EMBED_LIMITS.title),
    color: Number.isFinite(input.color)
      ? Math.min(0xffffff, Math.max(0, Math.floor(input.color)))
      : 0,
    fields: (input.fields ?? [])
      .filter(f => f.name.trim() && f.value.trim())
      .slice(0, DISCORD_EMBED_LIMITS.fields)
      .map(f => ({
        ...f,
        name: truncateEmbedText(f.name, DISCORD_EMBED_LIMITS.fieldName),
        value: truncateEmbedText(f.value, DISCORD_EMBED_LIMITS.fieldValue),
      })),
  };
  if (input.description) {
    embed.description = truncateEmbedText(
      input.description,
      DISCORD_EMBED_LIMITS.description,
    );
  } else {
    delete embed.description;
  }
  if (input.author) {
    embed.author = {name: truncateEmbedText(input.author.name, 256)};
  }
  if (input.footer) {
    embed.footer = {
      text: truncateEmbedText(input.footer.text, DISCORD_EMBED_LIMITS.footer),
    };
  }
  if (embed.url && !/^https:\/\//.test(embed.url)) delete embed.url;
  if (embed.timestamp && Number.isNaN(Date.parse(embed.timestamp))) {
    delete embed.timestamp;
  }
  for (const key of ['image', 'thumbnail'] as const) {
    const url = embed[key]?.url;
    if (url && !/^(https:\/\/|attachment:\/\/)/.test(url)) delete embed[key];
  }
  const total = () =>
    embed.title.length +
    (embed.description?.length ?? 0) +
    (embed.author?.name.length ?? 0) +
    (embed.footer?.text.length ?? 0) +
    (embed.fields ?? []).reduce(
      (s, f) => s + f.name.length + f.value.length,
      0,
    );
  // ------------------
  // 合計超過は説明→末尾フィールドの順に縮める。
  // ------------------
  if (total() > DISCORD_EMBED_LIMITS.total && embed.description) {
    const excess = total() - DISCORD_EMBED_LIMITS.total;
    embed.description = truncateEmbedText(
      embed.description,
      Math.max(0, embed.description.length - excess),
    );
    if (!embed.description) delete embed.description;
  }
  for (const f of [...(embed.fields ?? [])].reverse()) {
    if (total() <= DISCORD_EMBED_LIMITS.total) break;
    const excess = total() - DISCORD_EMBED_LIMITS.total;
    f.value = truncateEmbedText(f.value, Math.max(1, f.value.length - excess));
  }
  while (
    total() > DISCORD_EMBED_LIMITS.total &&
    (embed.fields?.length ?? 0) > 0
  ) {
    embed.fields!.pop();
  }
  return embed;
}

function field(name: string, value: string, inline = true): DiscordEmbedField {
  return {name, value, inline};
}

/**
 * ------------------
 * https のコンソールURLだけを通す（長さも制限）。
 * ------------------
 */
function httpsUrlOrNull(url: string | null | undefined): string | null {
  return url && url.length <= 2048 && /^https:\/\//.test(url) ? url : null;
}

/**
 * ------------------------------------------------------------------
 * 1イベントの警報embed。botチャンネル投稿とDiscord webhookの
 * 両方で使う。構成は種別別embedとして統一する：タイトルは
 * 状態接頭辞＋見出し、色は地震では最大震度色・他は重要度色、
 * フィールドは読者が最初に見る数値（主指標・規模・深さ・津波・
 * 時刻・地域・各地の最大震度）に絞り、内部用語（種別コード・
 * 重要度ラベル）は出さない。帰属と免責はフッター、速報/精査の
 * 状態もフッターに明示する。画像添付時はimageFilenameで
 * attachment://参照を張り、embed内に大画像として表示する。
 * ------------------------------------------------------------------
 */
export function buildAlertEmbed(
  event: AtlasEvent,
  describeSource: DescribeSource,
  opts: {
    transition?: Lifecycle;
    dashboardUrl?: string | null;
    imageFilename?: string | null;
  } = {},
): DiscordEmbed {
  const fields: DiscordEmbedField[] = [];
  const intensity = maxIntensityOf(event);
  const primary = primaryMetricOf(event);
  if (primary) {
    fields.push(
      field(cleanEmbedText(primary.label), cleanEmbedText(primary.value)),
    );
  }
  const magnitude = magnitudeOf(event.magnitude);
  if (
    magnitude !== null &&
    (event.kind === 'quake' ||
      event.kind === 'eew' ||
      event.kind === 'tsunami' ||
      event.kind === 'userquake')
  ) {
    const magType = magnitudeTypeOf(event.metadata);
    fields.push(
      field(
        event.kind === 'eew' ? '予想される地震の規模' : '地震の規模',
        `M${magnitude.toFixed(1)}${magType ? `（${magType}）` : ''}`,
      ),
    );
  }
  const depthKm = depthKmOf(event.depthKm);
  if (depthKm !== null && (event.kind === 'quake' || event.kind === 'eew')) {
    fields.push(field('深さ', `約${Math.round(depthKm)}km`));
  }
  const tsunami = tsunamiStatusOf(event);
  if (tsunami && event.kind === 'quake') {
    fields.push(field('津波', TSUNAMI_STATUS_LABEL_JA[tsunami]!));
  }
  const mmi = mmiOf(event.metadata?.mmi);
  if (!intensity && mmi !== null) {
    fields.push(field('揺れ（MMI）', mmi.toFixed(1)));
  }
  const timeLabel = [
    'quake',
    'eew',
    'userquake',
    'tsunami',
    'volcano',
    'power-outage',
    'telecom-outage',
  ].includes(event.kind)
    ? '発生時刻'
    : '発表時刻';
  fields.push(
    field(
      event.occurredAt ? timeLabel : '検知時刻',
      jstText(event.occurredAt ?? event.firstSeenAt),
    ),
  );
  if (event.region) {
    const name =
      event.kind === 'quake' || event.kind === 'eew'
        ? '震源地'
        : event.kind === 'evacuation'
          ? '対象地域'
          : '地域';
    fields.push(field(name, cleanEmbedText(event.region)));
  }
  const points = intensityPointsOf(event);
  if (points.length) {
    const byPref = maxIntensityByPrefecture(points);
    const line = byPref
      .slice(0, 14)
      .map(
        ({pref, scale}) =>
          `${cleanEmbedText(pref).replace(/[都府県]$/, '')} ${INTENSITY_LABELS[scale]}`,
      )
      .join(' / ');
    fields.push(
      field(
        '各地の最大震度',
        byPref.length > 14 ? `${line} ほか${byPref.length - 14}都道府県` : line,
        false,
      ),
    );
  }
  const src = describeSource(event.sourceId);
  const reviewStatus = reviewStatusOf(event.metadata);
  const note = valueStatusNoteJa(event.kind, event.metadata);
  const footerParts = [
    src.attribution ?? `情報源: ${src.displayName}`,
    reviewStatus ? reviewStatusLabelJa(reviewStatus) : null,
    note && !reviewStatus ? note : null,
    'ATLAS（非公式）・公式発表を確認してください。',
  ].filter(Boolean);
  const description = cleanEmbedText(event.body);
  const dashboardUrl = httpsUrlOrNull(opts.dashboardUrl);
  const color =
    intensity && event.kind === 'quake'
      ? parseInt(DISTRIBUTION_COLORS[intensity]!.slice(1), 16)
      : severityColorNumOf(event.severity);
  return enforceEmbedLimits({
    author: {name: kindLabel(event.kind)},
    title:
      `${transitionPrefixOf(opts.transition ?? 'new')}` +
      `${cleanEmbedText(event.title) || kindLabel(event.kind)}`,
    description: description ? truncateEmbedText(description, 1200) : undefined,
    url: dashboardUrl ?? undefined,
    color,
    fields,
    timestamp:
      [event.occurredAt, event.firstSeenAt].find(
        t => t && !Number.isNaN(Date.parse(t)),
      ) ?? undefined,
    footer: {text: footerParts.join('｜')},
    ...(opts.imageFilename
      ? {image: {url: `attachment://${opts.imageFilename}`}}
      : {}),
  });
}

/**
 * ------------------
 * buildDigestEmbedへの入力。件数内訳・代表例・帰属を呼び出し側が揃える。
 * ------------------
 */
export interface DigestEmbedInput {
  title: string;
  total: number;
  active: number;
  recovered: number;
  offsetPairs: number;
  carried: number;
  severityText: string | null;
  examples: string[];
  consoleUrl: string | null;
  attribution: string;
  color: number;
  timestamp: string;
}

/**
 * ------------------
 * 集約ダイジェストのembed（webhook・bot共通）。
 * ------------------
 */
export function buildDigestEmbed(input: DigestEmbedInput): DiscordEmbed {
  const count = (v: number) =>
    Number.isFinite(v) ? `${Math.max(0, Math.floor(v))}件` : '0件';
  const fields: DiscordEmbedField[] = [
    field('件数', count(input.total)),
    field('継続中', count(input.active)),
    field('復旧・失効', count(input.recovered)),
  ];
  if (input.offsetPairs) {
    fields.push(field('発生→復旧', count(input.offsetPairs)));
  }
  if (input.carried) fields.push(field('繰り越し', count(input.carried)));
  if (input.severityText) {
    fields.push(field('重要度内訳', cleanEmbedText(input.severityText), false));
  }
  if (input.examples.length) {
    fields.push(
      field(
        '代表例',
        input.examples
          .slice(0, 10)
          .map(line => cleanEmbedText(line))
          .filter(Boolean)
          .join('\n'),
        false,
      ),
    );
  }
  const consoleUrl = httpsUrlOrNull(input.consoleUrl);
  return enforceEmbedLimits({
    author: {name: '集約通知'},
    title: cleanEmbedText(input.title),
    description: consoleUrl
      ? `詳細はコンソールで確認してください: ${consoleUrl}`
      : '詳細はコンソールで確認してください。',
    url: consoleUrl ?? undefined,
    color: input.color,
    fields,
    timestamp: input.timestamp,
    footer: {
      text: `${input.attribution}｜ATLAS（非公式）・公式発表を確認してください。`,
    },
  });
}
