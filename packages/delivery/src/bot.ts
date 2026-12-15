import {
  canonicalKind,
  KINDS,
  type AtlasEvent,
  type Kind,
  type SourceHealth,
} from '@atlas/core';
import {
  cleanEmbedText,
  enforceEmbedLimits,
  truncateEmbedText,
  type DescribeSource,
  type DiscordEmbed,
  type DiscordEmbedField,
} from './embed.ts';
import {kindLabel, SEVERITY_COLOR_NUM} from './labels.ts';
import {capCodePoints, jstText} from './text.ts';

/**
 * ------------------
 * Embed構築の公開API（実体はembed.ts。bot経由の既存import向け）。
 * ------------------
 */
export {
  buildAlertEmbed,
  buildDigestEmbed,
  cleanEmbedText,
  DISCORD_EMBED_LIMITS,
  enforceEmbedLimits,
  truncateEmbedText,
  type DescribeSource,
  type DigestEmbedInput,
  type DiscordEmbed,
  type DiscordEmbedField,
} from './embed.ts';

/**
 * -----------------------------------------------------------------
 * Discord bot、純粋ロジック層のみ（ゲートウェイ接続なし）。
 *
 * bot の役割は2つある：
 *  1. 警報投稿：イベント種別を購読する全チャンネルへembedを投稿する。
 *  2. スラッシュコマンド /atlas status|events|subscribe|unsubscribe|
 *     subscriptions。購読変更はDiscordの
 *     「チャンネル管理」権限でゲートする。
 *
 * 分担：
 *  - (1)は配信キュー（delivery.ts：永続キュー、クールダウン、
 *    ダイジェスト集約、判定監査、botチャンネルへのファンアウト）が
 *    担う。
 *  - (2)はwebhookではできない：スラッシュコマンドには
 *    botアプリケーション（ゲートウェイまたはinteractionsエンドポイント）が
 *    必要である。
 *
 * したがって本モジュールは(2)のトランスポート非依存な中核のみを
 * 実装する：interactionペイロードを解析し、注入されたデータ/購読
 * インターフェースに対してコマンドを実行し、応答オブジェクトを返す。
 * 警報embedビルダーは embed.ts。配線（ゲートウェイクライアント、
 * トークン設定、コマンド登録、購読の永続化）は統合者に委ねる。
 * botトークンで明示的に有効化されない限りbotは無効のまま。
 * ここにあるものはどこにも接続しない。
 * -----------------------------------------------------------------
 */

/**
 * ------------------
 * 解析済みスラッシュコマンド。購読系の種別は未検証の文字列で持つ。
 * ------------------
 */
export type BotCommand =
  | {name: 'status'}
  | {name: 'events'; kind: Kind | null; invalidKind?: string}
  | {name: 'subscribe'; kind: string}
  | {name: 'unsubscribe'; kind: string}
  | {name: 'subscriptions'};

/**
 * ------------------
 * interactionから取り出した実行者・チャンネル・権限の文脈。
 * ------------------
 */
export interface BotCommandContext {
  guildId: string | null;
  channelId: string;
  userId: string;
  /**
   * ------------------
   * Discord管理者または「チャンネル管理」権限。
   * ------------------
   */
  canManageChannels: boolean;
}

/**
 * ------------------
 * コマンド応答。本文かEmbedのどちらかを持ち、ephemeralは本人だけに見せるか。
 * ------------------
 */
export interface BotResponse {
  content?: string;
  embed?: DiscordEmbed;
  ephemeral: boolean;
}

/**
 * ------------------
 * コマンドが必要とするデータ。統合者がStore + カタログを適応させる。
 * ------------------
 */
export interface BotDataSource {
  listEvents(filter: {kind?: string; limit?: number}): AtlasEvent[];
  /**
   * ------------------
   * カタログ出典ごとに1行（idごとに Store.getSourceState）。
   * ------------------
   */
  sourceStates(): {sourceId: string; health: SourceHealth}[];
  describeSource: DescribeSource;
}

/**
 * ----------------------------------------------------------------
 * チャンネルごとの種別購読。永続化は統合者の仕事
 * （discord_subscriptionsテーブル）。以下のインメモリ実装は
 * テストと単一プロセス試行専用で、再起動で状態を失う。
 * ----------------------------------------------------------------
 */
export interface SubscriptionStore {
  list(guildId: string | null, channelId: string): Kind[];
  subscribe(
    guildId: string | null,
    channelId: string,
    kind: Kind,
    userId: string,
  ): {created: boolean};
  unsubscribe(guildId: string | null, channelId: string, kind: Kind): boolean;
  /**
   * ------------------
   * 種別を購読するチャンネル（警報ファンアウト用）。
   * ------------------
   */
  channelsFor(kind: Kind): {guildId: string | null; channelId: string}[];
}

/**
 * ------------------
 * 購読のインメモリ実装。再起動で消えるためテスト・試行専用。
 * ------------------
 */
export class InMemorySubscriptionStore implements SubscriptionStore {
  private readonly rows = new Map<string, Set<Kind>>();

  private key(guildId: string | null, channelId: string): string {
    // ------------------
    // 区切りは空白ではなくNUL：IDに空白が混ざっても
    // guild/channel の境界が曖昧にならない。
    // ------------------
    return `${guildId ?? ''}\u0000${channelId}`;
  }

  list(guildId: string | null, channelId: string): Kind[] {
    return [...(this.rows.get(this.key(guildId, channelId)) ?? [])].sort();
  }

  subscribe(
    guildId: string | null,
    channelId: string,
    kind: Kind,
  ): {created: boolean} {
    const key = this.key(guildId, channelId);
    const set = this.rows.get(key) ?? new Set<Kind>();
    const created = !set.has(kind);
    set.add(kind);
    this.rows.set(key, set);
    return {created};
  }

  unsubscribe(guildId: string | null, channelId: string, kind: Kind): boolean {
    const key = this.key(guildId, channelId);
    const set = this.rows.get(key);
    if (!set) return false;
    const removed = set.delete(kind);
    // ------------------
    // 空になった行を残さない（チャンネル数だけ溜まる）。
    // ------------------
    if (set.size === 0) this.rows.delete(key);
    return removed;
  }

  channelsFor(kind: Kind): {guildId: string | null; channelId: string}[] {
    const out: {guildId: string | null; channelId: string}[] = [];
    for (const [key, kinds] of this.rows) {
      if (!kinds.has(kind)) continue;
      const sep = key.indexOf('\u0000');
      out.push({
        guildId: key.slice(0, sep) || null,
        channelId: key.slice(sep + 1),
      });
    }
    return out;
  }
}

/**
 * ----------------------------------------------------------------
 * Discord API向けスラッシュコマンド登録ペイロード
 * （PUT /applications/{id}/commands）。`kind` は自由文字列のまま：
 * Discordの選択肢は最大25件で種別は34件あるため、検証は
 * サーバー側で行う。handleBotCommandも同様にする。
 * ----------------------------------------------------------------
 */
export const BOT_COMMAND_DEFINITION = {
  name: 'atlas',
  description: 'ATLAS 通知・状況確認',
  options: [
    {type: 1, name: 'status', description: '情報源の状態と全体の要約'},
    {
      type: 1,
      name: 'events',
      description: '最新イベント一覧',
      options: [
        {
          type: 3,
          name: 'kind',
          description: '絞り込む種別（任意・正規種別名）',
          required: false,
        },
      ],
    },
    {
      type: 1,
      name: 'subscribe',
      description: 'このチャンネルで種別を購読する',
      options: [
        {
          type: 3,
          name: 'kind',
          description: '購読する種別（正規種別名）',
          required: true,
        },
      ],
    },
    {
      type: 1,
      name: 'unsubscribe',
      description: 'このチャンネルの種別の購読を解除する',
      options: [
        {
          type: 3,
          name: 'kind',
          description: '購読を解除する種別（正規種別名）',
          required: true,
        },
      ],
    },
    {type: 1, name: 'subscriptions', description: '現在の購読一覧'},
  ],
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * ------------------------------------------------------------------
 * Discordアプリケーションコマンドのinteractionペイロード
 * （{ data: { name: "atlas", options: [{ name, options: [...] }] } }）を
 * BotCommandへ解析する。それ以外にはエラー文字列を返す。
 * 不正な入力でも決して投げない（null要素・型違いを含む）。
 * ------------------------------------------------------------------
 */
export function parseBotCommand(
  payload: unknown,
): {ok: true; command: BotCommand} | {ok: false; error: string} {
  const data = isRecord(payload) ? payload.data : null;
  if (
    !isRecord(data) ||
    data.name !== 'atlas' ||
    !Array.isArray(data.options)
  ) {
    return {ok: false, error: 'unknown command'};
  }
  const sub = isRecord(data.options[0]) ? data.options[0] : null;
  const subOptions = Array.isArray(sub?.options)
    ? sub.options.filter(isRecord)
    : [];
  const kindOption = subOptions.find(o => o.name === 'kind');
  // ------------------
  // 種別名は短い識別子のはず。長大な文字列は応答への反響で
  // Discordの2000文字制限を超えるため、ここで頭打ちにする。
  // ------------------
  const kindRaw =
    typeof kindOption?.value === 'string'
      ? capCodePoints(kindOption.value.trim(), 64)
      : null;
  switch (sub?.name) {
    case 'status':
      return {ok: true, command: {name: 'status'}};
    case 'subscriptions':
      return {ok: true, command: {name: 'subscriptions'}};
    case 'events': {
      if (!kindRaw) {
        return {ok: true, command: {name: 'events', kind: null}};
      }
      const kind = canonicalKind(kindRaw);
      return {
        ok: true,
        command: kind
          ? {name: 'events', kind}
          : {name: 'events', kind: null, invalidKind: kindRaw},
      };
    }
    case 'subscribe':
    case 'unsubscribe':
      if (!kindRaw) return {ok: false, error: 'kind is required'};
      return {ok: true, command: {name: sub.name, kind: kindRaw}};
    default:
      return {
        ok: false,
        error: `unknown subcommand: ${capCodePoints(String(sub?.name), 64)}`,
      };
  }
}

/**
 * ------------------
 * interactionペイロードからの文脈（メンバー権限ビットフィールド）。
 * ------------------
 */
export function botContextFromInteraction(payload: unknown): BotCommandContext {
  const p = isRecord(payload) ? payload : {};
  const member = isRecord(p.member) ? p.member : {};
  const memberUser = isRecord(member.user) ? member.user : {};
  const user = isRecord(p.user) ? p.user : {};
  const idOf = (value: unknown): string =>
    typeof value === 'string' && value.length <= 32 ? value : '';
  // ------------------
  // ADMINISTRATOR（0x8）またはMANAGE_CHANNELS（0x10）。
  // 権限は符号なし十進文字列のはずで、"-1" のような値は
  // BigIntでは全ビットが立って管理者扱いになるため弾く。
  // ------------------
  let canManage = false;
  const permissions = member.permissions;
  if (typeof permissions === 'string' && /^\d{1,20}$/.test(permissions)) {
    const bits = BigInt(permissions);
    canManage = (bits & 0x8n) !== 0n || (bits & 0x10n) !== 0n;
  }
  return {
    guildId: idOf(p.guild_id) || null,
    channelId: idOf(p.channel_id),
    userId: idOf(memberUser.id) || idOf(user.id),
    canManageChannels: canManage,
  };
}

const PERMISSION_DENIED =
  '購読の変更には Discord の「チャンネルの管理」権限が必要です。';

/**
 * ------------------------------------------------------------------
 * ユーザー入力を応答文へ反響する際の整形：バッククォートで
 * コードスパンが壊れたり、メンション文字列が残ったりしないよう、
 * 制御文字と記号を落として短くする。
 * ------------------------------------------------------------------
 */
function echoKind(kind: string): string {
  return (
    capCodePoints(cleanEmbedText(kind).replace(/[`*_~|\\<>@#]/g, ''), 64) ||
    '（空）'
  );
}

function field(name: string, value: string, inline = true): DiscordEmbedField {
  return {name, value, inline};
}

function statusEmbed(data: BotDataSource): DiscordEmbed {
  const states = data.sourceStates().slice(0, 500);
  const counts: Record<SourceHealth, number> = {
    ok: 0,
    error: 0,
    unknown: 0,
    disabled: 0,
    'not-implemented': 0,
  };
  for (const s of states) {
    // ------------------
    // 不正な health 値で NaN や未知キーを作らない。
    // ------------------
    if (Object.hasOwn(counts, s.health)) counts[s.health]++;
    else counts.unknown++;
  }
  const attention = states.filter(s => s.health === 'error');
  const fields: DiscordEmbedField[] = [
    field(
      `情報源（全${states.length}経路）`,
      `正常 ${counts.ok} / 異常 ${counts.error} / 不明 ${counts.unknown}` +
        ` / 無効 ${counts.disabled}`,
      false,
    ),
  ];
  if (attention.length) {
    const rows = attention
      .slice(0, 10)
      .map(
        s =>
          `- ${cleanEmbedText(data.describeSource(s.sourceId).displayName)}: 異常`,
      );
    if (attention.length > 10) rows.push(`ほか${attention.length - 10}件`);
    fields.push(field('注意が必要な情報源', rows.join('\n'), false));
  }
  return enforceEmbedLimits({
    title: 'ATLAS 状況',
    color: counts.error === 0 ? 0x27ae60 : SEVERITY_COLOR_NUM.high,
    fields,
    footer: {text: 'ATLAS'},
  });
}

function eventsEmbed(events: AtlasEvent[]): DiscordEmbed {
  const shown = events.slice(0, 10);
  if (!shown.length) {
    return {
      title: '最新イベント',
      description: 'イベントはありません。',
      color: 0x2c3e50,
      footer: {text: 'ATLAS'},
    };
  }
  const lines = shown.map(
    e =>
      `${kindLabel(e.kind)} ${jstText(e.occurredAt ?? e.firstSeenAt)} ` +
      `${truncateEmbedText(cleanEmbedText(e.title) || '（無題）', 80)}`,
  );
  if (shown.some(e => e.kind === 'eew')) {
    lines.push(
      '※ 緊急地震速報は推定値です。公式発表を確認してください（本情報は非公式です）。',
    );
  }
  return enforceEmbedLimits({
    title: '最新イベント',
    description: truncateEmbedText(lines.join('\n'), 4000),
    color: 0x2c3e50,
    footer: {text: 'ATLAS'},
  });
}

/**
 * ------------------
 * handleBotCommandへ注入するデータ取得と購読ストア。
 * ------------------
 */
export interface BotDeps {
  data: BotDataSource;
  subscriptions: SubscriptionStore;
}

/**
 * ------------------
 * 解析済みコマンドを1件実行する。注入された依存に対して純粋。
 * ------------------
 */
export function handleBotCommand(
  command: BotCommand,
  ctx: BotCommandContext,
  deps: BotDeps,
): BotResponse {
  switch (command.name) {
    case 'status':
      return {embed: statusEmbed(deps.data), ephemeral: false};
    case 'events': {
      if (command.invalidKind) {
        return {
          content: `種別 \`${echoKind(command.invalidKind)}\` は対応する種別ではありません。`,
          ephemeral: true,
        };
      }
      const events = deps.data.listEvents({
        kind: command.kind ?? undefined,
        limit: 10,
      });
      return {embed: eventsEmbed(events), ephemeral: false};
    }
    case 'subscribe':
    case 'unsubscribe': {
      if (!ctx.canManageChannels) {
        return {content: PERMISSION_DENIED, ephemeral: true};
      }
      if (!ctx.channelId) {
        return {
          content: 'チャンネルを特定できないため購読を変更できません。',
          ephemeral: true,
        };
      }
      const kind = canonicalKind(command.kind);
      if (!kind) {
        return {
          content:
            `種別 \`${echoKind(command.kind)}\` は対応する種別ではありません。` +
            `指定できる種別: ${[...KINDS].sort().join(', ')}`,
          ephemeral: true,
        };
      }
      if (command.name === 'subscribe') {
        const {created} = deps.subscriptions.subscribe(
          ctx.guildId,
          ctx.channelId,
          kind,
          ctx.userId,
        );
        return created
          ? {
              content: `種別 \`${kind}\` の購読を開始しました。`,
              ephemeral: false,
            }
          : {content: `種別 \`${kind}\` は既に購読中です。`, ephemeral: true};
      }
      const removed = deps.subscriptions.unsubscribe(
        ctx.guildId,
        ctx.channelId,
        kind,
      );
      return removed
        ? {content: `種別 \`${kind}\` の購読を解除しました。`, ephemeral: false}
        : {content: `種別 \`${kind}\` は購読していません。`, ephemeral: true};
    }
    case 'subscriptions': {
      if (!ctx.channelId) {
        return {
          content: 'チャンネルを特定できないため購読を表示できません。',
          ephemeral: true,
        };
      }
      const kinds = deps.subscriptions.list(ctx.guildId, ctx.channelId);
      if (!kinds.length) {
        return {
          content:
            'このチャンネルは ATLAS の通知を購読していません。' +
            '`/atlas subscribe` で種別を指定してください。',
          ephemeral: false,
        };
      }
      return {
        content:
          'このチャンネルの購読種別:\n' +
          kinds.map(k => `- \`${k}\`（${kindLabel(k)}）`).join('\n'),
        ephemeral: false,
      };
    }
    default:
      // ------------------
      // 型上到達しない。未知コマンドは本人だけに知らせる。
      // ------------------
      return {content: '不明なコマンドです。', ephemeral: true};
  }
}
