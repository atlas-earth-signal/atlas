import {useCallback, useEffect, useRef, useState} from 'react';
import {
  SEVERITY_LABEL,
  TokenForm,
  authHeaders,
  isRecord,
  itemsOf,
  labelOf,
  totalOf,
  useAdminToken,
  useLatestRequest,
} from './common.tsx';
import {
  DECISION_KINDS,
  DECISION_LABEL,
  TRANSITION_LABEL,
  counterRows,
  decisionsPath,
  dryRunLabel,
  formatDateTime,
  pageLabel,
  relativeWindow,
  type DeliveryDecisionsResponse,
} from './delivery.ts';

const PAGE_SIZES = [50, 100, 200] as const;

type LoadState =
  | {status: 'loading'}
  | {status: 'unauthorized'}
  | {status: 'error'; message: string}
  | {status: 'ok'; data: DeliveryDecisionsResponse};

/**
 * ------------------
 * 配信判定画面。判定カウンタ・集約待ちグループ・判定履歴を表示する。
 * ------------------
 */
export function DeliveryView({
  sourceNames,
}: {
  sourceNames: Map<string, string>;
}) {
  const [token, applyTokenValue] = useAdminToken();
  const [sseLive, setSseLive] = useState(false);
  const [decision, setDecision] = useState('');
  const [source, setSource] = useState('');
  const [limit, setLimit] = useState<number>(50);
  const [offset, setOffset] = useState(0);
  const [state, setState] = useState<LoadState>({status: 'loading'});
  const [now, setNow] = useState(() => new Date());

  const latest = useLatestRequest();
  const reload = useCallback(async () => {
    const signal = latest.begin();
    try {
      const res = await fetch(
        decisionsPath({decision, source, limit, offset}),
        {
          headers: authHeaders(token),
          signal,
        },
      );
      if (!latest.isCurrent(signal)) return;
      if (res.status === 401) {
        setState({status: 'unauthorized'});
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw: unknown = await res.json();
      /*
       * ------------------
       * 形の壊れた応答でも画面を落とさず空として扱う。
       * ------------------
       */
      const stats = isRecord(raw) && isRecord(raw.stats) ? raw.stats : {};
      const items = itemsOf<DeliveryDecisionsResponse['items'][number]>(raw);
      setState({
        status: 'ok',
        data: {
          items,
          total: totalOf(raw, items.length),
          limit,
          offset,
          stats: {
            pendingDigestItems:
              typeof stats.pendingDigestItems === 'number'
                ? stats.pendingDigestItems
                : 0,
            pendingDigestBuckets:
              typeof stats.pendingDigestBuckets === 'number'
                ? stats.pendingDigestBuckets
                : 0,
            decisions: isRecord(stats.decisions)
              ? (stats.decisions as Record<string, number>)
              : {},
          },
          pendingBuckets:
            isRecord(raw) && Array.isArray(raw.pendingBuckets)
              ? (raw.pendingBuckets as DeliveryDecisionsResponse['pendingBuckets'])
              : [],
        },
      });
      setNow(new Date());
    } catch (err) {
      if (!latest.isCurrent(signal)) return;
      setState({
        status: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }, [decision, source, limit, offset, token, latest]);

  const reloadRef = useRef(reload);
  reloadRef.current = reload;

  useEffect(() => {
    void reload();
  }, [reload]);

  // ------------------------------------------------------------------
  // SSE `delivery-decision` によるライブ更新。ストリーム停止時は
  // 従来の15秒ポーリングへフォールバックする。
  // ------------------------------------------------------------------
  useEffect(() => {
    const es = new EventSource('/api/v1/stream');
    let debounce: ReturnType<typeof setTimeout> | undefined;
    es.onopen = () => setSseLive(true);
    es.onerror = () => setSseLive(false);
    es.addEventListener('delivery-decision', () => {
      clearTimeout(debounce);
      debounce = setTimeout(() => void reloadRef.current(), 300);
    });
    return () => {
      clearTimeout(debounce);
      es.close();
    };
  }, []);

  useEffect(() => {
    if (sseLive) return;
    const timer = setInterval(() => void reloadRef.current(), 15_000);
    return () => clearInterval(timer);
  }, [sseLive]);

  const applyToken = (value: string) => {
    applyTokenValue(value);
    setOffset(0);
  };

  const sourceLabel = (id: string) => sourceNames.get(id) ?? id;
  const data = state.status === 'ok' ? state.data : null;

  return (
    <div className="delivery">
      <section className="panel">
        <div className="panel-head">
          <h2>配信判定</h2>
          <span className="counts">
            即時配信・集約・繰り越しなどの判定履歴（試行モード dry-run を含む）
          </span>
        </div>
        <TokenForm token={token} onApply={applyToken}>
          <button type="button" onClick={() => void reload()}>
            再読み込み
          </button>
        </TokenForm>
        <p className="hint">
          {sseLive
            ? 'SSE 接続中: 判定の更新を即時反映します。'
            : 'SSE 切断中: 15秒ごとに自動再読み込みします。'}
        </p>

        {state.status === 'loading' && (
          <p className="empty">配信判定を読み込んでいます…</p>
        )}
        {state.status === 'unauthorized' && (
          <div className="banner" role="alert">
            管理者トークンが必要です。上の欄に ATLAS_ADMIN_TOKEN
            を入力して「適用」してください。
          </div>
        )}
        {state.status === 'error' && (
          <div className="banner" role="alert">
            配信判定の取得に失敗しました（{state.message}
            ）。接続を確認し、「再読み込み」を押してください。
          </div>
        )}

        {data && (
          <>
            <ul className="counter-grid">
              {counterRows(data.stats.decisions).map(row => (
                <li
                  key={row.kind}
                  className={row.count > 0 ? 'counter active' : 'counter'}
                >
                  <span className="counter-count">
                    {row.count.toLocaleString('ja-JP')}
                  </span>
                  <span className="counter-label">{row.label}</span>
                  <span className="counter-kind">{row.kind}</span>
                </li>
              ))}
              <li className="counter active">
                <span className="counter-count">
                  {data.stats.pendingDigestItems.toLocaleString('ja-JP')}
                </span>
                <span className="counter-label">集約待ちアイテム</span>
                <span className="counter-kind">
                  {data.stats.pendingDigestBuckets}件の集約グループ
                </span>
              </li>
            </ul>

            <h3>集約待ち（保留中のグループ）</h3>
            {data.pendingBuckets.length === 0 ? (
              <p className="empty">集約待ちのアイテムはありません。</p>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>情報源</th>
                      <th>種別</th>
                      <th>件数</th>
                      <th>相殺（件）</th>
                      <th>初期同期（件）</th>
                      <th>繰り越し（最大回数）</th>
                      <th>集約締切</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.pendingBuckets.map(b => (
                      <tr key={b.bucketKey}>
                        <td>
                          {sourceLabel(b.sourceId)}
                          <span className="sub">{b.sourceId}</span>
                        </td>
                        <td className="mono">{b.kinds.join(', ') || '—'}</td>
                        <td className="num">
                          {b.count.toLocaleString('ja-JP')}
                        </td>
                        <td className="num">{b.offsetCount}</td>
                        <td className="num">{b.initialSyncCount}</td>
                        <td className="num">{b.maxCarriedCount}回</td>
                        <td>
                          {formatDateTime(b.windowEndsAt)}
                          <span className="sub">
                            {relativeWindow(b.windowEndsAt, now)}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="panel-head history-head">
              <h3>判定履歴</h3>
              <div className="filters">
                <label>
                  判定
                  <select
                    value={decision}
                    onChange={e => {
                      setDecision(e.target.value);
                      setOffset(0);
                    }}
                  >
                    <option value="">すべて</option>
                    {DECISION_KINDS.map(k => (
                      <option key={k} value={k}>
                        {DECISION_LABEL[k]}（{k}）
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  情報源
                  <select
                    value={source}
                    onChange={e => {
                      setSource(e.target.value);
                      setOffset(0);
                    }}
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
                  表示件数
                  <select
                    value={limit}
                    onChange={e => {
                      setLimit(Number(e.target.value));
                      setOffset(0);
                    }}
                  >
                    {PAGE_SIZES.map(n => (
                      <option key={n} value={n}>
                        {n}件
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>
            {data.items.length === 0 ? (
              <p className="empty">
                条件に合う判定履歴はありません。判定や情報源の条件を変えてお試しください。
              </p>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>時刻</th>
                      <th>情報源</th>
                      <th>種別</th>
                      <th>重要度</th>
                      <th>遷移</th>
                      <th>判定</th>
                      <th>詳細</th>
                      <th>配信</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map(d => (
                      <tr key={d.id}>
                        <td className="nowrap">
                          {formatDateTime(d.createdAt)}
                        </td>
                        <td>
                          {sourceLabel(d.sourceId)}
                          <span className="sub">{d.sourceId}</span>
                        </td>
                        <td className="mono">{d.kind ?? '—'}</td>
                        <td>
                          {d.severity
                            ? (labelOf(SEVERITY_LABEL, d.severity) ??
                              d.severity)
                            : '—'}
                        </td>
                        <td>
                          {d.transition
                            ? (labelOf(TRANSITION_LABEL, d.transition) ??
                              d.transition)
                            : '—'}
                        </td>
                        <td>
                          <span className={`badge decision-${d.decision}`}>
                            {labelOf(DECISION_LABEL, d.decision) ?? d.decision}
                          </span>
                        </td>
                        <td className="detail">{d.detail ?? '—'}</td>
                        <td className="nowrap">{dryRunLabel(d)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="pager">
              <button
                type="button"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - limit))}
              >
                前へ
              </button>
              <span>
                {pageLabel(data.total, limit, offset, data.items.length)}
              </span>
              <button
                type="button"
                disabled={offset + data.items.length >= data.total}
                onClick={() => setOffset(offset + limit)}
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
