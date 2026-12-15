import {valueStatusNoteJa, type AtlasEvent, type Lifecycle} from '@atlas/core';
import {
  changeNoteOf,
  factChips,
  finiteNumber,
  fitSupplement,
  guidanceSentences,
  headlineOf,
  intensityDescriptionOf,
  isClosedCardEvent,
  isClosedEvent,
  primaryMetricOf,
  subtitleOf,
  summarizeRegion,
  supplementSentences,
  timeLabelOf,
  type EventCardInput,
  type PrimaryMetric,
} from './card-content.ts';
import {mapSvg, textColorOn} from './card-map.ts';
import {kindLabel, severityColorOf, statusLabelFor} from './labels.ts';
import {renderQuakeDistributionSvg} from './quake-map.ts';
import {
  cleanText,
  escapeXml,
  fitFont,
  FONT_STACK,
  formatJstShort,
  textEm,
  wrapText,
} from './text.ts';

/**
 * ------------------
 * 速報画像まわりの公開API（実体はlabels/intensity/card-content等）。
 * ------------------
 */
export {
  FLASH_IMAGE_KINDS,
  KIND_LABELS,
  kindLabel,
  shouldAttachFlashImage,
  statusLabel,
  statusLabelFor,
} from './labels.ts';
export {
  INTENSITY_COLORS,
  INTENSITY_LABELS,
  maxIntensityOf,
  normalizeIntensity,
} from './intensity.ts';
export {
  changeNoteOf,
  fitSupplement,
  guidanceSentences,
  headlineOf,
  intensityDescriptionOf,
  isClosedCardEvent,
  isClosedEvent,
  primaryMetricOf,
  summarizeRegion,
  supplementSentences,
  timeLabelOf,
  type EventCardInput,
  type PrimaryMetric,
} from './card-content.ts';
export {highlightedPrefectures, intensityAreasOf} from './card-map.ts';
export {escapeXml, formatJst, formatJstShort, wrapText} from './text.ts';

/**
 * ------------------------------------------------------------------
 * 依存なしSVGイベントカードとしての速報画像。
 *
 * デザイン方針は「3秒で分かる」こと。同じ事実を繰り返さず、
 * 内部用語（重要度/新規）も使わない。このレイアウトは上部帯で
 * 何が・どこで・どれくらい・
 * いつに答え、それ以外には答えない：種別チップ + 読者向け状態
 * （速報/続報/解除）、短い見出し（場所または現象、事実を捏造せず導出）、
 * 種別ごとの主要指標パネル1つ（最大震度 / 予想される津波の
 * 高さ / 警戒レベル / M）、優先順の事実チップ数件、そして情報を
 * 追加する文だけを載せる補足ボックス（行動指針、津波の見通し）—
 * 完全な文であり、「…」で切り捨てない。重要度は内部ラベルではなく
 * 色で示す。最小フォントサイズ：見出し58、パネル値66、補足27、
 * フッター20、地図ラベル16 — 見出し、場所、主要指標がDiscord
 * サムネイル幅（約400px、すなわち1/3スケール）でも読めるように。
 *
 * 国内地図は震度分布図と同じ市区町村ポリゴン（国土数値情報
 * N03、CC BY 4.0）を基盤に描く。別出典の都道府県ポリゴンを
 * 重ねると塗り・強調と県境・海岸線の輪郭が数pxずれて二重線や
 * 白い隙間になるため、陸地・県境・海岸線まで全て市区町村
 * ポリゴンから導出し、全種別で輪郭を一致させる。海外地図は
 * Natural Earth形状（パブリックドメイン。geo-data.ts参照）を
 * 描く：対象都道府県は斜線と輪郭で示し（凡例「対象地域」、
 * 気象庁震度色と混同できないパターン）、震源には引き出し線付き
 * 地域ラベルを付け、ラベルは予約領域（概観、スケールバー、方位矢印、
 * 震源ラベル）との衝突をチェックし、震度凡例は地図内に押し込まず
 * 地図の下に実寸で置く。観測点ごとの震度セルは再現しない：
 * 取り込みはまだ構造化された観測点震度を持たない
 * （docs/known-limitations.md 参照）。都道府県が色付けされるのは、
 * 出典が metadata.intensityAreas に地域別震度を提供する場合のみ。
 *
 * Discordインラインプレビュー用のPNGラスタライズは png.ts にある
 * （任意の @resvg/resvg-js + CJKフォント。どちらか利用できなければSVG
 * フォールバック）。呼び出し側は画像生成をベストエフォートとして扱う：
 * 失敗時はテキストのみ配信する。
 *
 * モジュール分割：載せる事実の導出は card-content.ts、地図は
 * card-map.ts、震度分布図は quake-map.ts、共通基盤は labels.ts /
 * intensity.ts / text.ts。本ファイルはカードのレイアウト描画と
 * 公開APIの再エクスポートを担う。
 * ------------------------------------------------------------------
 */

export interface EventCardOptions {
  transition?: Lifecycle;
  /**
   * ------------------
   * 出典表示名（describeSource経由で取り込みカタログから）。
   * ------------------
   */
  sourceName?: string | null;
  /**
   * ------------------
   * 帰属行。存在すればフッターに表示。
   * ------------------
   */
  attribution?: string | null;
  width?: number;
  height?: number;
}

/**
 * ------------------
 * 速報カードの既定幅（px）。Discordサムネイルでも読める1200。
 * ------------------
 */
export const EVENT_CARD_WIDTH = 1200;
/**
 * ------------------
 * 速報カードの既定高さ（px）。1200x675の16:9。
 * ------------------
 */
export const EVENT_CARD_HEIGHT = 675;

/**
 * ------------------
 * カード寸法の検証（有限・正・上限内）。
 * ------------------
 */
function dimensionOf(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return Math.min(2400, Math.max(200, Math.round(value)));
}

/**
 * ----------------------------------------------------------------
 * 1イベントを独立SVGカードとして描画する（既定1200x675）。
 * 純粋かつ同期的。奇妙な入力でも決して投げない（欠落フィールドは
 * 省略、長文は折り返し、マークアップはエスケープ）。
 * ----------------------------------------------------------------
 */
export function renderEventCardSvg(
  input: EventCardInput,
  opts: EventCardOptions = {},
): string {
  // ------------------
  // 遷移が復旧・終了なら、保存状態が未設定でも終了状態として描く。
  // 逆に保存状態が終了済みなら、遷移指定が無くても終了として描く。
  // ------------------
  const event: EventCardInput =
    opts.transition === 'recovered' && !isClosedEvent(input)
      ? {...input, status: 'resolved'}
      : opts.transition === 'expired' && !isClosedEvent(input)
        ? {...input, status: 'expired'}
        : input;
  // ------------------
  // 観測点別震度のある国内地震は震度分布図形式で描く。
  // 描けない場合（分布なし・海外・位置なし）は通常カードへ戻る。
  // ------------------
  const distribution = renderQuakeDistributionSvg(event, {
    sourceName: opts.sourceName,
    attribution: opts.attribution,
    valueNote: valueStatusNoteJa(event.kind, event.metadata),
    width: opts.width,
    height: opts.height,
  });
  if (distribution) return distribution;
  // ------------------
  // 寸法は有限な範囲へ収める。NaN・負値・巨大値はレイアウト計算と
  // SVG容量を壊すため、既定寸法へ戻すか上限で切る。
  // ------------------
  const W = dimensionOf(opts.width, EVENT_CARD_WIDTH);
  const H = dimensionOf(opts.height, EVENT_CARD_HEIGHT);
  // ------------------
  // 終了状態は重要度色ではなく復旧・解除の緑で示す。
  // ------------------
  const sevColor = isClosedCardEvent(event)
    ? '#27ae60'
    : severityColorOf(event.severity);
  const lat = finiteNumber(event.latitude);
  const lon = finiteNumber(event.longitude);
  const hasMap =
    lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  const headline = headlineOf(event);
  const primary = primaryMetricOf(event);
  let subtitle = subtitleOf(event, headline);
  const regionText = summarizeRegion(event.region) ?? '';
  if (!primary && regionText && !headline.includes(regionText) && subtitle) {
    // ------------------
    // 下の地域パネルが地域を担う。繰り返さない。
    // ------------------
    subtitle = subtitle.replace(regionText, '').trim() || null;
  }
  const changeNote = changeNoteOf(event);
  const status =
    changeNote && changeNote.label !== '続報'
      ? changeNote.label
      : statusLabelFor(
          event.kind,
          opts.transition ??
            (isClosedCardEvent(event)
              ? event.status === 'resolved'
                ? 'recovered'
                : 'expired'
              : undefined),
        );
  const closedCard = isClosedCardEvent(event);
  const targetDate =
    typeof event.metadata?.targetDate === 'string'
      ? event.metadata.targetDate
      : typeof event.metadata?.validDate === 'string'
        ? event.metadata.validDate
        : null;
  const occurred = formatJstShort(
    closedCard
      ? (event.updatedAt ?? event.occurredAt)
      : (targetDate ?? event.occurredAt),
  );
  const timeLabel = timeLabelOf(event);
  const when = occurred
    ? `${timeLabel} ${occurred}`
    : formatJstShort(event.firstSeenAt)
      ? `検知 ${formatJstShort(event.firstSeenAt)}`
      : null;

  const pad = 40;
  const mapW = hasMap ? 512 : 0;
  const mapX = W - pad - mapW;
  const textW = hasMap ? mapX - pad - 36 : W - pad * 2;
  const footerLineY = H - 45;
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" ` +
      `viewBox="0 0 ${W} ${H}" font-family="${FONT_STACK}">`,
    `<rect width="${W}" height="${H}" fill="#16283f"/>`,
    `<rect width="${W}" height="14" fill="${sevColor}"/>`,
  ];

  // ------------------
  // ヘッダー：種別チップ + 読者向け状態 + 時刻。重要度は帯/チップの
  // 色であり、内部ラベルではない。
  // ------------------
  const chip = kindLabel(event.kind);
  const statusW = status ? 36 + textEm(status) * 26 : 0;
  let chipFont = 29;
  let timeFont = 30;
  const headerWidth = () =>
    40 +
    textEm(chip) * chipFont +
    (status ? 16 + statusW : 0) +
    (when ? 16 + textEm(when) * timeFont : 0);
  while (headerWidth() > textW && timeFont > 22) timeFont -= 2;
  while (headerWidth() > textW && chipFont > 22) chipFont -= 1;
  const chipW = 40 + textEm(chip) * chipFont;
  parts.push(
    `<rect x="${pad}" y="34" width="${chipW.toFixed(0)}" height="52" rx="11" ` +
      `fill="${sevColor}"/>`,
    `<text x="${pad + chipW / 2}" y="70" font-size="${chipFont}" font-weight="bold" ` +
      `text-anchor="middle" fill="${textColorOn(sevColor)}">${escapeXml(chip)}</text>`,
  );
  let headerX = pad + chipW + 16;
  if (status) {
    parts.push(
      `<rect x="${headerX}" y="38" width="${statusW.toFixed(0)}" height="44" rx="22" ` +
        'fill="none" stroke="#9db8d2" stroke-width="2"/>',
      `<text x="${headerX + statusW / 2}" y="69" font-size="26" font-weight="bold" ` +
        `text-anchor="middle" fill="#d7e3f2">${escapeXml(status)}</text>`,
    );
    headerX += statusW + 16;
  }
  if (when) {
    parts.push(
      `<text x="${pad + textW}" y="70" font-size="${timeFont}" font-weight="bold" ` +
        `text-anchor="end" fill="#ffffff">${escapeXml(when)}</text>`,
    );
  }

  // ------------------
  // 見出し：場所または現象、列が許す限り大きく。切り捨てる前に
  // 見出しを縮小し（3行目を許し）、42pxの完全な見出しは
  // 「…」で終わる60px見出しより多くを伝える。
  // ------------------
  let headlineFont = hasMap ? 60 : 74;
  const minHeadlineFont = hasMap ? 42 : 44;
  let headlineLines = wrapText(headline, textW / headlineFont, 3, true);
  // ------------------
  // 巨大な3行より完全な2行を優先。
  // ------------------
  while (
    headlineFont > minHeadlineFont &&
    (headlineLines.length > 2 ||
      headlineLines.some(
        l => l.endsWith('…') || textEm(l) * headlineFont > textW,
      ))
  ) {
    headlineFont -= 4;
    headlineLines = wrapText(headline, textW / headlineFont, 3, true);
  }
  // ------------------
  // 病的なタイトルへの最終手段：「…」を表示するより、句読点境界で
  // 末尾節を落とす。
  // ------------------
  if (headlineLines.some(l => l.endsWith('…'))) {
    const cut = headline.split(/[（(、]/)[0]!.trim();
    if (cut && cut !== headline) {
      headlineLines = wrapText(cut, textW / headlineFont, 3, true);
    }
  }
  let cursorY = hasMap ? 160 : 176;
  headlineLines.forEach((line, i) => {
    parts.push(
      `<text x="${pad}" y="${cursorY + i * (headlineFont + 10)}" ` +
        `font-size="${headlineFont}" font-weight="bold" fill="#ffffff">` +
        `${escapeXml(line)}</text>`,
    );
  });
  cursorY += (headlineLines.length - 1) * (headlineFont + 10);

  if (subtitle) {
    cursorY += 50;
    const subLines = wrapText(subtitle, textW / 30, 2);
    subLines.forEach((line, i) => {
      parts.push(
        `<text x="${pad}" y="${cursorY + i * 38}" font-size="30" font-weight="bold" fill="#bcd2ea">` +
          `${escapeXml(line)}</text>`,
      );
    });
    cursorY += (subLines.length - 1) * 38;
  }

  // ------------------
  // 主要指標パネル + 事実チップ。指標がなく地域がある場合、
  // 「どこで」に視覚的錨が残るよう地域自体がパネルになる
  // （例：気象警報）。
  // ------------------
  cursorY += 24;
  const panelY = cursorY;
  const panelH = hasMap
    ? headlineLines.length > 2
      ? 104
      : 132
    : subtitle
      ? 132
      : 160;
  const regionPanel: PrimaryMetric | null =
    !primary && regionText && !headline.includes(regionText)
      ? {
          label: '対象地域',
          value: regionText,
          color: sevColor,
        }
      : null;
  const panel = primary ?? regionPanel;
  const chips = factChips(event, headline, subtitle, panel, hasMap);
  if (panel) {
    const panelW =
      chips.length === 0
        ? Math.min(textW, hasMap ? 380 : 560)
        : hasMap
          ? 264
          : 340;
    const fg = textColorOn(panel.color);
    const panelLabel = fitFont(panel.label, panelW - 40, 23, 16);
    const panelValue = fitFont(
      panel.value,
      panelW - 40,
      panelH < 120 ? 38 : panelH < 140 ? 46 : 72,
      22,
    );
    parts.push(
      `<rect x="${pad}" y="${panelY}" width="${panelW}" height="${panelH}" rx="14" ` +
        `fill="${panel.color}"/>`,
      `<text x="${pad + 24}" y="${panelY + 42}" font-size="${panelLabel.font}" font-weight="bold" ` +
        `fill="${fg}">${escapeXml(panelLabel.text)}</text>`,
      `<text x="${pad + 24}" y="${panelY + panelH - 26}" font-size="${panelValue.font}" ` +
        `font-weight="bold" fill="${fg}">${escapeXml(panelValue.text)}</text>`,
    );
    const chipAreaX = pad + panelW + 18;
    const chipAreaW = pad + textW - chipAreaX;
    const cols = hasMap ? 2 : Math.min(3, Math.max(1, chips.length));
    const chipW2 = (chipAreaW - (cols - 1) * 12) / cols;
    const chipH = hasMap ? 68 : 82;
    chips.forEach((fact, i) => {
      const cx = chipAreaX + (i % cols) * (chipW2 + 12);
      const cy = panelY + Math.floor(i / cols) * (chipH + 12);
      const chipLabel = fitFont(fact.label, chipW2 - 24, 19, 16);
      const chipValue = fitFont(fact.value, chipW2 - 24, 30, 18);
      parts.push(
        `<rect x="${cx.toFixed(0)}" y="${cy}" width="${chipW2.toFixed(0)}" height="${chipH}" ` +
          'rx="10" fill="#1e3a5c"/>',
        `<text x="${(cx + 14).toFixed(0)}" y="${cy + 25}" font-size="${chipLabel.font}" font-weight="bold" fill="#8fb0cf">` +
          `${escapeXml(chipLabel.text)}</text>`,
        `<text x="${(cx + 14).toFixed(0)}" y="${cy + chipH - 10}" font-size="${chipValue.font}" ` +
          `font-weight="bold" fill="#eef4fb">${escapeXml(chipValue.text)}</text>`,
      );
    });
    const chipRows = chips.length ? Math.ceil(chips.length / cols) : 0;
    cursorY =
      panelY + Math.max(panelH, chipRows ? chipRows * (chipH + 12) - 12 : 0);
  } else if (chips.length) {
    const cols = Math.min(hasMap ? 2 : 4, chips.length);
    const chipW2 = (textW - (cols - 1) * 14) / cols;
    chips.forEach((fact, i) => {
      const cx = pad + (i % cols) * (chipW2 + 14);
      const cy = panelY + Math.floor(i / cols) * 96;
      const chipLabel = fitFont(fact.label, chipW2 - 28, 20, 16);
      const chipValue = fitFont(fact.value, chipW2 - 28, 32, 18);
      parts.push(
        `<rect x="${cx.toFixed(0)}" y="${cy}" width="${chipW2.toFixed(0)}" height="84" ` +
          'rx="11" fill="#1e3a5c"/>',
        `<text x="${(cx + 16).toFixed(0)}" y="${cy + 32}" font-size="${chipLabel.font}" font-weight="bold" fill="#8fb0cf">` +
          `${escapeXml(chipLabel.text)}</text>`,
        `<text x="${(cx + 16).toFixed(0)}" y="${cy + 70}" font-size="${chipValue.font}" ` +
          `font-weight="bold" fill="#eef4fb">${escapeXml(chipValue.text)}</text>`,
      );
    });
    cursorY = panelY + Math.ceil(chips.length / cols) * 96 - 12;
  }

  // ------------------
  // 補足ボックス：行動/見通し文のみ、完全な文、内容に合わせた
  // サイズ（空の板なし）。該当すれば震度説明行を付け、読者が
  // 数値の実務的意味を知れるようにする。
  // ------------------
  const boxY = cursorY + 20;
  // ------------------
  // 地図なし時は文字を大きくし、下半分の空きを内容で埋める。
  // ------------------
  const supplementFont = hasMap ? 27 : 36;
  const supplementLineH = hasMap ? 38 : 54;
  const availableH = footerLineY - 18 - boxY;
  if (availableH >= 70) {
    const description = intensityDescriptionOf(event);
    const maxLines = Math.floor((availableH - 34) / supplementLineH);
    const descLines = description
      ? wrapText(description, (textW - 52) / (supplementFont - 3), 2, true)
          .filter(l => !l.endsWith('…'))
          .slice(0, Math.max(0, maxLines))
      : [];
    const sentences = supplementSentences(event);
    if (sentences.length === 0) {
      sentences.push(...guidanceSentences(event));
    } else if (event.kind === 'evacuation') {
      // ------------------
      // レベル番号だけでは読者に何をすべきか伝わらない。本文と並べて
      // 公式の意味を常に対にする。
      // ------------------
      const meaning = guidanceSentences(event)[0];
      if (meaning && !sentences.some(s => s.includes(meaning.slice(0, 8)))) {
        sentences.unshift(meaning);
        // ------------------
        // ほぼ重複する汎用行動文を落とす。
        // ------------------
        for (let i = sentences.length - 1; i > 0; i--) {
          if (/危険な場所から避難|全員避難/.test(sentences[i]!)) {
            sentences.splice(i, 1);
          }
        }
      }
    }
    // ------------------
    // 文を落とす前に補足テキストを少し縮小する：24pxの完全な文は
    // 27pxで落とした事実に勝る。
    // ------------------
    let suppFont = supplementFont;
    let lines = fitSupplement(
      sentences,
      (textW - 52) / suppFont,
      Math.max(0, maxLines - descLines.length),
    );
    while (
      suppFont > 22 &&
      lines.join('').length < sentences.join('').length * 0.85
    ) {
      suppFont -= 2;
      lines = fitSupplement(
        sentences,
        (textW - 52) / suppFont,
        Math.max(0, maxLines - descLines.length),
      );
    }
    const totalLines = lines.length + descLines.length;
    if (totalLines > 0) {
      // ------------------
      // 地図がなければ補足パネルはフッターまで伸び、下半分が
      // 空の背景にならない。
      // ------------------
      const boxH = hasMap
        ? totalLines * supplementLineH + 34
        : Math.max(totalLines * supplementLineH + 34, availableH);
      parts.push(
        `<rect x="${pad}" y="${boxY}" width="${textW}" height="${boxH}" rx="12" ` +
          'fill="#1b3350"/>',
        `<rect x="${pad}" y="${boxY}" width="7" height="${boxH}" rx="3" ` +
          `fill="${sevColor}"/>`,
      );
      const textTop =
        boxY + 44 + Math.max(0, (boxH - 34 - totalLines * supplementLineH) / 2);
      lines.forEach((line, i) => {
        parts.push(
          `<text x="${pad + 28}" y="${textTop + i * supplementLineH}" ` +
            `font-size="${suppFont}" fill="#e6eff9">${escapeXml(line)}</text>`,
        );
      });
      descLines.forEach((line, i) => {
        parts.push(
          `<text x="${pad + 28}" ` +
            `y="${textTop + (lines.length + i) * supplementLineH}" ` +
            `font-size="${supplementFont - 3}" fill="#9db8d2">${escapeXml(line)}</text>`,
        );
      });
    }
  }

  if (hasMap) {
    parts.push(mapSvg(event, lat!, lon!, mapX, 128, mapW, 412));
  }

  // ------------------
  // フッター：帰属（複数提供者が要求）+ 免責。
  // ------------------
  const disclaimer = valueStatusNoteJa(event.kind, event.metadata);
  const rawAttribution = cleanText(opts.attribution);
  const attribution =
    rawAttribution.length > 42
      ? rawAttribution.split(/[（(、]/)[0]!.trim() || rawAttribution
      : rawAttribution;
  const sourceLine =
    attribution ||
    (cleanText(opts.sourceName)
      ? `情報源: ${cleanText(opts.sourceName)}`
      : null);
  let footerLeft = [sourceLine, disclaimer].filter(Boolean).join('　｜　');
  if (disclaimer && textEm(footerLeft) * 16 > W - pad * 2 - 130) {
    // ------------------
    // 免責は長い帰属に勝つ：どちらかを文途中で切り捨てるより
    // 帰属行を省略する方がよい（出典名は配信テキスト/コンソールに
    // 依然現れる）。
    // ------------------
    footerLeft = disclaimer;
  }
  parts.push(
    `<line x1="${pad}" y1="${footerLineY}" x2="${W - pad}" y2="${footerLineY}" ` +
      'stroke="#33506e"/>',
  );
  if (footerLeft) {
    // ------------------
    // 帰属+免責は両方残らなければならない：長い帰属の陰で免責を
    // 切り捨てず、縮小する。
    // ------------------
    const footer = fitFont(footerLeft, W - pad * 2 - 130, 20, 16);
    parts.push(
      `<text x="${pad}" y="${footerLineY + 30}" font-size="${footer.font}" font-weight="bold" fill="#9db8d2">` +
        `${escapeXml(footer.text)}</text>`,
    );
  }
  parts.push(
    `<text x="${W - pad}" y="${footerLineY + 30}" font-size="22" font-weight="bold" ` +
      'letter-spacing="1" text-anchor="end" fill="#d7e3f2">ATLAS</text>',
    '</svg>',
  );
  return parts.join('\n');
}

/**
 * ------------------
 * 保存済みイベント + describeSource参照用の便宜ラッパー。
 * ------------------
 */
export function renderAtlasEventCardSvg(
  event: AtlasEvent,
  describeSource: (sourceId: string) => {
    displayName: string;
    attribution: string | null;
  },
  transition?: Lifecycle,
): string {
  const src = describeSource(event.sourceId);
  return renderEventCardSvg(event, {
    transition,
    sourceName: src.displayName,
    attribution: src.attribution,
  });
}

/**
 * ------------------
 * 添付ファイル名 atlas-<種別>.<拡張子>。種別は安全な文字だけに落とす。
 * ------------------
 */
export function eventCardFilename(
  event: {kind: string},
  format: 'svg' | 'png' = 'svg',
): string {
  // ------------------
  // 種別は本来正規の識別子だが、添付ファイル名へ直接入るため
  // 安全な文字だけに落とす（パス区切りや空白を持ち込まない）。
  // ------------------
  const kind = event.kind.replace(/[^A-Za-z0-9-]/g, '-') || 'event';
  return `atlas-${kind}.${format}`;
}
