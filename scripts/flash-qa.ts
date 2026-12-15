#!/usr/bin/env node
/**
 * -----------------------------------------------------------------
 * 速報画像QAハーネス（Flash-image QA harness）。
 *
 * 再現可能なサンプル行列（34種別×7変種: normal／long／no-location／
 * overseas／extreme／missing／hostile）を生成し、全カードに対して
 * packages/delivery/src/flash-qa.tsの自動チェックを実行する: 寸法、
 * サイズ、テキストはみ出し／重なりヒューリスティクス、最小フォント、
 * コントラスト、切り詰め、マークアップ／制御文字漏洩、プレースホルダ値、
 * 生成時間予算。PNGサンプルには追加でSVG/PNG一貫性チェック
 * （寸法、IEND、サイズ、時間）も行う。
 *
 * 使い方:
 *   node scripts/flash-qa.ts [--out DIR] [--check-only]
 *     [--png none|sample|all] [--thumbs none|representative|sample|all]
 *     [--kind KIND] [--variant VARIANT] [--fail-on-warn]
 *     [--require-png] [--font-path PATH]
 *
 * 既定: --out flash-qa-out、--png sample（全種別のnormalカード＋
 * 速報添付種別の全変種）、--thumbs representative（400px/200pxの
 * Discordサムネイル幅）。PNGラスタライズはシステムCJK TTCで約0.75秒／
 * カードかかるため、全行列PNG実行（--png all）はopt-inでCIから外す。
 * CIは--check-only（SVGチェック、数秒）やflash-qa.test.tsゲートを
 * 実行する。CJKフォント／ラスタライザがない場合、--require-pngが
 * なければPNGはスキップと報告される（SVGフォールバックが本番契約）。
 *
 * 終了コード: エラーレベル問題が見つかれば1（--fail-on-warn時の警告、
 * --require-png時のPNGスキップでも1）。
 * -----------------------------------------------------------------
 */
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  FLASH_QA_VARIANTS,
  checkFlashPng,
  flashQaCases,
  pngInfo,
  runFlashQaCase,
  type FlashQaCase,
  type FlashQaIssue,
  type FlashQaVariant,
} from '../packages/delivery/src/flash-qa.ts';
import {FLASH_IMAGE_KINDS} from '../packages/delivery/src/image.ts';
import {
  discoverCjkFonts,
  PngUnavailableError,
  renderSvgPng,
} from '../packages/delivery/src/png.ts';

type PngMode = 'none' | 'sample' | 'all';
type ThumbMode = 'none' | 'representative' | 'sample' | 'all';

interface Args {
  out: string;
  checkOnly: boolean;
  png: PngMode;
  thumbs: ThumbMode;
  kind: string | null;
  variant: FlashQaVariant | null;
  failOnWarn: boolean;
  requirePng: boolean;
  fontPath: string | null;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    out: 'flash-qa-out',
    checkOnly: false,
    png: 'sample',
    thumbs: 'representative',
    kind: null,
    variant: null,
    failOnWarn: false,
    requirePng: false,
    fontPath: process.env.ATLAS_FLASH_FONT_PATH ?? null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const value = () => {
      const v = argv[++i];
      if (v === undefined)
        throw new Error(`${arg} には値が必要です（--help 参照）`);
      return v;
    };
    switch (arg) {
      case '--out':
        args.out = value();
        break;
      case '--check-only':
        args.checkOnly = true;
        break;
      case '--png': {
        const v = value();
        if (v !== 'none' && v !== 'sample' && v !== 'all') {
          throw new Error(
            `--png は none|sample|all のいずれかで指定してください: ${v}`,
          );
        }
        args.png = v;
        break;
      }
      case '--thumbs': {
        const v = value();
        if (
          v !== 'none' &&
          v !== 'representative' &&
          v !== 'sample' &&
          v !== 'all'
        ) {
          throw new Error(
            `--thumbs は none|representative|sample|all のいずれかで指定してください: ${v}`,
          );
        }
        args.thumbs = v;
        break;
      }
      case '--kind':
        args.kind = value();
        break;
      case '--variant': {
        const v = value();
        if (!(FLASH_QA_VARIANTS as readonly string[]).includes(v)) {
          throw new Error(
            `--variant は ${FLASH_QA_VARIANTS.join('|')} のいずれかで指定してください: ${v}`,
          );
        }
        args.variant = v as FlashQaVariant;
        break;
      }
      case '--fail-on-warn':
        args.failOnWarn = true;
        break;
      case '--require-png':
        args.requirePng = true;
        break;
      case '--font-path':
        args.fontPath = value();
        break;
      case '--help':
        console.log(
          '使い方: node scripts/flash-qa.ts [--out DIR] [--check-only] ' +
            '[--png none|sample|all] ' +
            '[--thumbs none|representative|sample|all] [--kind KIND] ' +
            '[--variant VARIANT] [--fail-on-warn] [--require-png] ' +
            '[--font-path PATH]',
        );
        process.exit(0);
        break;
      default:
        throw new Error(`未知の引数です: ${arg}（--help 参照）`);
    }
  }
  return args;
}

/**
 * ------------------
 * サンプル集合: 全種別のnormalカード＋速報種別の全変種。
 * ------------------
 */
function isSample(qaCase: FlashQaCase): boolean {
  return (
    qaCase.variant === 'normal' ||
    (FLASH_IMAGE_KINDS as readonly string[]).includes(qaCase.kind)
  );
}

const REPRESENTATIVE_THUMBS = new Set([
  'quake--normal',
  'eew--normal',
  'tsunami--normal',
  'volcano--normal',
  'evacuation--normal',
  'quake--long',
  'quake--hostile',
  'quake--overseas',
  'evacuation--no-location',
  'tsunami--extreme',
  'record-rain--normal',
  'power-outage--extreme',
  'warning--missing',
  'global-alert--normal',
]);

interface CaseResult {
  id: string;
  kind: string;
  variant: string;
  svgBytes: number;
  svgMs: number;
  issues: FlashQaIssue[];
  png?: {bytes: number; width: number; height: number; ms: number};
  thumbs?: {width: number; bytes: number}[];
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  let cases = flashQaCases();
  if (args.kind) cases = cases.filter(c => c.kind === args.kind);
  if (args.variant) cases = cases.filter(c => c.variant === args.variant);
  if (!cases.length)
    throw new Error(
      '条件に合うケースがありません。--kind / --variant を確認してください',
    );

  const fonts = discoverCjkFonts(args.fontPath);
  const wantPng = !args.checkOnly && args.png !== 'none';
  const wantThumbs = !args.checkOnly && args.thumbs !== 'none';
  let pngSkipped: string | null = null;
  if ((wantPng || wantThumbs) && !fonts.length) {
    pngSkipped =
      'no CJK font found (install fonts-noto-cjk or set ATLAS_FLASH_FONT_PATH)';
  }

  if (!args.checkOnly) {
    for (const sub of ['svg', 'png', 'thumb400', 'thumb200']) {
      mkdirSync(join(args.out, sub), {recursive: true});
    }
  }

  const results: CaseResult[] = [];
  let pngDone = 0;
  for (const qaCase of cases) {
    const {svg, durationMs, issues} = runFlashQaCase(qaCase);
    const result: CaseResult = {
      id: qaCase.id,
      kind: qaCase.kind,
      variant: qaCase.variant,
      svgBytes: new TextEncoder().encode(svg).length,
      svgMs: Math.round(durationMs * 10) / 10,
      issues: [...issues],
    };
    if (!args.checkOnly) {
      writeFileSync(join(args.out, 'svg', `${qaCase.id}.svg`), svg);
    }

    const doPng =
      wantPng && !pngSkipped && (args.png === 'all' || isSample(qaCase));
    const doThumbs =
      wantThumbs &&
      !pngSkipped &&
      (args.thumbs === 'all' ||
        (args.thumbs === 'sample' && isSample(qaCase)) ||
        (args.thumbs === 'representative' &&
          REPRESENTATIVE_THUMBS.has(qaCase.id)));
    if (doPng || doThumbs) {
      try {
        if (doPng) {
          const started = performance.now();
          const png = await renderSvgPng(svg, {fontPath: args.fontPath});
          const ms = performance.now() - started;
          writeFileSync(join(args.out, 'png', `${qaCase.id}.png`), png);
          const info = pngInfo(png);
          result.png = {
            bytes: png.length,
            width: info?.width ?? 0,
            height: info?.height ?? 0,
            ms: Math.round(ms),
          };
          result.issues.push(
            ...checkFlashPng(png, {expectedWidth: 1200, durationMs: ms}),
          );
          pngDone++;
          if (pngDone % 20 === 0) {
            console.log(`… ${pngDone} PNGs rendered`);
          }
        }
        if (doThumbs) {
          result.thumbs = [];
          for (const width of [400, 200]) {
            const png = await renderSvgPng(svg, {
              fontPath: args.fontPath,
              width,
            });
            writeFileSync(
              join(args.out, `thumb${width}`, `${qaCase.id}.png`),
              png,
            );
            result.thumbs.push({width, bytes: png.length});
            result.issues.push(...checkFlashPng(png, {expectedWidth: width}));
          }
        }
      } catch (err) {
        if (err instanceof PngUnavailableError) {
          pngSkipped = err.reason;
        } else {
          result.issues.push({
            code: 'png-render',
            level: 'error',
            message: `PNG rasterization failed: ${String(err)}`,
          });
        }
      }
    }
    results.push(result);
  }

  const errors = results.flatMap(r =>
    r.issues.filter(i => i.level === 'error').map(i => ({id: r.id, ...i})),
  );
  const warnings = results.flatMap(r =>
    r.issues.filter(i => i.level === 'warn').map(i => ({id: r.id, ...i})),
  );
  const byCode = (list: typeof errors) => {
    const counts = new Map<string, number>();
    for (const i of list) counts.set(i.code, (counts.get(i.code) ?? 0) + 1);
    return Object.fromEntries([...counts].sort());
  };
  const svgMs = results.map(r => r.svgMs).sort((a, b) => a - b);
  const summary = {
    cases: results.length,
    kinds: new Set(results.map(r => r.kind)).size,
    variants: new Set(results.map(r => r.variant)).size,
    errors: errors.length,
    warnings: warnings.length,
    errorsByCode: byCode(errors),
    warningsByCode: byCode(warnings),
    svgBytesMax: Math.max(...results.map(r => r.svgBytes)),
    svgMsMedian: svgMs[Math.floor(svgMs.length / 2)],
    svgMsMax: svgMs[svgMs.length - 1],
    pngRendered: results.filter(r => r.png).length,
    pngBytesMax: Math.max(0, ...results.map(r => r.png?.bytes ?? 0)),
    pngMsMax: Math.max(0, ...results.map(r => r.png?.ms ?? 0)),
    thumbsRendered: results.filter(r => r.thumbs).length,
    fonts,
    pngSkipped,
  };

  console.log(
    `flash-qa: 全${summary.cases}件（${summary.kinds}種別 × ` +
      `${summary.variants}変種）、エラー${summary.errors}件、` +
      `警告${summary.warnings}件`,
  );
  console.log(
    `  SVG 最大 ${summary.svgBytesMax} バイト、生成時間 中央値 ` +
      `${summary.svgMsMedian}ms / 最大 ${summary.svgMsMax}ms`,
  );
  if (pngSkipped) {
    console.log(`  PNGは生成していません: ${pngSkipped}（SVGで代替）`);
  } else if (wantPng || wantThumbs) {
    console.log(
      `  PNG ${summary.pngRendered}件（最大 ${summary.pngBytesMax} ` +
        `バイト、最大 ${summary.pngMsMax}ms）、サムネイル ` +
        `${summary.thumbsRendered}件、フォント ${fonts.length}件を検出`,
    );
  }
  for (const e of errors)
    console.log(`  エラー ${e.id} [${e.code}] ${e.message}`);
  if (warnings.length) {
    console.log(
      `  警告のコード別件数: ${JSON.stringify(byCode(warnings))}` +
        '（全件は report.md / report.json）',
    );
  }

  if (!args.checkOnly) {
    writeFileSync(
      join(args.out, 'report.json'),
      JSON.stringify({summary, results}, null, 2),
    );
    writeFileSync(join(args.out, 'report.md'), reportMd(summary, results));
    writeFileSync(join(args.out, 'index.html'), contactSheet(results));
    console.log(
      `  サンプルとレポートを書き出しました: ${args.out}/ ` +
        '（index.html が一覧シートです）',
    );
  }

  /* ------------------
     --require-png はPNGが実際に生成された場合だけ成功とする。
     --check-only や --png none との組み合わせで未生成のまま
     成功扱いにしない。
     ------------------ */
  if (
    errors.length ||
    (args.failOnWarn && warnings.length) ||
    (args.requirePng && (pngSkipped || summary.pngRendered === 0))
  ) {
    process.exit(1);
  }
}

function reportMd(
  summary: Record<string, unknown>,
  results: CaseResult[],
): string {
  const lines = [
    '# 速報画像QAレポート',
    '',
    `- ケース: 全${summary.cases}件（${summary.kinds}種別 × ${summary.variants}変種）`,
    `- エラー: ${summary.errors}件 ${JSON.stringify(summary.errorsByCode)}`,
    `- 警告: ${summary.warnings}件 ${JSON.stringify(summary.warningsByCode)}`,
    `- SVG: 最大 ${summary.svgBytesMax} バイト、生成時間 中央値 ` +
      `${summary.svgMsMedian}ms / 最大 ${summary.svgMsMax}ms`,
    `- PNG: ${summary.pngRendered}件、最大 ${summary.pngBytesMax} バイト、` +
      `最大 ${summary.pngMsMax}ms、サムネイル（400/200px）` +
      `${summary.thumbsRendered}件`,
    `- フォント: ${(summary.fonts as string[]).length}件を検出` +
      (summary.pngSkipped ? `、PNG未生成: ${summary.pngSkipped}` : ''),
    '',
    '## 問題一覧',
    '',
  ];
  let hasIssues = false;
  for (const r of results) {
    for (const i of r.issues) {
      hasIssues = true;
      lines.push(
        `- ${i.level === 'error' ? '**エラー**' : '警告'} ` +
          `\`${r.id}\` [${i.code}] ${i.message}`,
      );
    }
  }
  if (!hasIssues) lines.push('- 問題はありません');
  lines.push('', '一覧シートは `index.html` を開いてください。', '');
  return lines.join('\n');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function contactSheet(results: CaseResult[]): string {
  const sections: string[] = [];
  for (const variant of FLASH_QA_VARIANTS) {
    const inVariant = results.filter(r => r.variant === variant);
    if (!inVariant.length) continue;
    const figures = inVariant
      .map(r => {
        const img = r.png ? `png/${r.id}.png` : `svg/${r.id}.svg`;
        const badges = r.issues
          .map(i => `<span class="${i.level}">${escapeHtml(i.code)}</span>`)
          .join(' ');
        const thumbs = r.thumbs
          ? '<div class="thumbs">' +
            `<img src="thumb400/${r.id}.png" width="400" alt="">` +
            `<img src="thumb200/${r.id}.png" width="200" alt=""></div>`
          : '';
        return (
          `<figure><a href="${img}"><img src="${img}" loading="lazy" ` +
          `alt="${escapeHtml(r.id)}"></a><figcaption>${escapeHtml(r.id)} ` +
          `${badges}</figcaption>${thumbs}</figure>`
        );
      })
      .join('\n');
    sections.push(`<h2>${variant}</h2><div class="grid">${figures}</div>`);
  }
  return `<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8">
<title>ATLAS flash-image QA contact sheet</title>
<style>
body{font-family:sans-serif;background:#0e1a2b;color:#e6eff9;margin:24px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(400px,1fr));gap:16px}
figure{margin:0}figure img{width:100%;height:auto;display:block}
figcaption{font-size:13px;margin-top:4px}
.thumbs img{width:auto;margin-top:6px}
.error{background:#e74c3c;color:#fff;padding:1px 6px;border-radius:4px}
.warn{background:#f1c40f;color:#111;padding:1px 6px;border-radius:4px}
</style></head><body>
<h1>ATLAS flash-image QA (${results.length} cases)</h1>
${sections.join('\n')}
</body></html>
`;
}

try {
  await main();
} catch (err) {
  console.error(
    `flash-qa に失敗しました: ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
}
