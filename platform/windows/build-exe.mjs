/**
 * ------------------
 * ATLAS 単体実行ファイルのビルド。
 *
 * 手順:
 * 1. 通常ビルド（tsc + コンソール）
 * 2. esbuild でサーバー一式を1ファイルへ束ねる
 * 3. Node.js SEA（Single Executable Application）用ブロブを作る。
 *    コンソール静的ファイル・トレイスクリプト・アイコンを資産として同梱
 * 4. 対象プラットフォームの Node.js バイナリへアイコン・バージョン情報・
 *    サブシステム（GUI / コンソール）を設定し、ブロブを注入する
 *
 * 使い方:
 *   node platform/windows/build-exe.mjs [--target win32-x64|linux-x64]
 *                                       [--out <dir>] [--skip-build]
 * 既定は win32-x64 で、dist-exe/ATLAS.exe（GUI・トレイ常駐）と
 * dist-exe/ATLAS-CLI.exe（コンソール）を出す。
 * linux-x64 は検証用に dist-exe/ATLAS と ATLAS-CLI を出す。
 * ------------------
 */
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import * as ResEdit from 'resedit';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const platformDir = join(rootDir, 'platform', 'windows');
const SENTINEL_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
/* ------------------
   同梱する Node.js の版。本体の動作確認対象（Node 22）に固定し、
   SEA ブロブ生成と注入先で同じ版を使う（版が違うと読み込めない）。
   更新時は ATLAS_SEA_NODE_VERSION で上書きして動作確認すること。
   ------------------ */
const SEA_NODE_VERSION =
  process.env.ATLAS_SEA_NODE_VERSION?.trim() || 'v22.24.0';

/**
 * ------------------
 * コマンドを実行し、失敗したら即座に止める。
 * ------------------
 */
function run(command, args, options = {}) {
  console.log(`> ${command} ${args.join(' ')}`);
  const result = spawnSync(command, args, {
    cwd: rootDir,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    ...options,
  });
  if (result.status !== 0) {
    throw new Error(`${command} が失敗しました（終了コード ${result.status}）`);
  }
}

/**
 * ------------------
 * 引数解析。未知の引数は使い方と一緒に落とす。
 * ------------------
 */
function parseArgs(argv) {
  const args = {target: 'win32-x64', out: join(rootDir, 'dist-exe'), skipBuild: false};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--target') args.target = argv[++i];
    else if (arg === '--out') args.out = resolve(argv[++i]);
    else if (arg === '--skip-build') args.skipBuild = true;
    else throw new Error(`不明な引数です: ${arg}`);
  }
  if (!['win32-x64', 'linux-x64'].includes(args.target)) {
    throw new Error(`--target は win32-x64 か linux-x64 です: ${args.target}`);
  }
  return args;
}

/**
 * ------------------
 * ディレクトリ配下のファイルを相対パス一覧で返す。
 * ------------------
 */
function listFiles(dir, prefix = '') {
  const files = [];
  for (const entry of readdirSync(dir, {withFileTypes: true})) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...listFiles(join(dir, entry.name), name));
    else files.push(name);
  }
  return files.sort();
}

/**
 * ------------------
 * nodejs.org からファイルを取得し、SHASUMS256.txt で照合する。
 * ------------------
 */
async function downloadVerified(relativePath) {
  const url = `https://nodejs.org/dist/${SEA_NODE_VERSION}/${relativePath}`;
  console.log(`取得します: ${url}`);
  const [binaryRes, sumsRes] = await Promise.all([
    fetch(url),
    fetch(`https://nodejs.org/dist/${SEA_NODE_VERSION}/SHASUMS256.txt`),
  ]);
  if (!binaryRes.ok || !sumsRes.ok) {
    throw new Error(
      `Node.js の取得に失敗しました（${binaryRes.status} / ${sumsRes.status}）`,
    );
  }
  const binary = Buffer.from(await binaryRes.arrayBuffer());
  const sums = await sumsRes.text();
  const expected = sums
    .split('\n')
    .find(line => line.trim().endsWith(` ${relativePath}`))
    ?.trim()
    .split(/\s+/)[0];
  const actual = createHash('sha256').update(binary).digest('hex');
  if (!expected || expected !== actual) {
    throw new Error(
      `Node.js の SHA-256 が照合できません（期待 ${expected ?? 'なし'} / 実際 ${actual}）`,
    );
  }
  return binary;
}

/**
 * ------------------
 * 対象プラットフォームの Node.js バイナリを用意する。
 * 版は SEA_NODE_VERSION に固定する（実行中の Node とは別）。
 * ------------------
 */
async function obtainNodeBinary(target, buildDir) {
  if (target === 'win32-x64') {
    const dest = join(buildDir, `node-${SEA_NODE_VERSION}-win-x64.exe`);
    if (!existsSync(dest)) {
      writeFileSync(dest, await downloadVerified('win-x64/node.exe'));
    }
    return dest;
  }
  return obtainHostNode(buildDir);
}

/**
 * ------------------
 * SEA ブロブ生成用の、ビルド機で動く同版 Node.js を用意する。
 * 実行中の Node が同版ならそれを使い、違えば取得する。
 * ------------------
 */
async function obtainHostNode(buildDir) {
  if (process.version === SEA_NODE_VERSION) return process.execPath;
  if (process.platform === 'win32') {
    return obtainNodeBinary('win32-x64', buildDir);
  }
  const dest = join(
    buildDir,
    `node-${SEA_NODE_VERSION}-linux-x64`,
    'bin',
    'node',
  );
  if (existsSync(dest)) return dest;
  const tarName = `node-${SEA_NODE_VERSION}-linux-x64.tar.xz`;
  const tarPath = join(buildDir, tarName);
  writeFileSync(tarPath, await downloadVerified(tarName));
  run('tar', ['-xJf', tarPath, '-C', buildDir]);
  const extracted = join(
    buildDir,
    `node-${SEA_NODE_VERSION}-linux-x64`,
    'bin',
    'node',
  );
  if (!existsSync(extracted)) {
    throw new Error('Node.js アーカイブの展開に失敗しました');
  }
  return extracted;
}

/**
 * ------------------
 * PE のサブシステムを書き換える（2=GUI、3=コンソール）。
 * GUI 版は黒いコンソール画面を出さずトレイ常駐する。
 * ------------------
 */
function patchSubsystem(buffer, subsystem) {
  const peOffset = buffer.readUInt32LE(0x3c);
  if (buffer.toString('ascii', peOffset, peOffset + 4) !== 'PE\0\0') {
    throw new Error('PE ヘッダが見つかりません');
  }
  const optionalHeader = peOffset + 24;
  const magic = buffer.readUInt16LE(optionalHeader);
  if (magic !== 0x20b && magic !== 0x10b) {
    throw new Error(`未知の PE 形式です: 0x${magic.toString(16)}`);
  }
  /* ------------------
     Subsystem は Optional Header 先頭から 68 バイト目（PE32/PE32+ 共通）。
     ------------------ */
  buffer.writeUInt16LE(subsystem, optionalHeader + 68);
  return buffer;
}

/**
 * ------------------
 * Windows 実行ファイルへアイコンとバージョン情報を設定する。
 * Node.js 本体の署名はこの時点で外れる（未署名配布になる）。
 * SEA ブロブ注入より前に行うこと（注入後の資源書き換えは避ける）。
 * ------------------
 */
function brandWindowsExe(buffer, version, gui) {
  const exe = ResEdit.NtExecutable.from(buffer, {ignoreCert: true});
  const res = ResEdit.NtExecutableResource.from(exe);
  const iconFile = ResEdit.Data.IconFile.from(
    readFileSync(join(platformDir, 'assets', 'atlas.ico')),
  );
  const iconGroups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const groupId = iconGroups[0]?.id ?? 1;
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
    res.entries,
    groupId,
    1033,
    iconFile.icons.map(item => item.data),
  );
  const [major, minor, patch] = version.split('.').map(n => Number(n) || 0);
  const versionInfo = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0];
  if (versionInfo) {
    versionInfo.setFileVersion(major, minor, patch, 0, 1033);
    versionInfo.setProductVersion(major, minor, patch, 0, 1033);
    versionInfo.setStringValues(
      {lang: 1033, codepage: 1200},
      {
        FileDescription: 'ATLAS - disaster and infrastructure information',
        ProductName: 'ATLAS',
        CompanyName: 'atlas-earth-signal',
        OriginalFilename: gui ? 'ATLAS.exe' : 'ATLAS-CLI.exe',
        FileVersion: version,
        ProductVersion: version,
      },
    );
    versionInfo.outputToResourceEntries(res.entries);
  }
  res.outputResource(exe);
  return patchSubsystem(Buffer.from(exe.generate()), gui ? 2 : 3);
}

/**
 * ------------------
 * ビルド本体。
 * ------------------
 */
async function main() {
  const args = parseArgs(process.argv.slice(2));
  const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
  const version = pkg.version;
  const buildDir = join(rootDir, 'dist-exe', '.build');
  mkdirSync(buildDir, {recursive: true});
  mkdirSync(args.out, {recursive: true});

  if (!args.skipBuild) {
    run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build']);
  }

  /* ------------------
     サーバー一式を1ファイルへ束ねる。@resvg/resvg-js は
     ネイティブ任意依存のため外部参照のままにし、無い環境では
     速報画像が SVG へフォールバックする（本体の既定動作）。
     ------------------ */
  const bundlePath = join(buildDir, 'atlas.cjs');
  run(join(rootDir, 'node_modules', '.bin', 'esbuild'), [
    join(rootDir, 'packages', 'server', 'dist', 'desktop-main.js'),
    '--bundle',
    '--platform=node',
    '--target=node22',
    '--format=cjs',
    `--outfile=${bundlePath}`,
    '--external:@resvg/resvg-js',
  ]);

  /* ------------------
     SEA 資産: コンソール静的ファイル一式、トレイ、アイコン、バージョン。
     ------------------ */
  const consoleDist = join(rootDir, 'packages', 'console', 'dist');
  if (!existsSync(join(consoleDist, 'index.html'))) {
    throw new Error('コンソールが未ビルドです。--skip-build を外してください');
  }
  const assets = {};
  for (const name of listFiles(consoleDist)) {
    assets[`console/${name}`] = join(consoleDist, name);
  }
  assets['tray.ps1'] = join(platformDir, 'tray.ps1');
  assets['atlas.ico'] = join(platformDir, 'assets', 'atlas.ico');
  const versionPath = join(buildDir, 'atlas-version.txt');
  writeFileSync(versionPath, `${version}\n`);
  assets['atlas-version.txt'] = versionPath;

  const seaConfigPath = join(buildDir, 'sea-config.json');
  const blobPath = join(buildDir, 'sea-prep.blob');
  writeFileSync(
    seaConfigPath,
    JSON.stringify(
      {
        main: bundlePath,
        output: blobPath,
        disableExperimentalSEAWarning: true,
        useSnapshot: false,
        useCodeCache: false,
        assets,
      },
      null,
      2,
    ),
  );
  const hostNode = await obtainHostNode(buildDir);
  run(hostNode, ['--experimental-sea-config', seaConfigPath]);

  const nodeBinary = await obtainNodeBinary(args.target, buildDir);
  const isWindows = args.target === 'win32-x64';
  const variants = isWindows
    ? [
        {name: 'ATLAS.exe', gui: true},
        {name: 'ATLAS-CLI.exe', gui: false},
      ]
    : [
        {name: 'ATLAS', gui: true},
        {name: 'ATLAS-CLI', gui: false},
      ];

  for (const variant of variants) {
    const dest = join(args.out, variant.name);
    if (isWindows) {
      const branded = brandWindowsExe(
        readFileSync(nodeBinary),
        version,
        variant.gui,
      );
      writeFileSync(dest, branded);
    } else {
      copyFileSync(nodeBinary, dest);
    }
    run(join(rootDir, 'node_modules', '.bin', 'postject'), [
      dest,
      'NODE_SEA_BLOB',
      blobPath,
      '--sentinel-fuse',
      SENTINEL_FUSE,
      ...(process.platform === 'darwin'
        ? ['--macho-segment-name', 'NODE_SEA']
        : []),
    ]);
    const sizeMb = (statSync(dest).size / 1024 / 1024).toFixed(1);
    const sha = createHash('sha256')
      .update(readFileSync(dest))
      .digest('hex');
    console.log(`${variant.name}: ${sizeMb} MiB  sha256=${sha}`);
  }
  console.log(`完了: ${args.out}`);
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
