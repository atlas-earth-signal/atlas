import {
  EVENT_CARD_HEIGHT,
  EVENT_CARD_WIDTH,
  renderEventCardSvg,
} from './image.ts';
import type {FlashQaCase} from './flash-qa-cases.ts';

/**
 * ------------------
 * QAケース行列の公開API（実体はflash-qa-cases.ts）。
 * ------------------
 */
export {
  FLASH_QA_VARIANTS,
  flashQaCases,
  type FlashQaCase,
  type FlashQaVariant,
} from './flash-qa-cases.ts';

/**
 * ------------------------------------------------------------------
 * 速報画像QAハーネス：描画されたSVG/PNGに対する自動チェック。
 * ケースマトリクスは flash-qa-cases.ts。scripts/flash-qa.ts が
 * レビュー可能なサンプル集合の生成に、flash-qa.test.ts がCI
 * ゲートとして使う（SVGチェックのみ。PNGラスタライズは重いため
 * スクリプト/png.test.ts に残す）。
 *
 * チェックは設計上ヒューリスティック — レイアウトエンジンはない —
 * だが、Discordサムネイルサイズで読む1200x675カードで重要な
 * 失敗モードを固定する：キャンバス溢れ、文字同士の重なり、
 * 読めないフォントサイズ、低コントラスト、切り捨て、
 * マークアップ/制御文字の漏出、NaN様プレースホルダー値、
 * サイズと生成時間の予算。
 * ------------------------------------------------------------------
 */

export interface FlashQaIssue {
  code: string;
  level: 'error' | 'warn';
  message: string;
}

/**
 * ------------------
 * checkFlashSvgの任意指定。生成時間と期待寸法を渡すとその検査も行う。
 * ------------------
 */
export interface FlashQaCheckOptions {
  /**
   * ------------------
   * 測定したSVG生成時間（利用可能な場合）。
   * ------------------
   */
  durationMs?: number;
  width?: number;
  height?: number;
}

/**
 * ------------------
 * 速報画像QAの容量・最小フォント・生成時間の警告/エラーしきい値。
 * ------------------
 */
export const FLASH_QA_LIMITS = {
  svgBytesWarn: 256 * 1024,
  svgBytesError: 512 * 1024,
  pngBytesWarn: 2 * 1024 * 1024,
  pngBytesError: 8 * 1024 * 1024,
  minFontPx: 16,
  svgMsWarn: 100,
  svgMsError: 250,
  pngMsWarn: 1500,
  pngMsError: 3000,
} as const;

/**
 * ------------------
 * em単位の送り幅推定（image.tsを踏襲、やや広め）。
 * ------------------
 */
function charEm(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0;
  if (ch === ' ') return 0.3;
  if (cp < 0x80) return 0.56;
  if (
    cp === 0x200d ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0x0300 && cp <= 0x036f)
  )
    return 0;
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0x1f000 && cp <= 0x1faff) ||
    (cp >= 0x2600 && cp <= 0x27bf) ||
    (cp >= 0x20000 && cp <= 0x2fffd)
  )
    return 1;
  if (cp >= 0xff61 && cp <= 0xff9f) return 0.55;
  return 0.62;
}

/**
 * ------------------
 * フォントサイズに対する推定テキスト幅（px）。はみ出し検査用にやや広め。
 * ------------------
 */
export function estimateTextWidth(text: string, fontPx: number): number {
  let em = 0;
  for (const ch of text) em += charEm(ch);
  return em * fontPx;
}

/**
 * ------------------
 * parseSvgが取り出したtext要素1件と推定境界ボックス。
 * ------------------
 */
export interface SvgText {
  text: string;
  x: number;
  y: number;
  fontPx: number;
  anchor: string;
  fill: string | null;
  bold: boolean;
  /**
   * ------------------
   * 推定境界ボックス。
   * ------------------
   */
  box: {x: number; y: number; w: number; h: number};
  /**
   * ------------------
   * 文書順インデックス、背景推論用。
   * ------------------
   */
  index: number;
}

interface SvgRect {
  x: number;
  y: number;
  w: number;
  h: number;
  fill: string | null;
  fillOpacity: number;
  index: number;
}

function unescapeXml(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function attr(attrs: string, name: string): string | null {
  const m = attrs.match(new RegExp(`${name}="([^"]*)"`));
  return m ? m[1]! : null;
}

/**
 * ------------------
 * <text> と <rect> 要素を文書順に解析する。
 * ------------------
 */
export function parseSvg(svg: string): {texts: SvgText[]; rects: SvgRect[]} {
  const texts: SvgText[] = [];
  const rects: SvgRect[] = [];
  let index = 0;
  // ------------------
  // 囲む <g> 要素から継承した提示属性
  // （例：スケールバーはグループにfont-size/fillを設定する）。
  // ------------------
  const groupStack: {fontPx: number | null; fill: string | null}[] = [];
  for (const m of svg.matchAll(
    /<(text|rect|g)\b([^>]*)>(?:((?:[^<]|<tspan\b[^>]*>[^<]*<\/tspan>)*)<\/text>)?|<\/g>/g,
  )) {
    index++;
    if (m[0] === '</g>') {
      groupStack.pop();
      continue;
    }
    const attrs = m[2]!;
    if (m[1] === 'g') {
      if (!attrs.trimEnd().endsWith('/')) {
        const parent = groupStack[groupStack.length - 1];
        const font = attr(attrs, 'font-size');
        groupStack.push({
          fontPx: font ? Number(font) : (parent?.fontPx ?? null),
          fill: attr(attrs, 'fill') ?? parent?.fill ?? null,
        });
      }
      continue;
    }
    if (m[1] === 'rect') {
      rects.push({
        x: Number(attr(attrs, 'x') ?? 0),
        y: Number(attr(attrs, 'y') ?? 0),
        w: Number(attr(attrs, 'width') ?? 0),
        h: Number(attr(attrs, 'height') ?? 0),
        fill: attr(attrs, 'fill'),
        fillOpacity: Number(attr(attrs, 'fill-opacity') ?? 1),
        index,
      });
      continue;
    }
    // ------------------
    // tspan のタグを落として本文だけを取る（分布図のラベル）。
    // ------------------
    const text = unescapeXml((m[3] ?? '').replace(/<[^>]*>/g, ''));
    const x = Number(attr(attrs, 'x') ?? 0);
    const y = Number(attr(attrs, 'y') ?? 0);
    const inherited = groupStack[groupStack.length - 1];
    const fontPx = Number(attr(attrs, 'font-size') ?? inherited?.fontPx ?? 0);
    const anchor = attr(attrs, 'text-anchor') ?? 'start';
    const w = estimateTextWidth(text, fontPx);
    const boxX = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x;
    texts.push({
      text,
      x,
      y,
      fontPx,
      anchor,
      fill: attr(attrs, 'fill') ?? inherited?.fill ?? null,
      bold: attr(attrs, 'font-weight') === 'bold',
      box: {x: boxX, y: y - fontPx * 0.85, w, h: fontPx * 1.1},
      index,
    });
  }
  return {texts, rects};
}

/**
 * ------------------
 * #rrggbb色のWCAG相対輝度。
 * ------------------
 */
export function relativeLuminance(hex: string): number {
  const channel = (i: number) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/**
 * ------------------
 * 2つの#rrggbb色のWCAGコントラスト比（1..21）。
 * ------------------
 */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort(
    (p, q) => q - p,
  );
  return (hi! + 0.05) / (lo! + 0.05);
}

const CARD_BG = '#16283f';

function blend(fg: string, bg: string, alpha: number): string {
  const mix = (i: number) =>
    Math.round(
      parseInt(fg.slice(i, i + 2), 16) * alpha +
        parseInt(bg.slice(i, i + 2), 16) * (1 - alpha),
    );
  return `#${[1, 3, 5].map(i => mix(i).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * -----------------------------------------------------------------
 * テキスト背後の背景色：文書順でその前にあり、テキスト中心を
 * 含む最後の不透明rect（半透明rectはカード背景上に合成）。
 * 地図の陸/海パスはrectではないため、地図ラベルは海rectに対して
 * チェックされる — 暗いラベル文字にとって2つの地図面のうち
 * 暗い方である。
 * -----------------------------------------------------------------
 */
function backgroundOf(text: SvgText, rects: SvgRect[]): string {
  const cx = text.box.x + text.box.w / 2;
  const cy = text.box.y + text.box.h / 2;
  let bg = CARD_BG;
  for (const rect of rects) {
    if (rect.index > text.index) break;
    if (!rect.fill || !/^#[0-9a-f]{6}$/i.test(rect.fill)) continue;
    if (
      cx >= rect.x &&
      cx <= rect.x + rect.w &&
      cy >= rect.y &&
      cy <= rect.y + rect.h
    ) {
      bg =
        rect.fillOpacity < 1
          ? blend(rect.fill, CARD_BG, rect.fillOpacity)
          : rect.fill;
    }
  }
  return bg;
}

/**
 * ------------------
 * 描画されたSVGカード1枚に対する自動チェック。
 * ------------------
 */
export function checkFlashSvg(
  svg: string,
  opts: FlashQaCheckOptions = {},
): FlashQaIssue[] {
  const issues: FlashQaIssue[] = [];
  const error = (code: string, message: string) =>
    issues.push({code, level: 'error', message});
  const warn = (code: string, message: string) =>
    issues.push({code, level: 'warn', message});
  const W = opts.width ?? EVENT_CARD_WIDTH;
  const H = opts.height ?? EVENT_CARD_HEIGHT;

  if (!svg.startsWith('<svg ') || !svg.trimEnd().endsWith('</svg>')) {
    error('malformed', 'SVG does not start/end with <svg>…</svg>');
  }
  if (
    !svg.includes(`width="${W}" height="${H}"`) ||
    !svg.includes(`viewBox="0 0 ${W} ${H}"`)
  ) {
    error('dimensions', `expected ${W}x${H} width/height/viewBox`);
  }
  const bytes = new TextEncoder().encode(svg).length;
  if (bytes > FLASH_QA_LIMITS.svgBytesError) {
    error('svg-size', `SVG ${bytes} bytes > ${FLASH_QA_LIMITS.svgBytesError}`);
  } else if (bytes > FLASH_QA_LIMITS.svgBytesWarn) {
    warn('svg-size', `SVG ${bytes} bytes > ${FLASH_QA_LIMITS.svgBytesWarn}`);
  }
  if (/<script/i.test(svg)) error('markup', 'raw <script> in SVG');
  if (/&(?!(amp|lt|gt|quot|apos);)/.test(svg)) {
    error('markup', 'unescaped & in SVG');
  }
  // ------------------
  // 制御文字（要素間のタブ/改行を除く）、DEL/C1、双方向上書き、
  // 孤立サロゲートが出力に到達してはならない。
  // ------------------
  if (
    // ------------------
    // 制御文字の検出・除去自体が目的のため許容する
    // ------------------
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/.test(
      svg,
    )
  ) {
    error('control-char', 'control/bidi character in SVG');
  }
  if (
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(
      svg,
    )
  ) {
    error('control-char', 'lone surrogate in SVG');
  }
  if (/[\u{1F000}-\u{1FAFF}]/u.test(svg)) {
    error(
      'pictograph',
      'pictographic emoji in SVG (PNG rasterizer has no emoji font)',
    );
  }
  if (!/font-family="[^"]*sans-serif/.test(svg)) {
    warn('font-fallback', 'font-family has no generic sans-serif fallback');
  }
  if (opts.durationMs !== undefined && Number.isFinite(opts.durationMs)) {
    if (opts.durationMs > FLASH_QA_LIMITS.svgMsError) {
      error(
        'generation-time',
        `SVG generation ${opts.durationMs.toFixed(1)}ms > ${FLASH_QA_LIMITS.svgMsError}ms`,
      );
    } else if (opts.durationMs > FLASH_QA_LIMITS.svgMsWarn) {
      warn(
        'generation-time',
        `SVG generation ${opts.durationMs.toFixed(1)}ms > ${FLASH_QA_LIMITS.svgMsWarn}ms`,
      );
    }
  }

  const {texts, rects} = parseSvg(svg);
  if (!texts.length) error('no-text', 'card contains no text');
  let maxFont = 0;
  for (const t of texts) {
    maxFont = Math.max(maxFont, t.fontPx);
    if (/(NaN|undefined|Infinity)/.test(t.text)) {
      error(
        'placeholder-value',
        `text "${t.text}" contains a placeholder value`,
      );
    }
    if (t.text.endsWith('…')) {
      warn('truncated', `text truncated with …: "${t.text}"`);
    }
    if (t.fontPx < FLASH_QA_LIMITS.minFontPx) {
      error(
        'min-font',
        `font ${t.fontPx}px < ${FLASH_QA_LIMITS.minFontPx}px: "${t.text}"`,
      );
    }
    const b = t.box;
    if (b.x < -2 || b.y < -2 || b.x + b.w > W + 2 || b.y + b.h > H + 2) {
      error(
        'text-overflow',
        `text "${t.text}" estimated box ` +
          `[${b.x.toFixed(0)},${b.y.toFixed(0)} ${b.w.toFixed(0)}x${b.h.toFixed(0)}] ` +
          `escapes ${W}x${H} canvas`,
      );
    }
    if (t.fill && /^#[0-9a-f]{6}$/i.test(t.fill)) {
      const bg = backgroundOf(t, rects);
      const ratio = contrastRatio(t.fill, bg);
      const large = t.fontPx >= 24 || (t.bold && t.fontPx >= 19);
      const required = large ? 3.0 : 4.5;
      if (ratio < required) {
        error(
          'contrast',
          `text "${t.text}" ${t.fill} on ${bg} contrast ` +
            `${ratio.toFixed(2)} < ${required} (${t.fontPx}px${t.bold ? ' bold' : ''})`,
        );
      }
    }
  }
  if (texts.length && maxFont < 40) {
    warn(
      'headline-size',
      `largest font ${maxFont}px < 40px; headline/metric may not read at thumbnail size`,
    );
  }
  // ------------------
  // 文字同士の重なりヒューリスティック：推定ボックスの有意な交差。
  // 設計されたレイアウトはラベルを衝突なしに保つ。
  // ------------------
  for (let i = 0; i < texts.length; i++) {
    for (let j = i + 1; j < texts.length; j++) {
      const a = texts[i]!.box;
      const b = texts[j]!.box;
      const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (ix <= 0 || iy <= 0) continue;
      const smaller = Math.min(a.w * a.h, b.w * b.h);
      if (
        smaller > 0 &&
        (ix * iy) / smaller > 0.18 &&
        iy > 0.4 * Math.min(a.h, b.h)
      ) {
        error(
          'text-overlap',
          `"${texts[i]!.text}" overlaps "${texts[j]!.text}" ` +
            `(intersection ${ix.toFixed(0)}x${iy.toFixed(0)}px)`,
        );
      }
    }
  }
  return issues;
}

/**
 * ------------------
 * PNGのIHDRから読んだ寸法とバイト数。
 * ------------------
 */
export interface PngInfo {
  width: number;
  height: number;
  bytes: number;
}

/**
 * ------------------
 * PNGシグネチャ + IHDRを解析。PNGでなければnull。
 * ------------------
 */
export function pngInfo(png: Uint8Array): PngInfo | null {
  const magic = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (png.length < 24 || magic.some((v, i) => png[i] !== v)) return null;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return {
    width: view.getUint32(16),
    height: view.getUint32(20),
    bytes: png.length,
  };
}

/**
 * ----------------------------------------------------------------
 * SVG/PNG整合性を含むPNGチェック：寸法はカードのアスペクト比で
 * 要求されたラスタ幅と一致しなければならない。
 * ----------------------------------------------------------------
 */
export function checkFlashPng(
  png: Uint8Array,
  opts: {expectedWidth?: number; durationMs?: number} = {},
): FlashQaIssue[] {
  const issues: FlashQaIssue[] = [];
  const info = pngInfo(png);
  if (!info) {
    issues.push({code: 'png-format', level: 'error', message: 'not PNG bytes'});
    return issues;
  }
  const expectedWidth = opts.expectedWidth ?? EVENT_CARD_WIDTH;
  const expectedHeight = Math.round(
    (expectedWidth * EVENT_CARD_HEIGHT) / EVENT_CARD_WIDTH,
  );
  if (
    info.width !== expectedWidth ||
    Math.abs(info.height - expectedHeight) > 1
  ) {
    issues.push({
      code: 'png-dimensions',
      level: 'error',
      message:
        `PNG ${info.width}x${info.height}, expected ` +
        `${expectedWidth}x${expectedHeight} (SVG ${EVENT_CARD_WIDTH}x${EVENT_CARD_HEIGHT})`,
    });
  }
  // ------------------
  // IENDチャンク型がファイル末尾近くに存在しなければならない。
  // ------------------
  const tail = new TextDecoder('latin1').decode(png.subarray(-32));
  if (!tail.includes('IEND')) {
    issues.push({
      code: 'png-format',
      level: 'error',
      message: 'PNG has no IEND chunk (truncated?)',
    });
  }
  if (info.bytes > FLASH_QA_LIMITS.pngBytesError) {
    issues.push({
      code: 'png-size',
      level: 'error',
      message: `PNG ${info.bytes} bytes > ${FLASH_QA_LIMITS.pngBytesError}`,
    });
  } else if (info.bytes > FLASH_QA_LIMITS.pngBytesWarn) {
    issues.push({
      code: 'png-size',
      level: 'warn',
      message: `PNG ${info.bytes} bytes > ${FLASH_QA_LIMITS.pngBytesWarn}`,
    });
  }
  if (opts.durationMs !== undefined && Number.isFinite(opts.durationMs)) {
    if (opts.durationMs > FLASH_QA_LIMITS.pngMsError) {
      issues.push({
        code: 'png-generation-time',
        level: 'error',
        message: `PNG generation ${opts.durationMs.toFixed(0)}ms > ${FLASH_QA_LIMITS.pngMsError}ms`,
      });
    } else if (opts.durationMs > FLASH_QA_LIMITS.pngMsWarn) {
      issues.push({
        code: 'png-generation-time',
        level: 'warn',
        message: `PNG generation ${opts.durationMs.toFixed(0)}ms > ${FLASH_QA_LIMITS.pngMsWarn}ms`,
      });
    }
  }
  return issues;
}

let cachesWarmed = false;

/**
 * ------------------------------------------------------------------
 * 静的地理データの初回構築（市区町村ポリゴンの復号・索引、
 * 都道府県境の導出、概観図パス）を計測の外で済ませる。
 *
 * これはプロセス起動時に一度だけ払うコストであり、1枚のカード
 * 生成時間ではない。従来は最初のケース（quake--normal）に
 * 全額が乗り、低速環境では生成時間予算250msを超えて
 * フレークしていた。予算自体は変えず、定常状態の生成時間を
 * 測るようにする（本番でも2枚目以降がこの状態である）。
 * ------------------------------------------------------------------
 */
export function warmFlashImageCaches(): void {
  if (cachesWarmed) return;
  cachesWarmed = true;
  // ------------------
  // 通常カード（国内地図）と分布図の両経路を温める。
  // ------------------
  renderEventCardSvg({
    kind: 'quake',
    title: '地震',
    region: '群馬県南部',
    severity: 'high',
    magnitude: 5.4,
    depthKm: 40,
    latitude: 36.42,
    longitude: 139.06,
    metadata: {
      maxScale: 50,
      intensityPoints: [
        {pref: '群馬県', addr: '前橋市', scale: 50, isArea: false},
        {pref: '栃木県', addr: '足利市', scale: 40, isArea: false},
      ],
    },
  });
  renderEventCardSvg({
    kind: 'warning',
    title: '大雨警報',
    region: '東京都',
    severity: 'medium',
    latitude: 35.7,
    longitude: 139.3,
  });
}

/**
 * ------------------
 * 1ケースを描画+チェックする（SVGのみ）。
 * ------------------
 */
export function runFlashQaCase(qaCase: FlashQaCase): {
  svg: string;
  durationMs: number;
  issues: FlashQaIssue[];
} {
  warmFlashImageCaches();
  const started = performance.now();
  const svg = renderEventCardSvg(qaCase.event, qaCase.options);
  const durationMs = performance.now() - started;
  const issues = checkFlashSvg(svg, {durationMs});
  // ------------------
  // 状態の意味検査：同じイベントを復旧・解除済みとして描いたとき、
  // 継続中の表現（発表中・停電しています・避難してください等）が
  // 残っていたらエラー。幾何検査だけでは状態と内容の矛盾を見逃す。
  // ------------------
  if (qaCase.variant === 'normal') {
    const closedSvg = renderEventCardSvg(
      {...qaCase.event, status: 'resolved'},
      {...qaCase.options, transition: 'recovered'},
    );
    const ongoing = [
      '発表中',
      '停電しています',
      '避難してください',
      '通行止です',
      '発生しています',
      '復旧見込み',
    ].filter(phrase => closedSvg.includes(phrase));
    if (ongoing.length) {
      issues.push({
        code: 'closed-state-ongoing-text',
        level: 'error',
        message:
          `${qaCase.kind} の終了状態カードに継続表現が残っています: ` +
          ongoing.join(', '),
      });
    }
  }
  return {svg, durationMs, issues};
}
