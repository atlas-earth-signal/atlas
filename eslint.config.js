/**
 * ------------------
 * ESLint設定（google/gts共有設定の拡張）
 * ------------------
 * 生成・静的地理データとビルド成果物は対象外とする。
 * 日本語文面の全角空白は文字列・正規表現・テンプレート内では
 * 意図した表記なので許容する。テストのdescribe/testは
 * node:testのランナーが完了を管理するため、浮動Promiseの
 * 検査から既知の安全な呼び出しとして除く。
 * ---------------------------------------------------------
 */
import gts from 'gts';

export default [
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      'platform/android/**',
      'packages/delivery/src/municipality-data.ts',
      'packages/delivery/src/geo-data.ts',
      'packages/delivery/src/region-data.ts',
      'packages/core/src/geo-prefectures.ts',
    ],
  },
  ...gts,
  {
    files: ['**/*.ts', '**/*.tsx'],
    rules: {
      'no-irregular-whitespace': [
        'error',
        {
          skipStrings: true,
          skipRegExps: true,
          skipTemplates: true,
          skipComments: true,
        },
      ],
    },
  },
  {
    files: ['**/*.test.ts'],
    rules: {
      '@typescript-eslint/no-floating-promises': [
        'error',
        {
          allowForKnownSafeCalls: [
            {
              from: 'package',
              name: ['describe', 'test', 'it'],
              package: 'node:test',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['packages/console/**/*.ts', 'packages/console/**/*.tsx'],
    languageOptions: {
      parserOptions: {project: 'packages/console/tsconfig.eslint.json'},
    },
  },
  {
    files: ['eslint.config.js'],
    languageOptions: {sourceType: 'module'},
  },
];
