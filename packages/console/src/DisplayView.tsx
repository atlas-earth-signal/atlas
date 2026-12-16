import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  SEVERITY_LABEL,
  itemsOf,
  labelOf,
  magnitudeText,
  type EventDto,
} from './common.tsx';
import {
  INTENSITY_COLORS,
  INTENSITY_LABELS,
  JAPAN_RANGE,
  KIND_LABEL,
  TSUNAMI_LABEL,
  dedupeQuakes,
  depthText,
  displayDateTime,
  fitRange,
  intensityKey,
  isJapanEvent,
  newYearCountdown,
  pickFocus,
  prefIntensity,
  severityRankOf,
  summarize,
  type DisplayRange,
} from './display.ts';

/**
 * ------------------
 * 都道府県形状1件分（/api/v1/console-geo の応答）。
 * ------------------
 */
interface PrefectureShape {
  name: string;
  label: [number, number];
  rings: string;
}

/**
 * ------------------
 * 情報源1件分（常時表示で使う項目だけ）。
 * ------------------
 */
interface SourceDto {
  id: string;
  displayName: string;
  health: string;
}

const MAP_W = 1000;
const MAP_H = 780;

/* ------------------
   差分符号化リングの復号（core の decodeRings と同形式）。
   コンソールはパッケージ境界の都合で core を読めないため、
   形状データは HTTP で受け取り、復号だけここに持つ。
   ------------------ */
function decodeRings(encoded: string): [number, number][][] {
  if (!encoded) return [];
  const rings: [number, number][][] = [];
  for (const ring of encoded.split(';')) {
    if (!ring) continue;
    const vals = ring.split(',').map(Number);
    if (
      vals.length < 6 ||
      vals.length % 2 !== 0 ||
      vals.some(v => !Number.isFinite(v))
    ) {
      continue;
    }
    const points: [number, number][] = [];
    let x = 0;
    let y = 0;
    for (let i = 0; i + 1 < vals.length; i += 2) {
      x += vals[i]!;
      y += vals[i + 1]!;
      points.push([x / 1000, y / 1000]);
    }
    rings.push(points);
  }
  return rings;
}

/* ------------------
   経緯度からSVG座標への投影。東西は中緯度のcosで補正し、
   範囲が画面いっぱいに収まるよう中央へ寄せる。
   ------------------ */
function projector(range: DisplayRange) {
  const cosLat = Math.cos(
    (((range.minLat + range.maxLat) / 2) * Math.PI) / 180,
  );
  const lonSpan = (range.maxLon - range.minLon) * cosLat;
  const latSpan = range.maxLat - range.minLat;
  const scale = Math.min(MAP_W / lonSpan, MAP_H / latSpan);
  const offsetX = (MAP_W - lonSpan * scale) / 2;
  const offsetY = (MAP_H - latSpan * scale) / 2;
  return (lon: number, lat: number) => ({
    x: offsetX + (lon - range.minLon) * cosLat * scale,
    y: offsetY + (range.maxLat - lat) * scale,
  });
}

const SEVERITY_COLOR: Record<string, string> = {
  info: '#4da3ff',
  low: '#3fb68b',
  medium: '#e8a13a',
  high: '#e5534b',
  critical: '#ff2d55',
};

/* ------------------
   警報音。音声ファイルを持たず WebAudio で鳴らすため、OBS の
   ブラウザソースでもそのまま配信音声に乗る。緊急地震速報は
   高い音の連打、それ以外は二音のチャイム。
   ------------------ */
let audioCtx: AudioContext | null = null;
function playAlertSound(event: EventDto): void {
  try {
    audioCtx ??= new AudioContext();
    void audioCtx.resume();
    const ctx = audioCtx;
    const tone = (freq: number, start: number, dur: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + start);
      gain.gain.exponentialRampToValueAtTime(
        0.35,
        ctx.currentTime + start + 0.02,
      );
      gain.gain.exponentialRampToValueAtTime(
        0.0001,
        ctx.currentTime + start + dur,
      );
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + start);
      osc.stop(ctx.currentTime + start + dur + 0.05);
    };
    if (event.kind === 'eew' || event.severity === 'critical') {
      for (let i = 0; i < 6; i++) tone(1568, i * 0.22, 0.18);
    } else {
      tone(880, 0, 0.35);
      tone(1175, 0.28, 0.5);
    }
  } catch {
    /*
     * ------------------
     * 音が出せない環境でも画面表示は続ける。
     * ------------------
     */
  }
}

/**
 * ------------------------------------------------------------------
 * 常時表示モード。プロジェクター等へ全画面で出し続ける想定で、
 * 全情報源・全種別を監視し、注目事象へ自動で焦点を合わせ、
 * 状況要約・最新地震・地震リスト・全種別ティッカーを並べる。
 * 新しい重要情報が入ると画面上部で知らせ、読み上げも選べる。
 * broadcast=true は地震ライブ配信向けで、16:9固定・操作UIなし・
 * 警報音ありの OBS ブラウザソース用レイアウトになる。
 * ------------------------------------------------------------------
 */
export function DisplayView({broadcast = false}: {broadcast?: boolean}) {
  const [events, setEvents] = useState<EventDto[]>([]);
  const [quakeEvents, setQuakeEvents] = useState<EventDto[]>([]);
  const [sources, setSources] = useState<SourceDto[]>([]);
  const [prefectures, setPrefectures] = useState<PrefectureShape[]>([]);
  const [live, setLive] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const [voice, setVoice] = useState(broadcast);
  const [sound, setSound] = useState(broadcast);
  const [alert, setAlert] = useState<EventDto | null>(null);
  const [cursorIdle, setCursorIdle] = useState(false);
  const seenAlertIds = useRef<Set<string> | null>(null);
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  const soundRef = useRef(sound);
  soundRef.current = sound;
  const rootRef = useRef<HTMLDivElement>(null);

  const reload = useCallback(async () => {
    try {
      const [ev, qk, src] = await Promise.all([
        fetch('/api/v1/events?limit=200').then(
          r => r.json() as Promise<unknown>,
        ),
        fetch('/api/v1/events?kind=quake&limit=60').then(
          r => r.json() as Promise<unknown>,
        ),
        fetch('/api/v1/sources').then(r => r.json() as Promise<unknown>),
      ]);
      const nextEvents = itemsOf<EventDto>(ev);
      setEvents(nextEvents);
      setQuakeEvents(itemsOf<EventDto>(qk));
      setSources(itemsOf<SourceDto>(src));
      setLoaded(true);
      /* ------------------
         新着の重要情報だけを知らせる。初回分は記録のみで、
         起動直後に過去分を読み上げたり点滅させたりしない。
         ------------------ */
      const alertIds = nextEvents
        .filter(e => e.status === 'active' && severityRankOf(e.severity) >= 3)
        .map(e => e.id);
      if (seenAlertIds.current === null) {
        seenAlertIds.current = new Set(alertIds);
      } else {
        const fresh = nextEvents.find(
          e =>
            e.status === 'active' &&
            severityRankOf(e.severity) >= 3 &&
            !seenAlertIds.current!.has(e.id),
        );
        for (const id of alertIds) seenAlertIds.current.add(id);
        if (fresh) {
          setAlert(fresh);
          if (soundRef.current) playAlertSound(fresh);
          if (voiceRef.current && 'speechSynthesis' in window) {
            const utter = new SpeechSynthesisUtterance(
              `ATLASからお知らせです。${fresh.title}。${fresh.body ?? ''}`,
            );
            utter.lang = 'ja-JP';
            window.speechSynthesis.speak(utter);
          }
        }
      }
    } catch {
      /*
       * ------------------
       * 取得失敗時は前回表示を保ち、次の周期で再取得する。
       * ------------------
       */
    }
  }, []);

  useEffect(() => {
    void reload();
    const timer = setInterval(() => void reload(), 30_000);
    const es = new EventSource('/api/v1/stream');
    let debounce: ReturnType<typeof setTimeout> | undefined;
    es.onopen = () => setLive(true);
    es.onerror = () => setLive(false);
    es.addEventListener('event', () => {
      clearTimeout(debounce);
      debounce = setTimeout(() => void reload(), 300);
    });
    return () => {
      clearInterval(timer);
      clearTimeout(debounce);
      es.close();
    };
  }, [reload]);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/v1/console-geo')
      .then(r => (r.ok ? (r.json() as Promise<unknown>) : null))
      .then(raw => {
        if (cancelled || !raw || typeof raw !== 'object') return;
        const list = (raw as {prefectures?: unknown}).prefectures;
        if (Array.isArray(list)) {
          setPrefectures(list as PrefectureShape[]);
        }
      })
      .catch(() => {
        /*
         * ------------------
         * 形状が取れなくてもリストと要約は出す。
         * ------------------
         */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!alert) return;
    const timer = setTimeout(() => setAlert(null), 20_000);
    return () => clearTimeout(timer);
  }, [alert]);

  /* ------------------
     マウスが止まったらカーソルを消す（投影時の邪魔を減らす）。
     ------------------ */
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onMove = () => {
      setCursorIdle(false);
      clearTimeout(timer);
      timer = setTimeout(() => setCursorIdle(true), 3000);
    };
    window.addEventListener('mousemove', onMove);
    onMove();
    return () => {
      window.removeEventListener('mousemove', onMove);
      clearTimeout(timer);
    };
  }, []);

  const quakes = useMemo(() => {
    const all = dedupeQuakes(quakeEvents);
    const japan = all.filter(isJapanEvent);
    return japan.length ? japan : all;
  }, [quakeEvents]);
  const latestQuake = quakes[0] ?? null;
  const focus = useMemo(
    () => pickFocus(events, quakes, now.getTime()),
    [events, quakes, now],
  );
  const mapQuake = focus?.kind === 'quake' ? focus : latestQuake;
  const prefLabels = useMemo(
    () => new Map(prefectures.map(p => [p.name, p.label])),
    [prefectures],
  );
  const range = useMemo(() => fitRange(focus, prefLabels), [focus, prefLabels]);
  const intensityByPref = useMemo(() => prefIntensity(mapQuake), [mapQuake]);
  const health = useMemo(
    () => ({
      total: sources.length,
      ok: sources.filter(s => s.health === 'ok').length,
      error: sources.filter(s => s.health === 'error').length,
      disabled: sources.filter(s => s.health === 'disabled').length,
    }),
    [sources],
  );
  const summary = useMemo(
    () => summarize(events, quakes, health, now.getTime()),
    [events, quakes, health, now],
  );
  const ticker = useMemo(() => {
    const recent = events.filter(
      e =>
        e.occurredAt !== null &&
        now.getTime() - Date.parse(e.occurredAt) < 48 * 3_600_000,
    );
    return (recent.length ? recent : events).slice(0, 24);
  }, [events, now]);
  /* ------------------
     緊急地震速報は発生直後だけ全画面級に目立たせる。
     3分を過ぎたら通常画面へ戻す。
     ------------------ */
  const eew = useMemo(
    () =>
      events.find(
        e =>
          e.kind === 'eew' &&
          e.status === 'active' &&
          e.occurredAt !== null &&
          now.getTime() - Date.parse(e.occurredAt) < 180_000,
      ) ?? null,
    [events, now],
  );
  const markers = useMemo(
    () =>
      events.filter(
        e =>
          e.status === 'active' &&
          typeof e.latitude === 'number' &&
          typeof e.longitude === 'number' &&
          e.latitude >= range.minLat &&
          e.latitude <= range.maxLat &&
          e.longitude >= range.minLon &&
          e.longitude <= range.maxLon,
      ),
    [events, range],
  );

  const project = projector(range);
  const miniProject = projector(JAPAN_RANGE);
  const prefPaths = useMemo(
    () =>
      prefectures.map(p => ({
        name: p.name,
        label: p.label,
        rings: decodeRings(p.rings),
      })),
    [prefectures],
  );
  const pathOf = (
    rings: [number, number][][],
    proj: (lon: number, lat: number) => {x: number; y: number},
  ) =>
    rings
      .map(
        ring =>
          ring
            .map(([lon, lat], i) => {
              const p = proj(lon, lat);
              return `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`;
            })
            .join(' ') + ' Z',
      )
      .join(' ');

  const goFullscreen = async () => {
    try {
      await rootRef.current?.requestFullscreen();
      /* ------------------
         画面が消えないよう、対応ブラウザではスリープを抑止する。
         ------------------ */
      const nav = navigator as Navigator & {
        wakeLock?: {request: (type: string) => Promise<unknown>};
      };
      await nav.wakeLock?.request('screen').catch(() => undefined);
    } catch {
      /*
       * ------------------
       * 全画面にできなくても表示自体は続ける。
       * ------------------
       */
    }
  };

  const epicenter =
    mapQuake &&
    typeof mapQuake.latitude === 'number' &&
    typeof mapQuake.longitude === 'number'
      ? project(mapQuake.longitude, mapQuake.latitude)
      : null;
  const miniEpicenter =
    latestQuake &&
    typeof latestQuake.latitude === 'number' &&
    typeof latestQuake.longitude === 'number'
      ? miniProject(latestQuake.longitude, latestQuake.latitude)
      : null;
  const clock = `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, '0')}/${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;

  return (
    <div
      ref={rootRef}
      className={[
        'display-root',
        cursorIdle || broadcast ? 'idle' : '',
        broadcast ? 'broadcast' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {broadcast && (
        <header className="display-broadcast-bar">
          <span className="display-broadcast-live">● LIVE</span>
          <strong>ATLAS 地震・災害ライブ</strong>
          <span>
            全情報源 {health.ok}/{health.total} 監視中
          </span>
          <span className="display-broadcast-clock">{clock}</span>
        </header>
      )}
      <div className="display-main">
        <section className="display-map" aria-label="震度分布図">
          <svg
            viewBox={`0 0 ${MAP_W} ${MAP_H}`}
            preserveAspectRatio="xMidYMid meet"
          >
            {prefPaths.map(p => {
              const scale = intensityByPref.get(p.name);
              return (
                <path
                  key={p.name}
                  d={pathOf(p.rings, project)}
                  fill={scale ? INTENSITY_COLORS[scale] : '#33413a'}
                  fillOpacity={scale ? 0.92 : 1}
                  stroke="#d7e3ee"
                  strokeWidth={scale ? 1.6 : 1}
                >
                  <title>
                    {p.name}
                    {scale ? ` 震度${INTENSITY_LABELS[scale]}` : ''}
                  </title>
                </path>
              );
            })}
            {markers.map(e => {
              const p = project(e.longitude!, e.latitude!);
              const isFocus = focus?.id === e.id;
              return (
                <circle
                  key={e.id}
                  cx={p.x}
                  cy={p.y}
                  r={isFocus ? 10 : 6}
                  fill={SEVERITY_COLOR[e.severity] ?? '#4da3ff'}
                  fillOpacity={0.85}
                  stroke="#ffffff"
                  strokeWidth={isFocus ? 3 : 1.4}
                >
                  <title>{e.title}</title>
                </circle>
              );
            })}
            {[...intensityByPref.entries()].map(([pref, scale]) => {
              const label = prefLabels.get(pref);
              if (!label) return null;
              const p = project(label[0], label[1]);
              return (
                <g key={pref} className="display-shindo-badge">
                  <rect
                    x={p.x - 17}
                    y={p.y - 17}
                    width={34}
                    height={34}
                    rx={5}
                  />
                  <text x={p.x} y={p.y + 8} textAnchor="middle">
                    {INTENSITY_LABELS[scale]}
                  </text>
                </g>
              );
            })}
            {epicenter && (
              <g className="display-epicenter">
                <path
                  d={`M${epicenter.x - 16},${epicenter.y - 16} L${epicenter.x + 16},${epicenter.y + 16} M${epicenter.x + 16},${epicenter.y - 16} L${epicenter.x - 16},${epicenter.y + 16}`}
                />
              </g>
            )}
          </svg>
          <div className="display-clock">
            <div>{clock} 更新</div>
            <div>{newYearCountdown(now)}</div>
          </div>
          <div className="display-map-note">
            地図データ: Natural Earth
            {mapQuake
              ? ` / ${mapQuake.region ?? mapQuake.title}の震度分布`
              : ''}
          </div>
          {focus && focus.kind !== 'quake' && (
            <div className="display-focus">
              <span className="display-focus-kind">
                {KIND_LABEL[focus.kind] ?? focus.kind}
              </span>
              <span>{focus.title}</span>
            </div>
          )}
        </section>

        <aside className="display-side">
          <section className="display-assistant" aria-label="状況要約">
            <div className="display-assistant-head">
              <span className={live ? 'display-live on' : 'display-live'}>
                {live ? '● 監視中' : '○ 再接続中'}
              </span>
              <span>
                全情報源 {health.ok}/{health.total} 正常
              </span>
            </div>
            {loaded ? (
              summary.map(line => <p key={line}>{line}</p>)
            ) : (
              <p>全情報源へ接続しています…</p>
            )}
            <div className="display-source-dots" aria-label="情報源の状態">
              {sources.map(s => (
                <span
                  key={s.id}
                  className={`display-dot health-${s.health}`}
                  title={`${s.displayName}: ${s.health}`}
                />
              ))}
            </div>
          </section>

          {latestQuake ? (
            <section className="display-latest" aria-label="最新の地震">
              <div className="display-latest-head">
                <span>{displayDateTime(latestQuake.occurredAt)}ごろ</span>
                <span>
                  {latestQuake.tsunamiStatus
                    ? (labelOf(TSUNAMI_LABEL, latestQuake.tsunamiStatus) ?? '')
                    : ''}
                </span>
              </div>
              <div className="display-latest-body">
                <div
                  className="display-max-shindo"
                  style={{
                    background:
                      INTENSITY_COLORS[
                        intensityKey(latestQuake.maxIntensity) ?? '1'
                      ],
                  }}
                >
                  <small>最大震度</small>
                  <strong>{latestQuake.maxIntensity ?? '-'}</strong>
                </div>
                <div className="display-latest-text">
                  <div className="display-latest-region">
                    {latestQuake.region ?? latestQuake.title}
                  </div>
                  <div>
                    {depthText(latestQuake.depthKm)}{' '}
                    <strong>{magnitudeText(latestQuake) ?? ''}</strong>
                  </div>
                </div>
                <svg
                  className="display-mini-map"
                  viewBox={`0 0 ${MAP_W} ${MAP_H}`}
                  preserveAspectRatio="xMidYMid meet"
                  aria-hidden
                >
                  {prefPaths.map(p => (
                    <path
                      key={p.name}
                      d={pathOf(p.rings, miniProject)}
                      fill={
                        intensityByPref.get(p.name)
                          ? INTENSITY_COLORS[intensityByPref.get(p.name)!]
                          : '#3a444d'
                      }
                      stroke="#8fa3b5"
                      strokeWidth={2}
                    />
                  ))}
                  {miniEpicenter && (
                    <path
                      className="display-epicenter-mini"
                      d={`M${miniEpicenter.x - 26},${miniEpicenter.y - 26} L${miniEpicenter.x + 26},${miniEpicenter.y + 26} M${miniEpicenter.x + 26},${miniEpicenter.y - 26} L${miniEpicenter.x - 26},${miniEpicenter.y + 26}`}
                    />
                  )}
                </svg>
              </div>
            </section>
          ) : (
            <section className="display-latest">
              <p>地震情報はまだありません。</p>
            </section>
          )}

          <ol className="display-quake-list" aria-label="最近の地震">
            {quakes.slice(1, 6).map(q => (
              <li key={q.id}>
                <div className="display-quake-main">
                  <div className="display-quake-meta">
                    <span>{displayDateTime(q.occurredAt)}ごろ</span>
                    <strong>{magnitudeText(q) ?? ''}</strong>
                  </div>
                  <div className="display-quake-region">
                    {q.region ?? q.title}
                  </div>
                </div>
                <div
                  className="display-quake-shindo"
                  style={{
                    background:
                      INTENSITY_COLORS[intensityKey(q.maxIntensity) ?? '1'],
                  }}
                >
                  {q.maxIntensity ?? '-'}
                </div>
              </li>
            ))}
          </ol>
        </aside>
      </div>

      <footer className="display-ticker" aria-label="全種別の最新情報">
        <div className="display-ticker-track">
          {[0, 1].map(copy => (
            <span
              key={copy}
              className="display-ticker-set"
              aria-hidden={copy === 1}
            >
              {ticker.map(e => (
                <span key={`${copy}-${e.id}`} className="display-ticker-item">
                  <b style={{color: SEVERITY_COLOR[e.severity] ?? '#fff'}}>
                    {KIND_LABEL[e.kind] ?? e.kind}
                  </b>{' '}
                  {e.title}
                  <span className="display-ticker-time">
                    {' '}
                    {displayDateTime(e.occurredAt)}
                  </span>
                </span>
              ))}
            </span>
          ))}
        </div>
      </footer>

      {eew && (
        <div className="display-eew" role="alert">
          <div className="display-eew-head">緊急地震速報</div>
          <div className="display-eew-title">{eew.title}</div>
          {eew.body && <div className="display-eew-body">{eew.body}</div>}
          <div className="display-eew-note">
            強い揺れに警戒してください。数値は推定値です。
          </div>
        </div>
      )}

      {alert && !eew && (
        <div className="display-alert" role="alert">
          <span className="display-alert-kind">
            {KIND_LABEL[alert.kind] ?? alert.kind}・
            {labelOf(SEVERITY_LABEL, alert.severity) ?? alert.severity}
          </span>
          <strong>{alert.title}</strong>
          <button type="button" onClick={() => setAlert(null)}>
            閉じる
          </button>
        </div>
      )}

      {!broadcast && (
        <nav className="display-controls" aria-label="常時表示の操作">
          <button type="button" onClick={() => void goFullscreen()}>
            全画面
          </button>
          <button
            type="button"
            aria-pressed={sound}
            onClick={() => setSound(v => !v)}
          >
            警報音{sound ? 'ON' : 'OFF'}
          </button>
          <button
            type="button"
            aria-pressed={voice}
            onClick={() => setVoice(v => !v)}
          >
            読み上げ{voice ? 'ON' : 'OFF'}
          </button>
          <a href="#/broadcast">配信画面</a>
          <a href="#/">コンソールへ戻る</a>
        </nav>
      )}
      <div className="display-disclaimer">
        ATLASは非公式の情報集約です。避難判断には公式発表を確認してください。
      </div>
    </div>
  );
}
