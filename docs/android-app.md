# ATLAS Android アプリ版

コンソール画面（概要・常時表示・地図・アーカイブ等）を同梱した
Capacitor アプリです。情報の取得・集約は接続先の ATLAS サーバー
（自宅の exe 版や常時稼働ハブ）が行い、アプリはそのクライアント
として表示します。スマホ単体では情報源を取得しません。

> **非公式 — 避難判断には使えません。** ATLAS は非公式の情報集約です。
> 遅延・欠落・誤りがあり得ます。緊急地震速報の数値は推定値です。
> 必ず気象庁・自治体などの公式発表を確認してください。

## 使い方

1. APK をインストールして起動します（デバッグ署名のため、
   提供元不明アプリの許可が要る場合があります）。
2. 初回起動時に接続先サーバーの URL を入力します。
   例: `http://atlas:8787`（Tailscale 経由）、
   `http://<LAN内のIP>:8787`（同一 LAN）。
   後から概要画面の「接続先」ボタンで変更できます。
3. サーバー側で、アプリのオリジンからのアクセスを許可します。
   `atlas.env` 等に次を追記して再起動してください。

   ```ini
   ATLAS_CORS_ORIGINS=https://localhost
   ```

平文 HTTP の接続先（LAN / Tailscale 内）も使えます。
インターネット越しに使う場合は、Tailscale 等の VPN 経由を
推奨します。公開 API は読み取り専用ですが、承認・配信判定等の
管理系操作も同じ接続先で開けるため、接続先は信頼できる
ネットワーク内に限ってください。

## ビルド

GitHub Actions の「Android APK」ワークフローが
`ATLAS-debug.apk` を artifact として生成します。
手元でビルドする場合は JDK 17 と Android SDK（API 34）が要ります。

```sh
npm ci && npm run build:console
cd platform/android && npm ci && npx cap sync android
cd android && ./gradlew assembleDebug
```

署名は固定のデバッグ鍵（`platform/android/android/atlas-debug.keystore`）で、上書きインストールできます。成果物は
`platform/android/android/app/build/outputs/apk/debug/app-debug.apk`
です。ストア配布用のリリース署名は未設定です。
