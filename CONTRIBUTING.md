# Contributing

ATLAS は TypeScript + Node.js（Node >= 22、本番・CI想定は Node 22）の
npm workspaces モノレポです。パッケージ構成と依存方向は
[DESIGN.md](DESIGN.md) を参照してください。

## 開発の流れ

```sh
npm ci            # package-lock.json どおりに依存を入れる
npm run build     # tsc でサーバー側をビルドし、コンソールもビルドする
npm run dev       # 開発用に起動する（配信は既定で dry-run）
npm run verify    # 公開前チェック・境界・lint・型・ビルド・テスト
```

- テストは Node 標準の `node:test` で実行します（`npm test`）。
  テストファイルは対象コードの隣に `*.test.ts` として置きます。
- SQLite は Node 標準の `node:sqlite` を使います。外部 DB や
  ネイティブモジュールの追加は、必要性を説明できる場合のみに
  してください。
- 実認証情報・実ホスト名・実ギルド ID などの個人インフラ情報を
  コード・テスト・ドキュメントに書かないでください。設定は
  環境変数（[.env.example](.env.example)）経由にし、危険な機能は
  明示 opt-in の安全な既定値にしてください。

## TypeScript スタイル（Google TypeScript Style Guide / gts）

TypeScript コードは
[Google TypeScript Style Guide](https://google.github.io/styleguide/tsguide.html)
（英語原文が規範。日本語訳:
<https://qiita.com/yamoridon/items/5870f21c7a2cb966894e> は
言い回しの参考）に準拠します。機械的に担保できるものは公式ツール
[google/gts](https://github.com/google/gts)（ESLint + Prettier 設定）に
落とし込み、次で確認・修正します。

```sh
npm run lint      # gts lint
npm run fix       # gts fix
```

単一引用符、`import type` / `export type` の使い分け、mutable な
export の禁止、`any` の回避（`unknown` 優先）、interface 優先、
命名規則、全トップレベル export への JSDoc、空 catch の禁止・
Error のみ throw 等はガイドに従ってください。既存規約と衝突する
箇所は、以下の意図的逸脱を優先します。

### 意図的逸脱

次の点は Google TypeScript Style Guide / gts の既定より
プロジェクト規約を優先します。逸脱であることを理由に
「直す」変更はしないでください。

- **コメント枠形式・日本語コメント**: コード内コメントの見出し・
  区切りは下記「コード内コメント」の枠形式にそろえ、コメント本文は
  基本的に日本語で書きます（gts / Prettier の整形対象外として扱う）。
- **kebab-case ファイル名**: ファイル名は kebab-case
  （例: `compat-master-data.ts`）にします。
- **env / DB / 外部 API 由来の名前**: 環境変数名（`ATLAS_*`）、
  DB カラム名、外部 API・電文由来のフィールド名は、由来の表記を
  そのまま保持します（命名規則で改名しない）。
- **Node.js 固有 API**: `node:sqlite`、`node:test` 等の Node.js
  標準 API の利用は本プロジェクトの前提です（ガイドの一般論より
  優先）。ランタイム固有 API を使う場合は、代替が無い理由を
  コメントか PR 説明に残してください。

## コード内コメント

- コメント本文は基本的に日本語で書く。固有名詞・技術用語・
  コード識別子・API 名・環境変数名・URL・JSDoc タグ・TODO 等の
  キーワードは原文保持でよい。
- コメント見出し・区切りは例外なく次の形式を使う。コメント記号は
  言語・ファイル形式に合わせる。
  - 1 行見出し: `------- ○○ -----------` または
    `=========== ○○ ======`
  - 複数行ブロック: 上下を `------------------` または
    `==============` で挟み、間に本文を置く。
  - `=` は大きな区切り、`-` は通常の区切りとして使い分ける。
  - `-` / `=` の長さは固定ではなく、見出しの文字数や行幅に
    合わせて調整する。
  - JSDoc / TODO / ライセンス等も形式をそろえる。動作に影響する
    指示コメントは、トークンを保持したまま枠で囲む等、動作不変の
    形で適用する。

## 検証

- 変更後は `npm run verify` を実行する（lint を含む）。CI では
  あわせて `npm audit --audit-level=high` を実行する。
- 速報画像・Discord embed に触れた場合は `npm run flash-qa` /
  `npm run embed-qa`（全 34 種別 × 7 変種）のサンプルを目視確認する。
  テスト通過と、実際に読めることは別に扱う。
- ドキュメントに書く件数・既定値・エンドポイントは、実コード
  （`packages/ingest/src/sources.ts` の経路カタログ、
  `packages/core/src/config.ts` の設定解析等）で裏取りしてから書く。
  時点依存の記述（「未デプロイ」「現在は」等）は、確認日を添えるか
  書かない。
