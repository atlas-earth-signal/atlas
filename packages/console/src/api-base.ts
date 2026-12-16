/*
 * ============================================================
 * API接続先（Androidアプリ等の別オリジン実行用）
 * ============================================================
 * 通常は同一オリジンの /api を使う。Capacitorアプリのように
 * 画面とAPIサーバーが別オリジンの場合は、接続先ベースURLを
 * localStorage に保存し、/api・/healthz への fetch と
 * EventSource をその接続先へ振り向ける。
 * サーバー側では ATLAS_CORS_ORIGINS にアプリのオリジン
 * （Capacitor Android は https://localhost）の許可が必要。
 * ============================================================
 */

const STORAGE_KEY = 'atlas-api-base';

/**
 * ------------------
 * 保存済みの接続先ベースURL（末尾スラッシュなし）。未設定は空文字。
 * ------------------
 */
export function apiBase(): string {
  try {
    return (localStorage.getItem(STORAGE_KEY) ?? '').replace(/\/+$/, '');
  } catch {
    return '';
  }
}

/**
 * ------------------
 * 接続先を保存する。空文字で同一オリジンに戻す。
 * ------------------
 */
export function setApiBase(value: string): void {
  try {
    const trimmed = value.trim().replace(/\/+$/, '');
    if (trimmed) localStorage.setItem(STORAGE_KEY, trimmed);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ------------------
       保存できない環境では何もしない。
       ------------------ */
  }
}

/**
 * ------------------
 * /api 等のパスを接続先付きURLへ変換する。
 * ------------------
 */
export function apiUrl(path: string): string {
  const base = apiBase();
  return base && (path.startsWith('/api/') || path === '/healthz')
    ? `${base}${path}`
    : path;
}

/**
 * ------------------
 * Capacitor等の別オリジン実行かどうか（接続先設定の案内用）。
 * ------------------
 */
export function isNativeShell(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.location.hostname === 'localhost' &&
    window.location.port === '' &&
    window.location.protocol === 'https:'
  );
}

/**
 * ------------------
 * fetch / EventSource の /api 宛てを接続先へ振り向ける。
 * 起動時に1回だけ呼ぶ。
 * ------------------
 */
export function installApiBaseRewrite(): void {
  const originalFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input === 'string') return originalFetch(apiUrl(input), init);
    if (input instanceof URL) return originalFetch(apiUrl(input.href), init);
    return originalFetch(input, init);
  };
  const OriginalEventSource = window.EventSource;
  class RewritingEventSource extends OriginalEventSource {
    constructor(url: string | URL, init?: EventSourceInit) {
      super(typeof url === 'string' ? apiUrl(url) : url, init);
    }
  }
  window.EventSource = RewritingEventSource;
}

/**
 * ------------------
 * Androidアプリのネイティブ機能（全画面・PiP・横画面）。
 * ブラウザでは null を返す。
 * ------------------
 */
export interface AtlasNative {
  enterFullscreen: () => Promise<void>;
  exitFullscreen: () => Promise<void>;
  enterPip: () => Promise<void>;
  setLandscape: () => Promise<void>;
  setPortrait: () => Promise<void>;
  setOrientationAuto: () => Promise<void>;
}

export function atlasNative(): AtlasNative | null {
  const cap = (
    window as Window & {
      Capacitor?: {Plugins?: {AtlasNative?: AtlasNative}};
    }
  ).Capacitor;
  return cap?.Plugins?.AtlasNative ?? null;
}
