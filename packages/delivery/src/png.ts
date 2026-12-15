import {existsSync, readdirSync, statSync} from 'node:fs';
import {basename, dirname, join} from 'node:path';

/**
 * ------------------------------------------------------------------
 * 速報画像用のSVG -> PNGラスタライズ（Discordインラインプレビュー）。
 *
 * 検討した選択肢：
 * - @resvg/resvg-js（採用）：napi経由のRust製resvg、MPL-2.0、約4.3MBの
 *   プラットフォームパッケージ。明示的なフォントファイルで1200x675カードを約80msで描画。
 *   Node.js 上でもネイティブモジュールであるため、未導入の環境で
 *   起動自体が失敗しないよう、動的に読み込む*任意*依存とする。これ（またはCJKフォント）が利用できない場合、
 *   呼び出し側はSVGにフォールバックし、配信は続行する。
 * - sharp：より重いネイティブlibvips。SVGテキストはシステムの
 *   fontconfigに依存。同じ仕事に対して可動部が多い。
 * - ヘッドレスChrome：正確だが約150MBのブラウザ依存と
 *   遅いコールドスタート。サーバー側の警報経路では不採用。
 *
 * フォントは同梱しない：Noto Sans JPのJIS第1+第2水準サブセットでも
 * 1ウェイトあたり約2.6MB（実測）あり、2ウェイト同梱すると
 * リポジトリの残りを圧倒する。代わりに実行時にCJKフォントを探索する
 * （ATLAS_FLASH_FONT_PATH、次にNoto Sans CJK/JP、IPA、Hiragino、
 * Yu Gothic、Malgun、Microsoft YaHeiの一般的なシステム配置場所）。
 * 運用者は fonts-noto-cjk をインストールするか、ATLAS_FLASH_FONT_PATH を
 * OFLフォントファイル/ディレクトリに向ける。CJKフォントがなければ、
 * 豆腐（文字化け四角）を出すよりラスタライズを拒否する。
 * ------------------------------------------------------------------
 */

/**
 * ------------------
 * PNG化できない理由（任意依存・フォント欠落）を持つエラー。
 * ------------------
 */
export class PngUnavailableError extends Error {
  /**
   * ------------------
   * 運用者向けの理由（英語の固定文。秘密情報は含まない）。
   * ------------------
   */
  readonly reason: string;

  constructor(reason: string) {
    super(`PNG rasterization unavailable: ${reason}`);
    this.name = 'PngUnavailableError';
    this.reason = reason;
  }
}

/**
 * ------------------
 * renderSvgPngの任意指定。幅・フォント・テスト用注入点。
 * ------------------
 */
export interface PngOptions {
  width?: number;
  /**
   * ------------------
   * 明示的なフォントファイルまたはディレクトリ（ATLAS_FLASH_FONT_PATH）。
   * ------------------
   */
  fontPath?: string | null;
  /**
   * ------------------
   * テスト用の継ぎ目：ラスタライザ/フォント一覧を注入する。
   * ------------------
   */
  rasterize?: (
    svg: string,
    fontFiles: string[],
    width: number,
  ) => Promise<Uint8Array>;
  fontFiles?: string[] | null;
}

const FONT_NAME_PATTERNS = [
  /NotoSans(CJK|JP)/i,
  /NotoSerif(CJK|JP)/i,
  /ipa(ex)?g/i,
  /ipagp/i,
  /Hiragino/i,
  /YuGothic/i,
  /Yu Gothic/i,
  /msgothic/i,
  /meiryo/i,
  /Malgun/i,
  /msyh/i,
  /Microsoft YaHei/i,
  /SourceHanSans/i,
];

const FONT_DIRS = [
  '/usr/share/fonts',
  '/usr/local/share/fonts',
  '/System/Library/Fonts',
  '/Library/Fonts',
  'C:\\Windows\\Fonts',
];

function collectFonts(dir: string, depth: number, out: string[]): void {
  if (depth < 0 || out.length > 4000) return;
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    const path = join(dir, name);
    let st;
    try {
      st = statSync(path);
    } catch {
      continue;
    }
    if (st.isDirectory()) collectFonts(path, depth - 1, out);
    else if (
      /\.(ttf|otf|ttc)$/i.test(name) &&
      FONT_NAME_PATTERNS.some(re => re.test(name))
    ) {
      out.push(path);
    }
  }
}

/**
 * -----------------------------------------------------------------
 * CJKフォントファイルを探す。明示パス（ファイルまたはディレクトリ）が優先。
 * なければ一般的なシステムフォントディレクトリを走査。CJKフォントが
 * なければ [] を返す — 呼び出し側はフォールバックし、決して豆腐を出さない。
 * -----------------------------------------------------------------
 */
export function discoverCjkFonts(explicitPath?: string | null): string[] {
  if (explicitPath) {
    try {
      const st = statSync(explicitPath);
      if (st.isFile()) {
        // ------------------
        // 1ウェイトだけ渡すとresvgは太字を合成できず、見出しや
        // 数値まで細字で描かれてしまう。同じ場所にある対の
        // ウェイト（Regular↔Bold）も一緒に渡す。
        // ------------------
        const siblings = [explicitPath];
        // ------------------
        // 置換はファイル名部分だけに行う。パス全体に当てると
        // ディレクトリ名中の "Regular" 等を先に置換してしまう。
        // ------------------
        const dir = dirname(explicitPath);
        const name = basename(explicitPath);
        for (const [from, to] of [
          [/Regular/i, 'Bold'],
          [/Bold/i, 'Regular'],
          [/-R(?=\.)/i, '-B'],
          [/-B(?=\.)/i, '-R'],
        ] as [RegExp, string][]) {
          if (!from.test(name)) continue;
          const pair = join(dir, name.replace(from, to));
          if (pair !== explicitPath && existsSync(pair)) {
            siblings.push(pair);
            break;
          }
        }
        return siblings;
      }
      if (st.isDirectory()) {
        const found: string[] = [];
        collectFonts(explicitPath, 3, found);
        // ------------------
        // 運用者が用意したディレクトリ：中の任意のフォントファイルを受け入れる。
        // ------------------
        if (!found.length) {
          for (const name of readdirSync(explicitPath)) {
            if (/\.(ttf|otf|ttc)$/i.test(name))
              found.push(join(explicitPath, name));
          }
        }
        return pickFontPair(found);
      }
    } catch {
      return [];
    }
    return [];
  }
  const found: string[] = [];
  for (const dir of FONT_DIRS) {
    if (existsSync(dir)) collectFonts(dir, 4, found);
    if (found.length) break;
  }
  return pickFontPair(found);
}

/**
 * -----------------------------------------------------------------
 * 候補からRegular+Boldの組を選ぶ。Sansを優先し、太字だけ・
 * 通常だけに偏らないよう各ウェイト1件ずつ取る。追加のTTCは
 * どれも描画ごとにresvgが解析しなければならない数MBになる。
 * -----------------------------------------------------------------
 */
function pickFontPair(found: string[]): string[] {
  const rank = (p: string) =>
    (/Sans/i.test(p) ? 0 : 2) +
    (/Mono/i.test(p) ? 4 : 0) +
    (/Serif/i.test(p) ? 4 : 0);
  const sorted = [...found].sort(
    (a, b) => rank(a) - rank(b) || a.localeCompare(b),
  );
  const sans = sorted.filter(f => /Sans/i.test(f) && !/Mono|Serif/i.test(f));
  const pool = sans.length ? sans : sorted;
  // ------------------
  // 太字は Bold（斜体でないもの）を、通常は Regular を優先する。
  // Thin/Black 等を通常ウェイトとして拾うと本文が読みにくくなる。
  // ------------------
  const bold =
    pool.find(f => /Bold/i.test(f) && !/Italic|Oblique/i.test(f)) ??
    pool.find(f => /Bold/i.test(f));
  const regular =
    pool.find(f => /Regular/i.test(f)) ??
    pool.find(f => !/Bold|Thin|Light|Black|Heavy|Italic|Oblique/i.test(f)) ??
    pool.find(f => !/Bold/i.test(f));
  return [regular, bold].filter((f): f is string => Boolean(f));
}

let fontCache: {key: string; files: string[]; at: number} | null = null;

/**
 * ------------------------------------------------------------------
 * フォント探索結果のキャッシュ。見つかった場合は不変として保持し、
 * 見つからなかった場合は60秒だけ保持する：運用者が後から
 * フォントを入れても再起動なしで拾えるようにしつつ、フォントの
 * ない環境で毎ジョブ全ディレクトリを走査しないため。
 * ------------------------------------------------------------------
 */
function cachedFonts(explicitPath?: string | null): string[] {
  const key = explicitPath ?? '';
  if (
    fontCache?.key === key &&
    (fontCache.files.length > 0 || Date.now() - fontCache.at < 60_000)
  ) {
    return fontCache.files;
  }
  const files = discoverCjkFonts(explicitPath);
  fontCache = {key, files, at: Date.now()};
  return files;
}

/**
 * ------------------
 * テストフック：探索済みフォントを忘れる。
 * ------------------
 */
export function resetPngFontCache(): void {
  fontCache = null;
}

async function resvgRasterize(
  svg: string,
  fontFiles: string[],
  width: number,
): Promise<Uint8Array> {
  let mod: typeof import('@resvg/resvg-js');
  try {
    mod = await import('@resvg/resvg-js');
  } catch {
    throw new PngUnavailableError(
      '@resvg/resvg-js optional dependency is not installed',
    );
  }
  const resvg = new mod.Resvg(svg, {
    fitTo: {mode: 'width', value: width},
    font: {
      loadSystemFonts: false,
      fontFiles,
      defaultFontFamily: 'Noto Sans CJK JP',
      sansSerifFamily: 'Noto Sans CJK JP',
    },
    background: '#16283f',
  });
  return resvg.render().asPng();
}

/**
 * ------------------------------------------------------------------
 * SVGカードをPNGバイト列にラスタライズする。任意のラスタライザまたはCJK
 * フォントが欠けると PngUnavailableError を投げる。その他のエラーは
 * 伝播する。呼び出し側はあらゆる失敗でSVG/テキストにフォールバックする。
 * ------------------------------------------------------------------
 */
export async function renderSvgPng(
  svg: string,
  opts: PngOptions = {},
): Promise<Uint8Array> {
  const fontFiles = opts.fontFiles ?? cachedFonts(opts.fontPath);
  if (!fontFiles.length) {
    throw new PngUnavailableError(
      'no CJK font found (install fonts-noto-cjk or set ATLAS_FLASH_FONT_PATH)',
    );
  }
  const rasterize = opts.rasterize ?? resvgRasterize;
  // ------------------
  // 幅は有限な範囲へ収める（巨大ラスタでメモリを圧迫しない）。
  // ------------------
  const width =
    opts.width !== undefined && Number.isFinite(opts.width)
      ? Math.min(4096, Math.max(16, Math.round(opts.width)))
      : 1200;
  const png = await rasterize(svg, fontFiles, width);
  if (png.length < 8 || png[0] !== 0x89 || png[1] !== 0x50) {
    throw new Error('rasterizer did not produce PNG bytes');
  }
  return png;
}

/**
 * ------------------
 * 可能ならPNG、そうでなければnull（決して投げない）。
 * ------------------
 */
export async function tryRenderSvgPng(
  svg: string,
  opts: PngOptions = {},
): Promise<Uint8Array | null> {
  try {
    return await renderSvgPng(svg, opts);
  } catch {
    return null;
  }
}
