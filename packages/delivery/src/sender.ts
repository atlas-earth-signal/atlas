import type {
  AtlasConfig,
  DeliveryJob,
  Lifecycle,
  Logger,
  Store,
} from '@atlas/core';
import type {DescribeSource} from './embed.ts';
import {
  eventCardFilename,
  renderAtlasEventCardSvg,
  shouldAttachFlashImage,
} from './image.ts';
import {replaceEmbedImage} from './message.ts';
import {tryRenderSvgPng} from './png.ts';

/**
 * ------------------------------------------------------------------
 * 配信ジョブ1件の実送信（HTTP）。delivery.ts のキュー管理から分離。
 *
 * 失敗の扱い：
 * - 429 は Retry-After ヘッダー（無ければ Discord の JSON
 *   retry_after）を尊重して再試行する。無視して指数バックオフ
 *   だけで叩き続けるとレート制限が長引く。
 * - 408・5xx・ネットワークエラー・タイムアウトは再試行可能。
 * - それ以外の 4xx（削除された webhook の 404、認証の 401 等）は
 *   再試行しても直らないため即座に失敗として確定する。
 * - 応答本文は必ず読み切るかキャンセルする（接続を掴んだままに
 *   しない）。エラー文からは URL を除去する：Discord webhook URL
 *   自体が秘密情報であり、lastError やログに残してはならない。
 * ------------------------------------------------------------------
 */

export interface FlashImageCacheEntry {
  svg: string;
  png: Uint8Array | null;
}

/**
 * ------------------
 * sendDeliveryJobの依存。画像キャッシュとPNG警告状態はバッチで共有する。
 * ------------------
 */
export interface SenderContext {
  config: AtlasConfig;
  store: Store;
  logger: Logger;
  fetchFn: typeof fetch;
  describeSource: DescribeSource;
  /**
   * ------------------
   * 同一イベント×遷移の画像をバッチ内で使い回す。
   * ------------------
   */
  imageCache: Map<string, Promise<FlashImageCacheEntry>>;
  /**
   * ------------------
   * PNG不可の警告を1回だけ出すための状態。
   * ------------------
   */
  pngWarned: {value: boolean};
  /**
   * ------------------
   * バックオフのジッタ用（テストで固定可能）。
   * ------------------
   */
  random: () => number;
}

/**
 * ------------------
 * 送信1回の結果。retryは待機秒数付きで呼び出し側が再試行を積む。
 * ------------------
 */
export type SendOutcome =
  | {kind: 'sent'}
  | {kind: 'failed'; message: string}
  | {kind: 'retry'; message: string; delaySec: number};

const MAX_RETRY_AFTER_SEC = 3600;

/**
 * ------------------------------------------------------------------
 * Retry-After（秒数または HTTP-date）と Discord の
 * retry_after（秒、小数可）から待機秒数を求める。
 * ------------------------------------------------------------------
 */
export function retryAfterSec(
  header: string | null,
  bodyText: string,
  nowMs: number,
): number | null {
  let sec: number | null = null;
  if (header) {
    const trimmed = header.trim();
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      sec = Number(trimmed);
    } else {
      const at = Date.parse(trimmed);
      if (!Number.isNaN(at)) sec = (at - nowMs) / 1000;
    }
  }
  if (sec === null && bodyText) {
    try {
      const parsed = JSON.parse(bodyText) as {retry_after?: unknown};
      if (
        typeof parsed.retry_after === 'number' &&
        Number.isFinite(parsed.retry_after)
      ) {
        sec = parsed.retry_after;
      }
    } catch {
      // ------------------
      // JSONでない本文は無視する。
      // ------------------
    }
  }
  if (sec === null || !Number.isFinite(sec)) return null;
  return Math.min(MAX_RETRY_AFTER_SEC, Math.max(0, sec));
}

/**
 * ------------------------------------------------------------------
 * エラー文の無害化：URL（webhook トークンを含み得る）と長大な
 * 文字列を落とす。lastError として永続化されるため。
 * ------------------------------------------------------------------
 */
export function sanitizeErrorMessage(message: string): string {
  return message
    .replace(/https?:\/\/[^\s"'<>]+/g, '[url]')
    .replace(/Bot\s+[A-Za-z0-9._-]+/g, 'Bot [token]')
    .slice(0, 300);
}

/**
 * ------------------
 * 指数バックオフ（ジッタ付き、上限30分）。
 * ------------------
 */
export function backoffSec(attempts: number, random: () => number): number {
  const base = Math.min(30 * 2 ** Math.max(1, attempts), 1800);
  // ------------------
  // 同じ出典のジョブが一斉に失敗した際、再試行時刻が揃って
  // 再びバーストにならないよう最大+25%のジッタを加える。
  // ------------------
  return Math.round(base * (1 + random() * 0.25));
}

function destinationOf(
  job: DeliveryJob,
  config: AtlasConfig,
): {url: string; headers: Record<string, string>} | {error: string} {
  const headers: Record<string, string> = {'User-Agent': 'ATLAS/2.0'};
  if (job.channel === 'discord') {
    return config.discordWebhookUrl
      ? {url: config.discordWebhookUrl, headers}
      : {error: 'no destination configured'};
  }
  if (job.channel === 'discord-bot') {
    const channelId =
      typeof job.metadata.channelId === 'string'
        ? job.metadata.channelId
        : null;
    // ------------------
    // channelId はURLパスへ入る。snowflake形式でない値は
    // パス操作（../等）でbotトークン付きリクエストの宛先を
    // 変え得るため、ここで弾く。
    // ------------------
    if (
      !config.discordBotToken ||
      !channelId ||
      !/^\d{5,20}$/.test(channelId)
    ) {
      return {error: 'no destination configured'};
    }
    headers.Authorization = `Bot ${config.discordBotToken}`;
    return {
      url: `https://discord.com/api/v10/channels/${channelId}/messages`,
      headers,
    };
  }
  return config.webhookUrl
    ? {url: config.webhookUrl, headers}
    : {error: 'no destination configured'};
}

async function flashImage(
  job: DeliveryJob,
  ctx: SenderContext,
): Promise<FlashImageCacheEntry | null> {
  const {config, store, logger} = ctx;
  if (!config.flashImageAttach || job.jobType !== 'event') return null;
  const event = store.getEvent(job.eventId);
  if (!event || !shouldAttachFlashImage(event.kind)) return null;
  const key = `${event.id}\u0000${job.transition}`;
  let cached = ctx.imageCache.get(key);
  if (!cached) {
    cached = (async () => {
      // ------------------
      // 遷移（速報/続報/解除）を渡す：添付画像にも状態ピルが要る。
      // 同じイベントの複数チャンネル分はこの1回を共有する
      // （PNGラスタライズは高価なため）。
      // ------------------
      const svg = renderAtlasEventCardSvg(
        event,
        ctx.describeSource,
        job.transition as Lifecycle,
      );
      const png =
        config.flashImagePng === 'auto'
          ? await tryRenderSvgPng(svg, {fontPath: config.flashFontPath})
          : null;
      if (config.flashImagePng === 'auto' && !png && !ctx.pngWarned.value) {
        ctx.pngWarned.value = true;
        logger.warn(
          'flash image PNG unavailable; attaching SVG instead ' +
            '(install fonts-noto-cjk or set ATLAS_FLASH_FONT_PATH)',
          {jobId: job.id},
        );
      }
      return {svg, png};
    })();
    ctx.imageCache.set(key, cached);
  }
  return cached;
}

/**
 * ------------------------------------------------------------------
 * ジョブを1回送信し、結果を返す。キュー状態の更新は呼び出し側。
 * 画像生成の失敗が配信を妨げることは決してない（テキストのみ送る）。
 * ------------------------------------------------------------------
 */
export async function sendDeliveryJob(
  job: DeliveryJob,
  ctx: SenderContext,
  now: Date,
): Promise<SendOutcome> {
  const {config, logger} = ctx;
  const destination = destinationOf(job, config);
  if ('error' in destination) {
    return {kind: 'failed', message: destination.error};
  }
  const headers = {...destination.headers};
  let body: string | FormData = job.payload;
  try {
    const image = await flashImage(job, ctx);
    if (image) {
      const event = ctx.store.getEvent(job.eventId)!;
      const filename = eventCardFilename(event, image.png ? 'png' : 'svg');
      if (job.channel === 'webhook') {
        const parsed = JSON.parse(job.payload) as Record<string, unknown>;
        parsed.image = image.png
          ? {
              format: 'png',
              pngBase64: Buffer.from(image.png).toString('base64'),
            }
          : {format: 'svg', svg: image.svg};
        body = JSON.stringify(parsed);
        headers['Content-Type'] = 'application/json';
      } else {
        const form = new FormData();
        form.set('payload_json', replaceEmbedImage(job.payload, filename));
        form.set(
          'files[0]',
          image.png
            ? new Blob([image.png as BlobPart], {type: 'image/png'})
            : new Blob([image.svg], {type: 'image/svg+xml'}),
          filename,
        );
        body = form;
      }
    } else {
      // ------------------
      // 添付無効化後に残った画像参照を外す。
      // ------------------
      if (job.channel !== 'webhook') {
        body = replaceEmbedImage(job.payload, null);
      }
      headers['Content-Type'] = 'application/json';
    }
  } catch (err) {
    logger.warn('flash image generation failed; delivering text only', {
      jobId: job.id,
      error: sanitizeErrorMessage(
        err instanceof Error ? err.message : String(err),
      ),
    });
    if (job.channel !== 'webhook') {
      body = replaceEmbedImage(job.payload, null);
    }
    headers['Content-Type'] = 'application/json';
  }

  let res: Response;
  try {
    res = await ctx.fetchFn(destination.url, {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    const message = sanitizeErrorMessage(
      err instanceof Error ? err.message : String(err),
    );
    return {
      kind: 'retry',
      message,
      delaySec: backoffSec(job.attempts + 1, ctx.random),
    };
  }

  if (res.ok) {
    // ------------------
    // 本文を読み切って接続を解放する。
    // ------------------
    await res.text().catch(() => '');
    return {kind: 'sent'};
  }
  // ------------------
  // エラー本文は上限付きで読む（retry_after の取得と接続解放）。
  // 本文そのものは秘密を含み得るため保存・記録しない。
  // ------------------
  const bodyText = (await res.text().catch(() => '')).slice(0, 4096);
  const message = `HTTP ${res.status}`;
  const retryable =
    res.status === 408 || res.status === 429 || res.status >= 500;
  if (!retryable) return {kind: 'failed', message};
  const wait = retryAfterSec(
    res.headers.get('retry-after'),
    bodyText,
    now.getTime(),
  );
  const delaySec = Math.max(
    backoffSec(job.attempts + 1, ctx.random),
    wait !== null ? Math.ceil(wait) : 0,
  );
  return {kind: 'retry', message, delaySec};
}
