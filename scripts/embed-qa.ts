#!/usr/bin/env node
/**
 * ------------------------------------------------------------------
 * Discord embed QAサンプル生成。全34種別×7変種＋ダイジェストの
 * embedをJSONとモック表示（テキスト）で書き出し、制限・漏れの
 * 自動検証結果を報告する。実配信はしない。
 *
 * 使い方: node scripts/embed-qa.ts [--out DIR] [--check-only]
 * ------------------------------------------------------------------
 */
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {runEmbedQa} from '../packages/delivery/src/embed-qa.ts';

import {parseArgs} from './cli-args.ts';

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(
    '使い方: node scripts/embed-qa.ts [--out <出力先ディレクトリ>] [--check-only]\n' +
      '全種別のembedサンプルを検証します。--check-only ではファイルを書き出しません。',
  );
  process.exit(0);
}

let parsed;
try {
  parsed = parseArgs(process.argv.slice(2), {
    valueFlags: ['--out'],
    boolFlags: ['--check-only'],
  });
  if (parsed.positional.length) {
    throw new Error(`位置引数は使えません: ${parsed.positional.join(' ')}`);
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(2);
}
const outDir = parsed.values.get('--out') ?? 'embed-qa-out';
const checkOnly = parsed.flags.has('--check-only');

const cases = runEmbedQa();
const failed = cases.filter(qaCase => qaCase.issues.length > 0);
for (const qaCase of failed) {
  console.error(`${qaCase.id}: ${qaCase.issues.join(', ')}`);
}
console.log(`embed QA: 全${cases.length}件中 ${failed.length}件で問題を検出`);

if (!checkOnly) {
  mkdirSync(outDir, {recursive: true});
  writeFileSync(
    join(outDir, 'embeds.json'),
    `${JSON.stringify(
      cases.map(({id, embed}) => ({id, embed})),
      null,
      2,
    )}\n`,
  );
  const mock = cases
    .filter(
      qaCase =>
        qaCase.id.endsWith('--normal') || qaCase.id === 'digest--sample',
    )
    .map(({id, embed}) =>
      [
        `## ${id}`,
        embed.author ? `[${embed.author.name}]` : null,
        embed.title,
        embed.description ?? null,
        ...(embed.fields ?? []).map(f => `- ${f.name}: ${f.value}`),
        embed.image ? `[画像: ${embed.image.url}]` : null,
        embed.footer ? `(${embed.footer.text})` : null,
        '',
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n');
  writeFileSync(join(outDir, 'embeds-mock.md'), mock);
  console.log(
    `サンプルを書き出しました: ${outDir}/embeds.json、embeds-mock.md`,
  );
}
process.exit(failed.length ? 1 : 0);
