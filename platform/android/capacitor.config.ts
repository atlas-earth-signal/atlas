import type {CapacitorConfig} from '@capacitor/cli';

/*
 * ============================================================
 * ATLAS Android（Capacitor）
 * ============================================================
 * コンソール画面を同梱し、APIは接続先サーバー（ハブや
 * 自宅のATLAS）へ向ける。接続先は初回起動時に入力し、
 * サーバー側で ATLAS_CORS_ORIGINS=https://localhost の
 * 許可が必要。平文HTTPの接続先（LAN/Tailscale）を使うため
 * cleartext を許可する。
 * ============================================================
 */
const config: CapacitorConfig = {
  appId: 'signal.atlas.app',
  appName: 'ATLAS',
  webDir: '../../packages/console/dist',
  server: {
    androidScheme: 'https',
    cleartext: true,
  },
  android: {
    allowMixedContent: true,
  },
};

export default config;
