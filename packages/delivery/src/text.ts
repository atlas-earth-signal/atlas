/**
 * ------------------------------------------------------------------
 * テキスト整形の共通基盤：XML エスケープ、文字幅推定、折り返し、
 * フォント収め、JST 時刻整形。速報カードと分布図で共有する。
 * ------------------------------------------------------------------
 */

/**
 * -----------------------------------------------------------------
 * 絵文字はカードテキストから落とす：PNGラスタライザにカラー絵文字
 * フォントがなく（resvgは豆腐/空白で描画）、上流のタイトル/地域の
 * 絵文字は装飾であり、警報の事実ではない。
 * -----------------------------------------------------------------
 */
export function stripPictographs(text: string): string {
  // ------------------
  // 絵文字と結合子・異体字セレクタをまとめて落とすため許容する
  // ------------------
  // eslint-disable-next-line no-misleading-character-class
  return text.replace(/[\u{1F000}-\u{1FAFF}\u200D\uFE0F]/gu, '');
}

/**
 * ------------------
 * SVGテキスト用のエスケープ。絵文字・制御文字・孤立サロゲートも落とす。
 * ------------------
 */
export function escapeXml(text: string): string {
  return stripPictographs(text)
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
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * ------------------
 * em単位のおおよその送り幅：CJK/全角1、ASCII約0.55、空白0.3。
 * ------------------
 */
export function charEm(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0;
  if (ch === ' ') return 0.3;
  if (cp < 0x80) return 0.55;
  // ------------------
  // ゼロ幅接合子/異体字セレクタ/結合記号は送り幅を加えない。
  // 絵文字は全角で描画される（または豆腐になる）。
  // ------------------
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
  return 0.6;
}

/**
 * ------------------
 * 文字列全体の推定送り幅（em）。折り返しとフォント収めの物差し。
 * ------------------
 */
export function textEm(text: string): number {
  let sum = 0;
  for (const ch of text) sum += charEm(ch);
  return sum;
}

/* ------------------
   語境界セグメンターは生成コストが高いため1つを再利用する
   （折り返しの行ごとに生成するとカード生成時間に響く）。
   非対応環境では null を保持し、従来の改行位置を使う。
   ------------------ */
let cachedSegmenter: Intl.Segmenter | null | undefined;
function wordSegmenter(): Intl.Segmenter {
  if (cachedSegmenter === undefined) {
    try {
      cachedSegmenter = new Intl.Segmenter('ja', {granularity: 'word'});
    } catch {
      cachedSegmenter = null;
    }
  }
  if (!cachedSegmenter) throw new Error('Intl.Segmenter unavailable');
  return cachedSegmenter;
}

/**
 * ------------------------------------------------------------------
 * テキストを最大`maxLines`行、各`maxEm` emに折り返す。どこでも
 * 改行できる（日本語には単語間空白がない）が、句読点/空白後の
 * 改行を優先する。溢れは省略記号で切り捨てる。
 * ------------------------------------------------------------------
 */
export function wrapText(
  text: string,
  maxEm: number,
  maxLines: number,
  balance = false,
): string[] {
  if (
    !Number.isFinite(maxEm) ||
    maxEm <= 0 ||
    !Number.isFinite(maxLines) ||
    maxLines <= 0
  )
    return [];
  maxLines = Math.floor(maxLines);
  // ------------------
  // 病的な長文で二乗時間にならないよう入力を頭打ちにする。
  // カードに載るのは最大でも数行であり、超過分は省略記号になる。
  // ------------------
  const clean = capCodePoints(text, 4000).replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const lines: string[] = [];
  let rest = clean;
  // ------------------
  // 全て収まる場合は行を均す（1行をわずかに溢れるタイトルで
  // 1文字だけの孤立した2行目を避ける）。
  // ------------------
  const totalEm = textEm(clean);
  const lineEm =
    balance && totalEm > maxEm && totalEm <= maxEm * 2
      ? Math.max(1, Math.ceil(totalEm / 2))
      : maxEm;
  while (rest && lines.length < maxLines) {
    // ------------------
    // 均す場合でも最終行は全幅を使える。
    // ------------------
    const limit = lines.length === maxLines - 1 ? maxEm : lineEm;
    if (textEm(rest) <= limit) {
      lines.push(rest);
      rest = '';
      break;
    }
    let cut = 0;
    let em = 0;
    let softCut = -1;
    for (const ch of rest) {
      const w = charEm(ch);
      if (em + w > limit && cut > 0) break;
      em += w;
      cut += ch.length;
      if ('、。・）」』 '.includes(ch)) softCut = cut;
    }
    // ------------------
    // 句読点での改行を優先するが、残りが残行に収まらなくなる場合は
    // しない（2行に収まる見出しが切り捨てられた。例：「・」の直後で
    // 早く改行するタイトル）。
    // ------------------
    if (softCut > cut * 0.6) {
      const remainingLines = maxLines - lines.length - 1;
      if (
        textEm(rest.slice(softCut)) <= remainingLines * maxEm ||
        textEm(rest.slice(cut)) > remainingLines * maxEm
      ) {
        cut = softCut;
      }
    }
    // ------------------
    // カタカナ/ラテン単語の内部で改行しない（アラス|カ、
    // インドネシ|ア）：残りがまだ収まるなら単語の前へ、
    // そうでなければ収まる場合に単語の後へ改行を移す。
    // ------------------
    const wordChar = (ch: string | undefined) =>
      ch !== undefined && /[\u30A0-\u30FFA-Za-z0-9]/.test(ch) && ch !== '・';
    if (wordChar(rest[cut - 1]) && wordChar(rest[cut])) {
      let start = cut;
      while (start > 0 && wordChar(rest[start - 1])) start--;
      let end = cut;
      while (end < rest.length && wordChar(rest[end])) end++;
      const remainingLines = maxLines - lines.length - 1;
      if (
        start >= cut * 0.45 &&
        textEm(rest.slice(start)) <= remainingLines * maxEm
      ) {
        cut = start;
      } else if (
        textEm(rest.slice(0, end)) <= limit + 1 &&
        textEm(rest.slice(end)) <= remainingLines * maxEm
      ) {
        cut = end;
      }
    }
    // ------------------
    // 語中改行の回避：Intl.Segmenterの語境界が改行位置の直近に
    // あればそちらへ寄せる（漢字複合語・地名の途中切断防止）。
    // 寄せても残行に収まる場合のみ適用する。
    // ------------------
    try {
      const segmenter = wordSegmenter();
      let best = -1;
      for (const seg of segmenter.segment(rest)) {
        const boundary = seg.index + seg.segment.length;
        if (boundary > cut) break;
        if (boundary >= cut * 0.6) best = boundary;
      }
      const remainingLines = maxLines - lines.length - 1;
      if (
        best > 0 &&
        best < cut &&
        textEm(rest.slice(best)) <= remainingLines * maxEm
      ) {
        cut = best;
      }
    } catch {
      // ------------------
      // Segmenter非対応環境では従来の改行位置を使う。
      // ------------------
    }
    // ------------------
    // 禁則：開き括弧で改行しない。
    // ------------------
    while (cut > 1 && '（「『'.includes(rest[cut - 1]!)) cut--;
    // ------------------
    // 禁則：閉じ句読点で改行しない。
    // ------------------
    while (cut < rest.length && '、。・）」』！？'.includes(rest[cut]!)) cut++;
    lines.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest && lines.length) {
    // ------------------
    // 末尾を削る際もサロゲートペアを割らない。
    // ------------------
    const chars = [...lines[lines.length - 1]!];
    while (chars.length && textEm(chars.join('')) + 1 > maxEm) chars.pop();
    lines[lines.length - 1] = `${chars.join('')}…`;
  }
  return lines;
}

/**
 * ------------------
 * 空白（改行/タブ含む）を潰し、絵文字を落とす。
 * ------------------
 */
export function cleanText(
  text: string | null | undefined,
  maxCodePoints = 1000,
): string {
  // ------------------
  // 見出し・地域・帰属など1行素材の整形。長大な上流文字列で
  // 正規表現と幅計算が膨らまないよう、先に頭打ちにする。
  // ------------------
  return stripPictographs(capCodePoints(text ?? '', maxCodePoints))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * -------------------------------------------------------------
 * 1行を`maxWidthPx`に収める：`maxFont`から`minFont`まで縮小し、
 * 次に`minFont`で「…」切り捨て。1行ラベル/パネルは決して
 * 読めるサイズ未満に縮小しない（長い地域名で震源ラベルが
 * 2pxになったことがある）。
 * -------------------------------------------------------------
 */
export function fitFont(
  text: string,
  maxWidthPx: number,
  maxFont: number,
  minFont: number,
): {text: string; font: number} {
  const em = Math.max(1, textEm(text));
  const width = Number.isFinite(maxWidthPx) ? Math.max(0, maxWidthPx) : 0;
  const font = Math.min(maxFont, Math.floor(width / (em * 0.98)));
  if (font >= minFont) return {text, font};
  // ------------------
  // ラベル/値を決して「…」で終えず、読める最小サイズ未満にも
  // 縮小しない（最小フォント規則を守る）。
  // 収まらない場合は最小サイズのまま返し、呼び出し側が事前の
  // 要約・長さ制限で溢れを防ぐ。
  // ------------------
  return {text, font: minFont};
}

/**
 * ------------------
 * カード共通フォントスタック（速報カード・分布図）。
 * ------------------
 */
export const FONT_STACK =
  "'Noto Sans CJK JP','Noto Sans JP','Hiragino Kaku Gothic ProN','Yu Gothic UI','Yu Gothic',sans-serif";

/**
 * ------------------------------------------------------------------
 * 文字列をコードポイント数で頭打ちにする。slice() と違い
 * サロゲートペアを割らない。長大な上流文字列への防御に使う。
 * ------------------------------------------------------------------
 */
export function capCodePoints(text: string, max: number): string {
  if (text.length <= max) return text;
  return [...text].slice(0, Math.max(0, max)).join('');
}

function jstDate(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : new Date(t + 9 * 3600_000);
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/**
 * ------------------
 * 「2026年12月12日 14時05分ごろ (JST)」、解析不能ならnull。
 * ------------------
 */
export function formatJst(iso: string | null | undefined): string | null {
  const d = jstDate(iso);
  if (!d) return null;
  return (
    `${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月${d.getUTCDate()}日 ` +
    `${pad2(d.getUTCHours())}時${pad2(d.getUTCMinutes())}分ごろ (JST)`
  );
}

/**
 * ------------------
 * 短いヘッダー時刻：「12月12日 14:05」（カードではJSTが前提）。
 * ------------------
 */
export function formatJstShort(iso: string | null | undefined): string | null {
  const d = jstDate(iso);
  if (!d) return null;
  return (
    `${d.getUTCMonth() + 1}月${d.getUTCDate()}日 ` +
    `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`
  );
}

/**
 * ------------------
 * 分布図パネル用の日付・時刻部品。
 * ------------------
 */
export function jstParts(iso: string | null | undefined): {
  date: string;
  time: string;
  full: string;
} | null {
  const d = jstDate(iso);
  if (!d) return null;
  const date = `${d.getUTCFullYear()}/${pad2(d.getUTCMonth() + 1)}/${pad2(d.getUTCDate())}`;
  const time = `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
  return {date, time, full: `${date} ${time}:${pad2(d.getUTCSeconds())}`};
}

/**
 * ------------------
 * Embed フィールド用の「2026-12-12 14:05 JST」。
 * ------------------
 */
export function jstText(iso: string | null | undefined): string {
  const d = jstDate(iso);
  if (!d) return '不明';
  return (
    `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ` +
    `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())} JST`
  );
}
