import {useEffect, useMemo, useRef, useState} from 'react';
import {TOKEN_KEY} from './common.ts';

/* ------------------
   純粋ヘルパーはcommon.tsに分離した（Node.jsテスト対応）。
   画面側のimport先を変えずに済むよう、ここから再exportする。
   フックと部品だけがこのファイルの実体である。
   ------------------ */
export {
  KINDS,
  REVIEW_STATUS_LABEL,
  SEVERITIES,
  SEVERITY_LABEL,
  STATUS_LABEL,
  TOKEN_KEY,
  authHeaders,
  isRecord,
  itemsOf,
  labelOf,
  magnitudeText,
  totalOf,
} from './common.ts';
export type {EventDto} from './common.ts';

/* ------------------
   画面の再取得競合対策。新しい取得を始めたら前回を中断し、
   古い応答（フィルタ変更前の結果など）が画面を上書きしない。
   アンマウント時も中断する。
   ------------------ */
/**
 * ------------------
 * 再取得の競合対策フック。前回リクエストを中断し、古い応答で画面を上書きさせない。
 * ------------------
 */
export function useLatestRequest(): {
  begin: () => AbortSignal;
  isCurrent: (signal: AbortSignal) => boolean;
} {
  const ref = useRef<AbortController | null>(null);
  useEffect(() => () => ref.current?.abort(), []);
  /*
   * ------------------
   * 参照を安定させ、依存配列へ素直に入れられるようにする。
   * ------------------
   */
  return useMemo(
    () => ({
      begin: () => {
        ref.current?.abort();
        const controller = new AbortController();
        ref.current = controller;
        return controller.signal;
      },
      isCurrent: (signal: AbortSignal) => !signal.aborted,
    }),
    [],
  );
}

/* ------------------
   adminトークンはsessionStorageのみに保持（全画面で同一キー）。
   ストレージが使えない環境（プライバシー設定等）では例外で画面を
   落とさず、メモリ内だけの保持へ倒す。
   ------------------ */
function readStoredToken(): string {
  try {
    return sessionStorage.getItem(TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

/**
 * ------------------
 * 管理者トークンの保持フック。sessionStorageだけに保存し、使えない環境ではメモリ内だけに留める。
 * ------------------
 */
export function useAdminToken(): [string, (value: string) => void] {
  const [token, setToken] = useState(readStoredToken);
  const apply = (value: string) => {
    try {
      if (value) sessionStorage.setItem(TOKEN_KEY, value);
      else sessionStorage.removeItem(TOKEN_KEY);
    } catch {
      /*
       * ------------------
       * 保存できなくてもこのタブ内では使える。
       * ------------------
       */
    }
    setToken(value);
  };
  return [token, apply];
}

/**
 * ------------------
 * 管理者トークンの入力欄。適用とクリア、保存先の説明を含む。
 * ------------------
 */
export function TokenForm({
  token,
  onApply,
  children,
}: {
  token: string;
  onApply: (value: string) => void;
  children?: React.ReactNode;
}) {
  const [input, setInput] = useState('');
  return (
    <>
      <form
        className="token-form"
        onSubmit={e => {
          e.preventDefault();
          /*
           * ------------------
           * 空入力の「適用」で設定済みトークンを消さない。
           * ------------------
           */
          if (!input.trim() && token) return;
          onApply(input.trim());
          setInput('');
        }}
      >
        <label>
          管理者トークン
          <input
            type="password"
            value={input}
            onChange={e => setInput(e.target.value)}
            placeholder={
              token
                ? '設定済み（変更する場合のみ入力）'
                : 'ATLAS_ADMIN_TOKEN の値'
            }
            autoComplete="off"
          />
        </label>
        <button type="submit">適用</button>
        {token && (
          <button type="button" onClick={() => onApply('')}>
            トークンをクリア
          </button>
        )}
        {children}
      </form>
      <p className="hint">
        トークンはこのタブの sessionStorage
        にのみ保存され、タブを閉じると消えます。 loopback
        のみの構成（トークン未設定）では入力不要です。
      </p>
    </>
  );
}
