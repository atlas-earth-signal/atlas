import {useCallback, useEffect, useState} from 'react';
import {
  SEVERITY_LABEL,
  TokenForm,
  authHeaders,
  isRecord,
  itemsOf,
  labelOf,
  magnitudeText,
  totalOf,
  useAdminToken,
  useLatestRequest,
} from './common.tsx';
import {
  APPROVAL_STATUS_LABEL,
  applyDecision,
  approvalActionPath,
  isActionable,
  pendingCount,
  type ApprovalItem,
} from './approvals.ts';
import {TRANSITION_LABEL, formatDateTime} from './delivery.ts';

type LoadState =
  | {status: 'loading'}
  | {status: 'unauthorized'; code: number}
  | {status: 'error'; message: string}
  | {status: 'ok'; items: ApprovalItem[]; total: number};

/**
 * ------------------
 * 承認キュー画面。承認待ち一覧と承認・却下操作、判定メモ入力を持つ。
 * ------------------
 */
export function ApprovalsView({
  sourceNames,
}: {
  sourceNames: Map<string, string>;
}) {
  const [token, applyToken] = useAdminToken();
  const [state, setState] = useState<LoadState>({status: 'loading'});
  const [note, setNote] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<'approve' | 'reject' | null>(
    null,
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const latest = useLatestRequest();
  const reload = useCallback(async () => {
    const signal = latest.begin();
    try {
      const res = await fetch('/api/v1/approvals', {
        headers: authHeaders(token),
        signal,
      });
      if (!latest.isCurrent(signal)) return;
      if (res.status === 401 || res.status === 403) {
        setState({status: 'unauthorized', code: res.status});
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw: unknown = await res.json();
      const items = itemsOf<ApprovalItem>(raw);
      setState({status: 'ok', items, total: totalOf(raw, items.length)});
    } catch (err) {
      if (!latest.isCurrent(signal)) return;
      setState({
        status: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }, [token, latest]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const act = async (item: ApprovalItem, action: 'approve' | 'reject') => {
    const label = action === 'approve' ? '承認' : '却下';
    const title = item.event?.title ?? item.eventId ?? item.id;
    const consequence =
      action === 'approve'
        ? '承認すると、このイベントの配信が解放されます。'
        : '却下すると、このイベントは配信されません。';
    if (!window.confirm(`「${title}」を${label}しますか？\n${consequence}`))
      return;
    setBusyId(item.id);
    setBusyAction(action);
    setActionError(null);
    setNotice(null);
    try {
      const res = await fetch(approvalActionPath(item.id, action), {
        method: 'POST',
        headers: {'Content-Type': 'application/json', ...authHeaders(token)},
        body: JSON.stringify(note.trim() ? {note: note.trim()} : {}),
      });
      if (res.status === 401 || res.status === 403) {
        setActionError(
          `権限がありません（${res.status}）。operator 以上のトークンを設定してください。`,
        );
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rawUpdated: unknown = await res.json();
      const updated = (isRecord(rawUpdated)
        ? rawUpdated
        : {}) as unknown as ApprovalItem;
      setState(prev =>
        prev.status === 'ok'
          ? {
              ...prev,
              items: applyDecision(prev.items, {
                ...updated,
                status:
                  updated.status ??
                  (action === 'approve' ? 'approved' : 'rejected'),
              }),
            }
          : prev,
      );
      setNotice(
        action === 'approve'
          ? `「${title}」を承認しました。配信キューへ解放されました。`
          : `「${title}」を却下しました。このイベントは配信されません。`,
      );
    } catch (err) {
      setActionError(
        `${label}に失敗しました（${err instanceof Error ? err.message : String(err)}）。` +
          '既に判定済みの可能性もあります。「再読み込み」で最新の状態を確認してください。',
      );
    } finally {
      setBusyId(null);
      setBusyAction(null);
    }
  };

  const items = state.status === 'ok' ? state.items : [];

  return (
    <div className="view">
      <section className="panel">
        <div className="panel-head">
          <h2>承認キュー</h2>
          <span className="counts">
            {state.status === 'ok'
              ? `承認待ち ${pendingCount(items)}件 / 全${state.total}件`
              : 'operator以上の権限が必要です'}
          </span>
        </div>
        <TokenForm token={token} onApply={applyToken}>
          <button type="button" onClick={() => void reload()}>
            再読み込み
          </button>
        </TokenForm>
        <label className="note-field">
          判定メモ（任意・承認と却下のどちらにも付けられます。500文字まで）
          <input
            type="text"
            value={note}
            onChange={e => setNote(e.target.value)}
            placeholder="例: 誤検知のため却下"
            maxLength={500}
          />
        </label>

        {notice && (
          <div className="banner ok" role="status">
            {notice}
          </div>
        )}
        {actionError && (
          <div className="banner" role="alert">
            {actionError}
          </div>
        )}
        {state.status === 'loading' && (
          <p className="empty">承認キューを読み込んでいます…</p>
        )}
        {state.status === 'unauthorized' && (
          <div className="banner" role="alert">
            {state.code === 403
              ? 'このトークンには承認キューの権限がありません（403）。operator 以上のトークンを設定してください。'
              : '管理者トークンが必要です（401）。上の欄に operator 以上のトークンを入力して「適用」してください。'}
          </div>
        )}
        {state.status === 'error' && (
          <div className="banner" role="alert">
            承認キューの取得に失敗しました（{state.message}）。
            接続を確認し、「再読み込み」を押してください。
            （承認APIが未提供の環境ではこの表示になります）
          </div>
        )}

        {state.status === 'ok' &&
          (items.length === 0 ? (
            <p className="empty">
              承認申請はありません。新しい申請が届くとここに表示されます。
            </p>
          ) : (
            <ul className="event-list approval-list">
              {items.map(item => (
                <li
                  key={item.id}
                  className={`event sev-${item.severity ?? 'info'}`}
                >
                  <div className="event-title">
                    {item.severity && (
                      <span className="badge">
                        {labelOf(SEVERITY_LABEL, item.severity) ??
                          item.severity}
                      </span>
                    )}
                    <span>{item.event?.title ?? item.eventId ?? item.id}</span>
                    <span className={`badge approval-${item.status}`}>
                      {labelOf(APPROVAL_STATUS_LABEL, item.status) ??
                        item.status}
                    </span>
                  </div>
                  <div className="event-meta">
                    <span>申請 {formatDateTime(item.createdAt)}</span>
                    {item.event?.occurredAt && (
                      <span>発生 {formatDateTime(item.event.occurredAt)}</span>
                    )}
                    {item.event?.region && <span>{item.event.region}</span>}
                    <span>
                      {sourceNames.get(item.sourceId) ?? item.sourceId}
                      <span className="sub-inline">（{item.sourceId}）</span>
                    </span>
                    {item.kind && <span className="mono">{item.kind}</span>}
                    {item.transition && (
                      <span>
                        {labelOf(TRANSITION_LABEL, item.transition) ??
                          item.transition}
                      </span>
                    )}
                    {item.event && magnitudeText(item.event) && (
                      <span>{magnitudeText(item.event)}</span>
                    )}
                    {item.note && <span>メモ: {item.note}</span>}
                  </div>
                  {item.event?.body && (
                    <p className="event-body">{item.event.body}</p>
                  )}
                  {isActionable(item) && (
                    <div className="approval-actions">
                      <button
                        type="button"
                        className="btn primary"
                        disabled={busyId !== null}
                        onClick={() => void act(item, 'approve')}
                      >
                        {busyId === item.id && busyAction === 'approve'
                          ? '承認しています…'
                          : '承認'}
                      </button>
                      <button
                        type="button"
                        className="btn danger"
                        disabled={busyId !== null}
                        onClick={() => void act(item, 'reject')}
                      >
                        {busyId === item.id && busyAction === 'reject'
                          ? '却下しています…'
                          : '却下'}
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          ))}
      </section>
    </div>
  );
}
