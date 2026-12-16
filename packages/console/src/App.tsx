import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {DeliveryView} from './DeliveryView.tsx';
import {DisplayView} from './DisplayView.tsx';
import {StudioView} from './StudioView.tsx';
import {MapView} from './MapView.tsx';
import {ArchiveView} from './ArchiveView.tsx';
import {ApprovalsView} from './ApprovalsView.tsx';
import {
  SEVERITIES,
  SEVERITY_LABEL,
  STATUS_LABEL,
  itemsOf,
  labelOf,
  magnitudeText,
  type EventDto,
} from './common.tsx';
import {apiBase, apiUrl, isNativeShell, setApiBase} from './api-base.ts';

interface SourceDto {
  id: string;
  displayName: string;
  attribution: string | null;
  coverageNote: string | null;
  implementation: string;
  health: string;
  lastSuccessAt: string | null;
}

const HEALTH_LABEL: Record<string, string> = {
  ok: '正常',
  error: '異常',
  unknown: '不明',
  disabled: '無効',
  'not-implemented': '未実装',
};

async function fetchJson(path: string, signal: AbortSignal): Promise<unknown> {
  const res = await fetch(path, {signal});
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json() as Promise<unknown>;
}

/*
 * ------------------
 * 日時表示。不正な値は原文を出し、"Invalid Date" を出さない。
 * ------------------
 */
function dateText(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('ja-JP');
}

type Tab =
  | 'overview'
  | 'display'
  | 'broadcast'
  | 'studio'
  | 'map'
  | 'archive'
  | 'approvals'
  | 'delivery';

const TABS: {id: Tab; hash: string; label: string}[] = [
  {id: 'overview', hash: '#/', label: '概要'},
  {id: 'display', hash: '#/display', label: '常時表示'},
  {id: 'map', hash: '#/map', label: '地図'},
  {id: 'archive', hash: '#/archive', label: 'アーカイブ'},
  {id: 'approvals', hash: '#/approvals', label: '承認'},
  {id: 'delivery', hash: '#/delivery', label: '配信判定'},
];

function tabFromHash(): Tab {
  /* ------------------
     配信画面はタブには出さず、URL直接指定（OBSブラウザソース）専用。
     ------------------ */
  const hash = window.location.hash.split('?')[0];
  if (hash === '#/broadcast') return 'broadcast';
  if (hash === '#/studio') return 'studio';
  return TABS.find(t => t.hash === hash)?.id ?? 'overview';
}

/**
 * ------------------
 * コンソールのルート。概要・常時表示・地図・アーカイブ・承認・配信判定のタブを切り替える。
 * ------------------
 */
export function App() {
  const [tab, setTab] = useState<Tab>(tabFromHash);
  const [events, setEvents] = useState<EventDto[]>([]);
  const [sources, setSources] = useState<SourceDto[]>([]);
  const [severity, setSeverity] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [apiBaseDraft, setApiBaseDraft] = useState<string | null>(null);

  /* ------------------
     取得の競合対策: 前回リクエストを中断し、古い応答が新しい
     フィルタ結果を上書きしないようにする。
     ------------------ */
  const abortRef = useRef<AbortController | null>(null);
  const reload = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const q = severity
        ? `?severity=${encodeURIComponent(severity)}&limit=100`
        : '?limit=100';
      const [ev, src] = await Promise.all([
        fetchJson(`/api/v1/events${q}`, controller.signal),
        fetchJson('/api/v1/sources', controller.signal),
      ]);
      if (controller.signal.aborted) return;
      setEvents(itemsOf<EventDto>(ev));
      setSources(itemsOf<SourceDto>(src));
      setError(null);
      setLoaded(true);
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [severity]);

  const reloadRef = useRef(reload);
  reloadRef.current = reload;

  useEffect(() => {
    void reload();
    const timer = setInterval(() => {
      if (!document.hidden) void reloadRef.current();
    }, 30_000);
    return () => {
      clearInterval(timer);
      abortRef.current?.abort();
    };
  }, [reload]);

  /* ------------------
     SSEは severity 変更で張り替えない（再接続のたびに再生バッファを
     消費する）。イベントの連打はデバウンスして1回の再取得にまとめる。
     ------------------ */
  useEffect(() => {
    const es = new EventSource('/api/v1/stream');
    let debounce: ReturnType<typeof setTimeout> | undefined;
    es.onopen = () => setLive(true);
    es.onerror = () => setLive(false);
    es.addEventListener('event', () => {
      clearTimeout(debounce);
      debounce = setTimeout(() => void reloadRef.current(), 300);
    });
    return () => {
      clearTimeout(debounce);
      es.close();
    };
  }, []);

  useEffect(() => {
    const onHash = () => setTab(tabFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const counts = useMemo(() => {
    const ok = sources.filter(s => s.health === 'ok').length;
    const err = sources.filter(s => s.health === 'error').length;
    // キー未設定（無効・不明）は分母から外し、実働経路だけ数える。
    return {ok, err, total: ok + err};
  }, [sources]);

  const sourceNames = useMemo(
    () => new Map(sources.map(s => [s.id, s.displayName])),
    [sources],
  );

  /* ------------------
     常時表示は投影専用の全画面レイアウトで、通常の見出しや
     タブは出さない（戻る導線は画面内の操作ボタンに置く）。
     ------------------ */
  /* ------------------
     Androidアプリ等の別オリジン実行では接続先サーバーが要る。
     未設定の初回は入力を促し、変更後は再読み込みして張り替える。
     ------------------ */
  /* ------------------
     window.prompt はAndroid WebViewで使えないため、画面内の
     入力欄で接続先を受け取る。未設定の初回は自動で開く。
     ------------------ */
  const editApiBase = () => setApiBaseDraft(apiBase() || 'http://atlas:8787');
  useEffect(() => {
    if (isNativeShell() && !apiBase()) editApiBase();
    // 初回だけ促す。
  }, []);

  if (tab === 'display') return <DisplayView />;
  if (tab === 'broadcast') return <DisplayView broadcast />;
  if (tab === 'studio') return <StudioView />;

  return (
    <div className="layout">
      <header className="header">
        <h1>ATLAS</h1>
        <span className="subtitle">災害・インフラ情報コンソール</span>
        <span className={live ? 'live on' : 'live'}>
          {live ? '● 接続中' : '○ 切断中'}
        </span>
        {(isNativeShell() || apiBase()) && (
          <button type="button" className="tab" onClick={editApiBase}>
            接続先{apiBase() ? `: ${apiBase()}` : 'を設定'}
          </button>
        )}
      </header>
      {apiBaseDraft !== null && (
        <form
          className="banner"
          onSubmit={e => {
            e.preventDefault();
            setApiBase(apiBaseDraft);
            window.location.reload();
          }}
        >
          <label>
            ATLASサーバーの接続先URL（例: http://atlas:8787）
            <input
              value={apiBaseDraft}
              onChange={e => setApiBaseDraft(e.target.value)}
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              style={{display: 'block', width: '100%', marginTop: 8}}
            />
          </label>
          <div style={{marginTop: 8, display: 'flex', gap: 8}}>
            <button type="submit" className="tab active">
              保存して接続
            </button>
            <button
              type="button"
              className="tab"
              onClick={() => setApiBaseDraft(null)}
            >
              あとで
            </button>
          </div>
        </form>
      )}
      <nav className="tabs" aria-label="表示切替">
        {TABS.map(t => (
          <a
            key={t.id}
            href={t.hash}
            className={tab === t.id ? 'tab active' : 'tab'}
          >
            {t.label}
          </a>
        ))}
      </nav>
      {error && tab === 'overview' && (
        <div className="banner" role="alert">
          イベントと情報源の取得に失敗しました（{error}
          ）。接続を確認してください。30秒ごとに自動で再取得します。
        </div>
      )}
      {tab === 'map' ? (
        <MapView />
      ) : tab === 'archive' ? (
        <ArchiveView sourceNames={sourceNames} />
      ) : tab === 'approvals' ? (
        <ApprovalsView sourceNames={sourceNames} />
      ) : tab === 'delivery' ? (
        <DeliveryView sourceNames={sourceNames} />
      ) : (
        <main className="main">
          <section className="panel events">
            <div className="panel-head">
              <h2>イベント</h2>
              <label>
                重要度
                <select
                  value={severity}
                  onChange={e => setSeverity(e.target.value)}
                >
                  <option value="">すべて</option>
                  {SEVERITIES.map(s => (
                    <option key={s} value={s}>
                      {SEVERITY_LABEL[s]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {events.length === 0 ? (
              <p className="empty">
                {loaded
                  ? '表示できるイベントはまだありません。新しいイベントを検知するとここに表示されます。'
                  : 'イベントを読み込んでいます…'}
              </p>
            ) : (
              <ul className="event-list">
                {events.map(e => (
                  <li key={e.id} className={`event sev-${e.severity}`}>
                    <div className="event-title">
                      <span className="badge">
                        {labelOf(SEVERITY_LABEL, e.severity) ?? e.severity}
                      </span>
                      <span>{e.title}</span>
                      {e.status !== 'active' && (
                        <span className="status">
                          {labelOf(STATUS_LABEL, e.status) ?? e.status}
                        </span>
                      )}
                    </div>
                    <div className="event-meta">
                      {e.occurredAt ? (
                        <time>{dateText(e.occurredAt)}</time>
                      ) : e.firstSeenAt ? (
                        <time>検知 {dateText(e.firstSeenAt)}</time>
                      ) : null}
                      {e.region && <span>{e.region}</span>}
                      {magnitudeText(e) && <span>{magnitudeText(e)}</span>}
                      {e.source?.attribution && (
                        <span>{e.source.attribution}</span>
                      )}
                      <a
                        href={apiUrl(
                          `/api/v1/events/${encodeURIComponent(e.id)}/image.svg`,
                        )}
                        target="_blank"
                        rel="noreferrer"
                      >
                        速報画像
                      </a>
                    </div>
                    {e.body && <p className="event-body">{e.body}</p>}
                  </li>
                ))}
              </ul>
            )}
          </section>
          <aside className="panel sources">
            <div className="panel-head">
              <h2>情報源</h2>
              <span className="counts">
                正常 {counts.ok}件 / 異常 {counts.err}件 / 全{counts.total}件
              </span>
            </div>
            <ul className="source-list">
              {sources.map(s => (
                <li key={s.id}>
                  <span className={`dot health-${s.health}`} aria-hidden />
                  <span className="source-name">{s.displayName}</span>
                  <span className="source-health">
                    {(s.id === 'dmdss' || s.id === 'cwa') &&
                    (s.health === 'disabled' || s.health === 'unknown')
                      ? 'キー未設定'
                      : (labelOf(HEALTH_LABEL, s.health) ?? s.health)}
                  </span>
                </li>
              ))}
            </ul>
          </aside>
        </main>
      )}
      <footer className="app-footer">
        ATLASは非公式の情報集約です。遅延・欠落・誤りがあり得ます。
        避難判断には使わず、気象庁・自治体などの公式発表を確認してください。
      </footer>
    </div>
  );
}
