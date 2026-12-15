#!/usr/bin/env node
/**
 * -----------------------------------------------------
 * パッケージ依存方向を強制する:
 *   core     -> （なし）
 *   ingest   -> core
 *   delivery -> core
 *   server   -> core, ingest, delivery
 *   console  -> （なし。HTTPでのみserverと話す）
 *
 * import / export from / 動的import / side-effect import /
 * require の全形式と、相対パスでの越境を見る。
 * -----------------------------------------------------
 */
import {existsSync, lstatSync, readdirSync, readFileSync} from 'node:fs';
import {join, resolve, sep} from 'node:path';

const ALLOWED: Record<string, string[]> = {
  core: [],
  ingest: ['core'],
  delivery: ['core'],
  server: ['core', 'ingest', 'delivery'],
  console: [],
};

/*
 * ------------------
 * import指定子を全形式から抽出する
 * ------------------
 */
function importSpecifiers(text: string): string[] {
  const specs: string[] = [];
  const patterns = [
    /(?:import|export)\s[^"']*?from\s*["']([^"']+)["']/g,
    /import\s*["']([^"']+)["']/g,
    /import\s*\(\s*["']([^"']+)["']\s*\)/g,
    /require\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const m of text.matchAll(pattern)) specs.push(m[1]!);
  }
  return specs;
}

let failed = false;
for (const [pkg, allowed] of Object.entries(ALLOWED)) {
  const dir = join('packages', pkg, 'src');
  if (!existsSync(dir)) continue;
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap(name => {
      const p = join(d, name);
      const st = lstatSync(p);
      /*
       * ------------------
       * symlinkループで無限再帰しない
       * ------------------
       */
      return st.isDirectory() ? walk(p) : [p];
    });
  const pkgRoot = resolve(join('packages', pkg));
  for (const file of walk(dir)) {
    if (!/\.(ts|tsx)$/.test(file)) continue;
    const text = readFileSync(file, 'utf8');
    for (const spec of importSpecifiers(text)) {
      const atlas = spec.match(/^@atlas\/([a-z-]+)/);
      if (atlas) {
        const dep = atlas[1]!;
        if (dep !== pkg && !allowed.includes(dep)) {
          console.error(
            `境界違反: ${file} が @atlas/${dep} を import しています ` +
              `（許可: ${allowed.join(', ') || 'なし'}）`,
          );
          failed = true;
        }
        continue;
      }
      if (spec.startsWith('.')) {
        /* ------------------
           相対importが自パッケージの外へ出ていないか実パスで見る
           （../../ だけでなく ../ の積み重ねも検出する）。
           ------------------ */
        const target = resolve(join(file, '..'), spec);
        if (target !== pkgRoot && !target.startsWith(pkgRoot + sep)) {
          console.error(
            `境界違反: ${file} がパッケージ外への ` +
              `相対 import を使っています (${spec})`,
          );
          failed = true;
        }
      }
    }
  }
}
if (failed) process.exit(1);
console.log('パッケージ境界: 問題ありません');
