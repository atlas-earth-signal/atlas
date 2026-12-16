# ATLAS Windows 単体実行ファイル版

Node.js のインストールなしで、Windows 10 / 11（64bit）で ATLAS を
常駐させられる配布形態です。サーバー本体・情報源・コンソールは
通常版と同一で、設定も同じ環境変数体系を使います。

> **非公式 — 避難判断には使えません。** ATLAS は非公式の情報集約です。
> 遅延・欠落・誤りがあり得ます。緊急地震速報の数値は推定値です。
> 必ず気象庁・自治体などの公式発表を確認してください。

## 入手と起動

GitHub Release から次のどちらかを取得します。

- `ATLAS-Setup-<version>.exe`（推奨）: インストーラー。
  管理者権限なしでユーザー単位にインストールし、デスクトップ
  アイコンとログイン時自動起動を選べます。
- `ATLAS.exe`: 単体実行ファイル。そのままダブルクリックで起動します。

どちらも未署名のため、初回起動時に SmartScreen の警告が出る場合が
あります（「詳細情報」→「実行」で起動できます）。配布物の
SHA-256 は Release の `SHA256SUMS.txt` で確認できます。

起動するとタスクトレイに ATLAS アイコンが常駐し、ブラウザで
コンソール `http://127.0.0.1:8787/` が開きます。既に起動している
状態で再度実行すると、新しいプロセスは作らずコンソールを開くだけです。

トレイメニューから、コンソール・設定ファイル・データフォルダ・
ログを開く、ログイン時自動起動の切り替え、ATLAS の終了ができます。
深刻度 high / critical の新着イベントはトレイ通知で知らせます
（起動直後の既存分は通知しません）。

## データと設定

データは既定で `%LOCALAPPDATA%\ATLAS` に置かれます。
アンインストールしてもこのフォルダは消えません。

| ファイル | 内容 |
|---|---|
| `atlas.env` | 設定ファイル（初回起動時に安全な既定値で作成） |
| `atlas.db` | SQLite データベース（イベント・配信判定など） |
| `logs\atlas-<日付>.log` | 日付ごとのログ |
| `console\` | 同梱コンソールの展開先（自動管理、手で触らない） |

設定変更は `atlas.env` を編集して ATLAS を再起動します。
全設定の一覧は [.env.example](../.env.example) と
[operations.md](operations.md) を参照してください。
既定値は安全側です: この PC の中だけ（ループバック）で待ち受け、
配信は dry-run（送信せず判定だけ記録）、再配布条件が確認できない
8経路は無効です。実際に Discord / Webhook へ送る場合は
`ATLAS_DELIVERY_MODE=live` と配信先を設定してください。

## コマンドライン

ターミナルからは `ATLAS-CLI.exe`（コンソール版）を使います。
`ATLAS.exe` は画面を出さない GUI 版で、同じ引数を受け付けますが
出力はログファイルへ書かれます。

```text
ATLAS.exe                  起動してコンソールをブラウザで開く
ATLAS.exe --background     ブラウザを開かずに常駐起動する
ATLAS.exe --open           コンソールを開く（未起動なら起動する）
ATLAS.exe --status         起動状態を表示する
ATLAS.exe --stop           起動中の ATLAS を終了する
ATLAS.exe --install-startup    ログイン時の自動起動を登録する
ATLAS.exe --uninstall-startup  自動起動の登録を解除する
ATLAS.exe --version        バージョンを表示する
ATLAS.exe --port <番号>    待ち受けポート（既定 8787）
ATLAS.exe --data-dir <パス>  データフォルダの指定
```

## 制限

- 速報画像の PNG 化は単体実行ファイル版では使えません
  （ネイティブ任意依存 `@resvg/resvg-js` を同梱していないため）。
  画像添付を有効にした場合も SVG へ自動でフォールバックします。
- 待ち受けを他の端末へ開く場合（`ATLAS_HOST=0.0.0.0` など）は
  `ATLAS_ADMIN_TOKEN` の設定が必須です。コンソールと公開 API は
  無認証で読める設計のため、公開範囲と情報源の再配布条件を
  [data-sources.md](data-sources.md) で確認してください。

## 自分でビルドする

Node.js 22 以上と npm が必要です。

```sh
npm ci
npm run build:exe        # dist-exe/ATLAS.exe と ATLAS-CLI.exe
```

仕組みは Node.js SEA（Single Executable Application）です。
サーバー一式を esbuild で1ファイルへ束ね、コンソール静的ファイル・
トレイスクリプト・アイコンを資産として同梱し、同梱する Node.js
（版は `platform/windows/build-exe.mjs` で固定）へ注入します。
アイコンとバージョン情報は注入前に設定します。

インストーラーは Inno Setup 6 を入れた Windows で作ります。

```bat
platform\windows\build-installer.bat
```

検証用の Linux 単体実行ファイルも作れます（トレイ・自動起動・
通知は Windows 専用で、Linux 版では無効です）。

```sh
npm run build:exe:linux  # dist-exe/ATLAS と ATLAS-CLI
```

GitHub Actions の `Windows exe` ワークフローが Windows 実機で
ビルドとスモークテスト（起動・死活確認・コンソール配信・停止）を
行い、タグ `v*` のときだけ Release へ添付します。
