import {
  formatJstDateTime,
  magnitudeTypeOf,
  reviewStatusLabelJa,
  reviewStatusOf,
  valueStatusNoteJa,
  type AtlasEvent,
  type Lifecycle,
} from '@atlas/core';
import {depthKmOf, magnitudeOf} from './card-content.ts';
import {
  cleanEmbedText,
  truncateEmbedText,
  type DescribeSource,
} from './embed.ts';
import {
  INTENSITY_LABELS,
  maxIntensityOf,
  tsunamiStatusOf,
  TSUNAMI_STATUS_LABEL_JA,
} from './intensity.ts';
import {kindLabel, transitionLabelOf} from './labels.ts';

/**
 * ------------------
 * 出典参照型の再公開（実体はembed.ts）。
 * ------------------
 */
export type {DescribeSource} from './embed.ts';

/**
 * ------------------------------------------------------------------
 * プレーンテキスト配信文（汎用 webhook 用）と Embed 画像参照の
 * 差し替え。delivery.ts（振り分け・集約）から分離。
 *
 * 上流由来の文字列（タイトル・地域・本文）は Embed と同じ整形を
 * 通す：メンション文字列や制御文字がプレーンテキスト経由で
 * そのまま届かないようにするため。数値は妥当性範囲を通った
 * ものだけを表示する（MNaN・約-10km 等を出さない）。
 * ------------------------------------------------------------------
 */

export function formatMessage(
  event: AtlasEvent,
  transition: Lifecycle,
  describeSource: DescribeSource,
): string {
  const src = describeSource(event.sourceId);
  const magType = magnitudeTypeOf(event.metadata);
  const reviewStatus = reviewStatusOf(event.metadata);
  const note = valueStatusNoteJa(event.kind, event.metadata);
  const intensity = maxIntensityOf(event);
  const tsunami = tsunamiStatusOf(event);
  const magnitude = magnitudeOf(event.magnitude);
  const depthKm = depthKmOf(event.depthKm);
  const region = cleanEmbedText(event.region);
  const occurred = formatJstDateTime(event.occurredAt);
  const detected = occurred ? null : formatJstDateTime(event.firstSeenAt);
  const lines = [
    `[${transitionLabelOf(transition)}] ` +
      `${cleanEmbedText(event.title) || kindLabel(event.kind)}`,
    intensity ? `最大震度: ${INTENSITY_LABELS[intensity]}` : null,
    tsunami && event.kind === 'quake'
      ? `津波: ${TSUNAMI_STATUS_LABEL_JA[tsunami]}`
      : null,
    region ? `地域: ${region}` : null,
    magnitude !== null
      ? `マグニチュード: M${magnitude}${magType ? `（${magType}）` : ''}`
      : null,
    reviewStatus ? `値の状態: ${reviewStatusLabelJa(reviewStatus)}` : null,
    depthKm !== null ? `深さ: 約${Math.round(depthKm)}km` : null,
    occurred
      ? `発生時刻: ${occurred}`
      : detected
        ? `検知時刻: ${detected}`
        : null,
    event.body ? truncateEmbedText(cleanEmbedText(event.body), 800) : null,
    event.sources && event.sources.length > 1
      ? `統合情報源: ${[
          ...new Set(
            event.sources.map(s => describeSource(s.sourceId).displayName),
          ),
        ].join(' / ')}`
      : null,
    note ? `※ ${note}` : null,
    src.attribution ?? `情報源: ${src.displayName}`,
  ].filter(Boolean);
  return lines.join('\n');
}

/**
 * ------------------------------------------------------------------
 * Discordペイロードのembed画像参照を実際の添付ファイル名へ合わせる。
 * filenameがnullなら参照を外す（壊れたattachment://を残さない）。
 * ファイル名は添付名として安全な文字だけを通す。
 * ------------------------------------------------------------------
 */
export function replaceEmbedImage(
  payload: string,
  filename: string | null,
): string {
  const safe =
    filename && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(filename) ? filename : null;
  try {
    const parsed = JSON.parse(payload) as {
      embeds?: {image?: {url: string}}[];
    };
    if (!Array.isArray(parsed.embeds)) return payload;
    for (const embed of parsed.embeds) {
      if (!embed || typeof embed !== 'object') continue;
      if (safe) embed.image = {url: `attachment://${safe}`};
      else delete embed.image;
    }
    return JSON.stringify(parsed);
  } catch {
    return payload;
  }
}
