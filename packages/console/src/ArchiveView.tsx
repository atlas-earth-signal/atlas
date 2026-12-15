import {useCallback, useEffect, useState} from 'react';
import {
  KINDS,
  SEVERITIES,
  SEVERITY_LABEL,
  STATUS_LABEL,
  TokenForm,
  itemsOf,
  authHeaders,
  magnitudeText,
  totalOf,
  useAdminToken,
  useLatestRequest,
  labelOf,
} from './common.tsx';
import {
  archivePath,
  hasActiveFilter,
  type ArchiveFilter,
  type ArchiveResponse,
} from './archive.ts';
import {formatDateTime, pageLabel} from './delivery.ts';

const PAGE_SIZE = 50;
const EMPTY: ArchiveFilter = {
  from: '',
  to: '',
  source: '',
  kind: '',
  severity: '',
  status: '',
  q: '',
  limit: PAGE_SIZE,
  offset: 0,
};

type LoadState =
  | {status: 'loading'}
  | {status: 'unauthorized'}
  | {status: 'error'; message: string}
  | {status: 'ok'; data: ArchiveResponse};

/**
 * ------------------
 * アーカイブ検索画面。期間・情報源・種別・重要度・状態・キーワードで絞り込む。
 * ------------------
 */
export function ArchiveView({sourceNames}: {sourceNames: Map<string, string>}) {
  const [token, applyToken] = useAdminToken();
  const [draft, setDraft] = useState<ArchiveFilter>(EMPTY);
  const [applied, setApplied] = useState<ArchiveFilter>(EMPTY);
  const [state, setState] = useState<LoadState>({status: 'loading'});

  const latest = useLatestRequest();
  const reload = useCallback(async () => {
    const signal = latest.begin();
    setState(prev => (prev.status === 'ok' ? prev : {status: 'loading'}));
    try {
      const res = await fetch(archivePath(applied), {
        headers: authHeaders(token),
        signal,
      });
      if (!latest.isCurrent(signal)) return;
      if (res.status === 401) {
        setState({status: 'unauthorized'});
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw: unknown = await res.json();
      const items = itemsOf<ArchiveResponse['items'][number]>(raw);
      setState({
        status: 'ok',
        data: {
          items,
          total: totalOf(raw, items.length),
          limit: applied.limit,
          offset: applied.offset,
        },
      });
    } catch (err) {
      if (!latest.isCurrent(signal)) return;
      setState({
        status: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }, [applied, token, latest]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const set = (patch: Partial<ArchiveFilter>) =>
    setDraft(d => ({...d, ...patch}));
  const search = () => setApplied({...draft, offset: 0});
  const clear = () => {
    setDraft(EMPTY);
    setApplied(EMPTY);
  };
  const page = (offset: number) => {
    const next = {...applied, offset};
    setDraft(next);
    setApplied(next);
  };

  const data = state.status === 'ok' ? state.data : null;

  return (
    <div className="view">
      <section className="panel">
        <div className="panel-head">
          <h2>アーカイブ検索</h2>
          <span className="counts">
            {state.status === 'unauthorized'
              ? '認証エラー'
              : token
                ? '管理者表示（詳細情報含む）'
                : '公開表示'}
          </span>
        </div>
        <TokenForm token={token} onApply={applyToken}>
          <button type="button" onClick={() => void reload()}>
            再読み込み
          </button>
        </TokenForm>
        <p className="hint">
          検索できる期間はサーバーの保持期間設定に従います。保持期限を過ぎた
          イベントは表示されません。トークンがある場合は管理者向け詳細
          （情報源ID・初回/最終検知時刻など）も表示します。
        </p>

        <form
          className="filter-form"
          onSubmit={e => {
            e.preventDefault();
            search();
          }}
        >
          <label>
            開始日時（発生時刻）
            <input
              type="datetime-local"
              value={draft.from}
              onChange={e => set({from: e.target.value})}
            />
          </label>
          <label>
            終了日時（発生時刻）
            <input
              type="datetime-local"
              value={draft.to}
              onChange={e => set({to: e.target.value})}
            />
          </label>
          <label>
            情報源
            <select
              value={draft.source}
              onChange={e => set({source: e.target.value})}
            >
              <option value="">すべて</option>
              {[...sourceNames.entries()].map(([id, name]) => (
                <option key={id} value={id}>
                  {name}（{id}）
                </option>
              ))}
            </select>
          </label>
          <label>
            種別
            <select
              value={draft.kind}
              onChange={e => set({kind: e.target.value})}
            >
              <option value="">すべて</option>
              {KINDS.map(k => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
          </label>
          <label>
            重要度
            <select
              value={draft.severity}
              onChange={e => set({severity: e.target.value})}
            >
              <option value="">すべて</option>
              {SEVERITIES.map(s => (
                <option key={s} value={s}>
                  {SEVERITY_LABEL[s]}
                </option>
              ))}
            </select>
          </label>
          <label>
            状態
            <select
              value={draft.status}
              onChange={e => set({status: e.target.value})}
            >
              <option value="">すべて</option>
              {Object.entries(STATUS_LABEL).map(([v, label]) => (
                <option key={v} value={v}>
                  {label}（{v}）
                </option>
              ))}
            </select>
          </label>
          <label className="filter-q">
            キーワード
            <input
              type="search"
              value={draft.q}
              placeholder="タイトル・地域など"
              onChange={e => set({q: e.target.value})}
            />
          </label>
          <div className="filter-actions">
            <button type="submit" className="btn primary">
              検索
            </button>
            <button type="button" className="btn" onClick={clear}>
              条件をクリア
            </button>
          </div>
        </form>

        {state.status === 'loading' && (
          <p className="empty">アーカイブを検索しています…</p>
        )}
        {state.status === 'unauthorized' && (
          <div className="banner" role="alert">
            認証に失敗しました（401）。トークンが正しいか確認するか、
            トークンをクリアして公開表示で検索してください。
          </div>
        )}
        {state.status === 'error' && (
          <div className="banner" role="alert">
            アーカイブの取得に失敗しました（{state.message}）。
            接続を確認し、「再読み込み」を押してください。
            （アーカイブAPIが未提供の環境ではこの表示になります）
          </div>
        )}

        {data && (
          <>
            {data.items.length === 0 ? (
              <p className="empty">
                {hasActiveFilter(applied)
                  ? '条件に合うイベントはありません。期間やキーワードを変えてお試しください。'
                  : 'アーカイブにイベントはまだありません。'}
              </p>
            ) : (
              <ul className="event-list archive-list">
                {data.items.map(e => (
                  <li key={e.id} className={`event sev-${e.severity}`}>
                    <div className="event-title">
                      <span className="badge">
                        {labelOf(SEVERITY_LABEL, e.severity) ?? e.severity}
                      </span>
                      <span>{e.title}</span>
                      <span className="status">
                        {labelOf(STATUS_LABEL, e.status) ?? e.status}
                      </span>
                    </div>
                    <div className="event-meta">
                      <span>{formatDateTime(e.occurredAt)}</span>
                      {e.region && <span>{e.region}</span>}
                      <span>
                        種別 <span className="mono">{e.kind}</span>
                      </span>
                      {magnitudeText(e) && <span>{magnitudeText(e)}</span>}
                      {e.latitude !== null &&
                        e.latitude !== undefined &&
                        e.longitude !== null &&
                        e.longitude !== undefined && (
                          <span className="mono">
                            {e.latitude.toFixed(3)}, {e.longitude.toFixed(3)}
                          </span>
                        )}
                      {e.source?.attribution && (
                        <span>{e.source.attribution}</span>
                      )}
                      {e.sourceId && (
                        <span>
                          {sourceNames.get(e.sourceId) ?? e.sourceId}
                          <span className="sub-inline">（{e.sourceId}）</span>
                        </span>
                      )}
                      {e.firstSeenAt && (
                        <span>初回検知 {formatDateTime(e.firstSeenAt)}</span>
                      )}
                      {e.lastSeenAt && (
                        <span>最終検知 {formatDateTime(e.lastSeenAt)}</span>
                      )}
                    </div>
                    {e.body && <p className="event-body">{e.body}</p>}
                  </li>
                ))}
              </ul>
            )}
            <div className="pager">
              <button
                type="button"
                disabled={applied.offset === 0}
                onClick={() => page(Math.max(0, applied.offset - PAGE_SIZE))}
              >
                前へ
              </button>
              <span>
                {pageLabel(
                  data.total,
                  PAGE_SIZE,
                  applied.offset,
                  data.items.length,
                )}
              </span>
              <button
                type="button"
                disabled={applied.offset + data.items.length >= data.total}
                onClick={() => page(applied.offset + PAGE_SIZE)}
              >
                次へ
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
