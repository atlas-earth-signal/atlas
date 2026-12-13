/* ==============================
   スクリプト堅牢化の回帰テスト
   ============================== */
import {describe, test} from 'node:test';
import {expect} from 'expect';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseArgs} from './cli-args.ts';
import {installMasterData} from './install-master-data.ts';

describe('cli args', () => {
  test('unknown flags and missing values are rejected', () => {
    expect(() =>
      parseArgs(['--bogus'], {valueFlags: [], boolFlags: []}),
    ).toThrow();
    expect(() =>
      parseArgs(['--db'], {valueFlags: ['--db'], boolFlags: []}),
    ).toThrow();
    expect(() =>
      parseArgs(['--db', '--out'], {
        valueFlags: ['--db', '--out'],
        boolFlags: [],
      }),
    ).toThrow();
    expect(() =>
      parseArgs(['--db', 'a', '--db', 'b'], {
        valueFlags: ['--db'],
        boolFlags: [],
      }),
    ).toThrow();
  });
});

describe('install master data', () => {
  test('same from/to directory is refused', () => {
    const dir = mkdtempSync(join(tmpdir(), 'atlas-master-'));
    expect(() => installMasterData(dir, dir, {apply: true})).toThrow();
  });
  test('missing from directory is a clear error', () => {
    expect(() =>
      installMasterData('/nonexistent-atlas-dir', '/tmp/atlas-out', {
        apply: false,
      }),
    ).toThrow();
  });
});
