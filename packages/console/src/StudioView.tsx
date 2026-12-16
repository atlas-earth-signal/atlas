import {useCallback, useEffect, useRef, useState} from 'react';
import {itemsOf, type EventDto} from './common.tsx';
import {alertLevel, dedupeQuakes} from './display.ts';

/*
 * ------------------
 * 配信スタジオ。警戒レベルに応じてOBSのシーンを自動で
 * 切り替える制御画面。ATLAS.exe --studio で単体ウィンドウ
 * として開く想定。OBS連携はobs-websocket v5。
 * ------------------
 */

type SceneKey = 'standby' | 'normal' | 'alert' | 'danger' | 'break' | 'ending';

const SCENE_LABEL: Record<SceneKey, string> = {
  standby: '待機画面',
  normal: '平常監視',
  alert: '警戒中',
  danger: '速報・危険',
  break: '休憩画面',
  ending: '終了画面',
};

interface StudioSettings {
  obsUrl: string;
  obsPassword: string;
  scenes: Record<SceneKey, string>;
  auto: boolean;
}

const DEFAULT_SETTINGS: StudioSettings = {
  obsUrl: 'ws://127.0.0.1:4455',
  obsPassword: '',
  scenes: {
    standby: '待機',
    normal: '平常',
    alert: '警戒',
    danger: '速報',
    break: '休憩',
    ending: '終了',
  },
  auto: true,
};

function loadSettings(): StudioSettings {
  try {
    const raw = localStorage.getItem('atlas-studio');
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<StudioSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      scenes: {...DEFAULT_SETTINGS.scenes, ...(parsed.scenes ?? {})},
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

/**
 * ------------------
 * obs-websocket v5 の最小クライアント。
 * 認証（SHA-256）・シーン切替・シーン一覧取得だけを行う。
 * ------------------
 */
class ObsClient {
  private ws: WebSocket | null = null;
  private seq = 0;
  onState: (connected: boolean, scenes: string[]) => void = () => undefined;

  async connect(url: string, password: string): Promise<void> {
    this.disconnect();
    const ws = new WebSocket(url);
    this.ws = ws;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('接続タイムアウト')),
        5000,
      );
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error('OBSへ接続できません'));
      };
      ws.onmessage = async ev => {
        const msg = JSON.parse(String(ev.data)) as {
          op: number;
          d: Record<string, unknown>;
        };
        if (msg.op === 0) {
          const auth = msg.d.authentication as
            {challenge: string; salt: string} | undefined;
          const identify: Record<string, unknown> = {rpcVersion: 1};
          if (auth) {
            const sha = async (text: string) => {
              const buf = await crypto.subtle.digest(
                'SHA-256',
                new TextEncoder().encode(text),
              );
              return btoa(String.fromCharCode(...new Uint8Array(buf)));
            };
            const secret = await sha(password + auth.salt);
            identify.authentication = await sha(secret + auth.challenge);
          }
          ws.send(JSON.stringify({op: 1, d: identify}));
        } else if (msg.op === 2) {
          clearTimeout(timer);
          this.onState(true, []);
          void this.request('GetSceneList').then(d => {
            const scenes = (
              (d.scenes as {sceneName: string}[] | undefined) ?? []
            ).map(s => s.sceneName);
            this.onState(true, scenes);
          });
          resolve();
        }
      };
      ws.onclose = () => this.onState(false, []);
    });
  }

  disconnect(): void {
    this.ws?.close();
    this.ws = null;
  }

  request(
    type: string,
    data: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('OBS未接続'));
    }
    const requestId = `r${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('OBS応答なし')), 5000);
      const handler = (ev: MessageEvent) => {
        const msg = JSON.parse(String(ev.data)) as {
          op: number;
          d: {
            requestId?: string;
            requestStatus?: {result: boolean};
            responseData?: Record<string, unknown>;
          };
        };
        if (msg.op === 7 && msg.d.requestId === requestId) {
          clearTimeout(timer);
          ws.removeEventListener('message', handler);
          if (msg.d.requestStatus?.result) {
            resolve(msg.d.responseData ?? {});
          } else {
            reject(new Error(`${type} が失敗しました`));
          }
        }
      };
      ws.addEventListener('message', handler);
      ws.send(
        JSON.stringify({
          op: 6,
          d: {requestType: type, requestId, requestData: data},
        }),
      );
    });
  }

  async setScene(name: string): Promise<void> {
    await this.request('SetCurrentProgramScene', {sceneName: name});
  }
}

export function StudioView() {
  const [settings, setSettings] = useState<StudioSettings>(loadSettings);
  const [level, setLevel] = useState('平常監視中');
  const [current, setCurrent] = useState<SceneKey>('normal');
  const [obsConnected, setObsConnected] = useState(false);
  const [obsScenes, setObsScenes] = useState<string[]>([]);
  const [log, setLog] = useState<string[]>([]);
  const obsRef = useRef(new ObsClient());
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const currentRef = useRef(current);
  currentRef.current = current;
  const manualUntilRef = useRef(0);

  const addLog = useCallback((line: string) => {
    setLog(prev =>
      [`${new Date().toLocaleTimeString('ja-JP')} ${line}`, ...prev].slice(
        0,
        30,
      ),
    );
  }, []);

  useEffect(() => {
    localStorage.setItem('atlas-studio', JSON.stringify(settings));
  }, [settings]);

  const switchScene = useCallback(
    async (key: SceneKey, reason: string) => {
      if (currentRef.current === key) return;
      const name = settingsRef.current.scenes[key];
      try {
        await obsRef.current.setScene(name);
        setCurrent(key);
        addLog(`シーン切替: ${SCENE_LABEL[key]}（${name}）— ${reason}`);
      } catch (error) {
        addLog(
          `OBS切替失敗: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
    [addLog],
  );

  /*
   * ------------------
   * 警戒レベルを10秒ごとに見て、自動切換えする。
   * 手動切替後は10分間、自動切換えを止める。
   * ------------------
   */
  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      try {
        const [eventsRes, quakesRes] = await Promise.all([
          fetch('/api/v1/events?limit=200'),
          fetch('/api/v1/events?kind=quake&limit=60'),
        ]);
        if (!eventsRes.ok || !quakesRes.ok) {
          throw new Error('取得失敗');
        }
        const events = itemsOf<EventDto>(await eventsRes.json());
        const quakes = dedupeQuakes(itemsOf<EventDto>(await quakesRes.json()));
        if (cancelled) return;
        const result = alertLevel(events, quakes, Date.now());
        setLevel(result.label);
        if (!settingsRef.current.auto) return;
        if (Date.now() < manualUntilRef.current) return;
        const key: SceneKey =
          result.level === 'danger'
            ? 'danger'
            : result.level === 'warning' || result.level === 'caution'
              ? 'alert'
              : 'normal';
        void switchScene(key, `警戒レベル ${result.label}`);
      } catch {
        /* ------------------
           取得失敗時は現在のシーンを保つ。
           ------------------ */
      }
    };
    void tick();
    const timer = setInterval(tick, 10_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [switchScene]);

  const connectObs = async () => {
    obsRef.current.onState = (connected, scenes) => {
      setObsConnected(connected);
      if (scenes.length) setObsScenes(scenes);
    };
    try {
      await obsRef.current.connect(settings.obsUrl, settings.obsPassword);
      addLog('OBSへ接続しました');
    } catch (error) {
      addLog(
        `OBS接続失敗: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  return (
    <div className="studio-root">
      <header className="studio-head">
        <strong>ATLAS 配信スタジオ</strong>
        <span>警戒レベル: {level}</span>
        <span>現在シーン: {SCENE_LABEL[current]}</span>
        <span>{obsConnected ? '● OBS接続中' : '○ OBS未接続'}</span>
      </header>

      <section className="studio-scenes" aria-label="シーン切替">
        {(Object.keys(SCENE_LABEL) as SceneKey[]).map(key => (
          <button
            key={key}
            type="button"
            className={current === key ? 'active' : ''}
            onClick={() => {
              manualUntilRef.current = Date.now() + 10 * 60_000;
              void switchScene(key, '手動切替（自動は10分停止）');
            }}
          >
            {SCENE_LABEL[key]}
            <small>{settings.scenes[key]}</small>
          </button>
        ))}
      </section>

      <section className="studio-settings" aria-label="設定">
        <label>
          <input
            type="checkbox"
            checked={settings.auto}
            onChange={e => setSettings({...settings, auto: e.target.checked})}
          />
          警戒レベルで自動切換え
        </label>
        <label>
          OBS WebSocket
          <input
            value={settings.obsUrl}
            onChange={e => setSettings({...settings, obsUrl: e.target.value})}
          />
        </label>
        <label>
          OBSパスワード
          <input
            type="password"
            value={settings.obsPassword}
            onChange={e =>
              setSettings({...settings, obsPassword: e.target.value})
            }
          />
        </label>
        <button type="button" onClick={() => void connectObs()}>
          OBSへ接続
        </button>
        {obsScenes.length > 0 && <p>OBSのシーン: {obsScenes.join(' / ')}</p>}
        {(Object.keys(SCENE_LABEL) as SceneKey[]).map(key => (
          <label key={key}>
            {SCENE_LABEL[key]}のシーン名
            <input
              value={settings.scenes[key]}
              onChange={e =>
                setSettings({
                  ...settings,
                  scenes: {...settings.scenes, [key]: e.target.value},
                })
              }
            />
          </label>
        ))}
        <p className="studio-note">
          OBS側で「ツール → WebSocketサーバー設定」を有効にし、
          上のシーン名でシーンを作ってください。各シーンには
          配信画面（#/broadcast、待機は ?demo=standby 等）を
          ブラウザソースとして入れる想定です。
        </p>
      </section>

      <section className="studio-log" aria-label="ログ">
        {log.map((line, i) => (
          <div key={i}>{line}</div>
        ))}
      </section>
    </div>
  );
}
