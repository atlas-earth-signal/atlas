import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  SEVERITY_LABEL,
  itemsOf,
  labelOf,
  magnitudeText,
  type EventDto,
} from './common.tsx';
import {atlasNative} from './api-base.ts';
import {
  INTENSITY_COLORS,
  INTENSITY_LABELS,
  INTENSITY_ORDER,
  JAPAN_RANGE,
  KIND_LABEL,
  TSUNAMI_LABEL,
  alertLevel,
  alertList,
  dedupeQuakes,
  depthText,
  elapsedText,
  displayDateTime,
  fitRange,
  hourlyQuakeCounts,
  intensityKey,
  intensityPointGroups,
  intensityRank,
  isJapanEvent,
  LAYER_KINDS,
  MAP_LAYERS,
  MAP_LAYER_LABEL,
  WORLD_LAND,
  kyoshinCircles,
  outageByPref,
  outageColor,
  prefEventCounts,
  type MapLayer,
  newYearCountdown,
  otherInfoList,
  pickFocus,
  prefIntensity,
  severityRankOf,
  speechText,
  streamTitle,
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

/* ------------------
   URLパラメータ（#/broadcast?voice=0&sound=1&rotate=0&demo=eew）。
   OBSブラウザソース側で音声やローテーションを切り替えたり、
   配信前に警報表示と音をテストしたりするための入口。
   ------------------ */
function displayParams(): URLSearchParams {
  const hashQuery = window.location.hash.split('?')[1] ?? '';
  const params = new URLSearchParams(hashQuery);
  for (const [k, v] of new URLSearchParams(window.location.search)) {
    if (!params.has(k)) params.set(k, v);
  }
  return params;
}

function demoEvent(kind: string): EventDto | null {
  const nowIso = new Date().toISOString();
  if (kind === 'eew') {
    return {
      id: 'demo-eew',
      kind: 'eew',
      title: '【テスト】熊本県熊本地方で地震 緊急地震速報',
      body: '熊本県熊本地方で最大震度5強程度の揺れが予想されます。（配信テスト表示）',
      region: '熊本県熊本地方',
      severity: 'critical',
      status: 'active',
      magnitude: 6.1,
      latitude: 32.8,
      longitude: 130.7,
      occurredAt: nowIso,
      source: null,
      maxIntensity: '5強',
    };
  }
  if (kind === 'tsunami') {
    const base = demoEvent('quake');
    return base
      ? {
          ...base,
          id: 'demo-tsunami',
          title: '【テスト】地震情報 熊本県熊本地方 M6.1 津波警報',
          tsunamiStatus: 'warning',
        }
      : null;
  }
  if (kind === 'quake') {
    return {
      id: 'demo-quake',
      kind: 'quake',
      title: '【テスト】地震情報 熊本県熊本地方 M6.1',
      body: '震源地は熊本県熊本地方です。最大震度は5強です。（配信テスト表示）',
      region: '熊本県熊本地方',
      severity: 'high',
      status: 'active',
      magnitude: 6.1,
      depthKm: 10,
      latitude: 32.8,
      longitude: 130.7,
      occurredAt: nowIso,
      source: null,
      maxIntensity: '5強',
      tsunamiStatus: 'none',
      intensityPoints: [
        {pref: '熊本県', addr: '熊本市', scale: '5+', isArea: false},
        {pref: '熊本県', addr: '宇城市', scale: '5-', isArea: false},
        {pref: '福岡県', addr: '大牟田市', scale: '4', isArea: false},
        {pref: '佐賀県', addr: '佐賀市', scale: '3', isArea: false},
        {pref: '長崎県', addr: '島原市', scale: '3', isArea: false},
        {pref: '大分県', addr: '日田市', scale: '2', isArea: false},
        {pref: '宮崎県', addr: '延岡市', scale: '2', isArea: false},
        {pref: '鹿児島県', addr: '出水市', scale: '1', isArea: false},
      ],
    };
  }
  return null;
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

/* ------------------
   時報チャイム。地震ライブ配信の定番として、正時に三音鳴らす。
   ------------------ */
function playTimeSignal(): void {
  try {
    audioCtx ??= new AudioContext();
    void audioCtx.resume();
    const ctx = audioCtx;
    [660, 660, 990].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = ctx.currentTime + i * 0.45;
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.3, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.4);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.45);
    });
  } catch {
    /*
     * ------------------
     * 音が出せない環境でも表示は続ける。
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
  const [lastSuccessAt, setLastSuccessAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => new Date());
  const params = useMemo(displayParams, []);
  const demo = useMemo(() => demoEvent(params.get('demo') ?? ''), [params]);
  const rotate = params.get('rotate') !== '0';
  // ------------------
  // 配信画面の既定は地震ライブ形式（左リスト＋天気図重ね
  // 地図＋下部バナー）。従来形式は layout=standard で開く。
  // ------------------
  const layout = params.get('layout') ?? (broadcast ? 'live' : 'standard');
  const liveLayout = layout === 'live';
  const note = params.get('note') ?? '';
  const streamUrl = params.get('url') ?? '';
  const voiceRate = Number(params.get('rate') ?? '1') || 1;
  const screen = params.get('demo') ?? '';
  const [voice, setVoice] = useState(
    params.has('voice') ? params.get('voice') !== '0' : broadcast,
  );
  const [sound, setSound] = useState(
    params.has('sound') ? params.get('sound') !== '0' : broadcast,
  );
  const [panel, setPanel] = useState(0);
  const [nationwide, setNationwide] = useState(false);
  const [telop, setTelop] = useState<EventDto | null>(null);
  const [subtitle, setSubtitle] = useState('');
  const [guideIndex, setGuideIndex] = useState(0);
  const [alert, setAlert] = useState<EventDto | null>(null);
  const [cursorIdle, setCursorIdle] = useState(false);
  const [mapLayer, setMapLayer] = useState<MapLayer>(
    MAP_LAYERS.includes(params.get('layer') as MapLayer)
      ? (params.get('layer') as MapLayer)
      : 'quake',
  );
  const [rainTime, setRainTime] = useState<string | null>(null);
  const [weatherChart, setWeatherChart] = useState<string | null>(null);
  const [weatherChartTime, setWeatherChartTime] = useState<string | null>(null);
  const seenAlertIds = useRef<Set<string> | null>(null);
  const seenQuakeIds = useRef<Set<string> | null>(null);
  const lastHourRef = useRef<number | null>(null);
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  const soundRef = useRef(sound);
  soundRef.current = sound;
  const rootRef = useRef<HTMLDivElement>(null);
  const goFullscreenRef = useRef<() => Promise<void>>(async () => undefined);
  const openPipRef = useRef<() => Promise<void>>(async () => undefined);

  /* ------------------
     読み上げと字幕表示をまとめる。音声が聞き取れない視聴者にも
     内容が伝わるよう、読み上げ文を画面下部へ字幕として出す。
     ------------------ */
  const speak = useCallback(
    (text: string, priority = false) => {
      setSubtitle(text);
      if ('speechSynthesis' in window) {
        /*
         * ------------------
         * 重要な速報は前の読み上げを止めて割り込む。
         * 音声は日本語の自然な声（Nanami等）を優先する。
         * ------------------
         */
        if (priority) window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(speechText(text));
        utter.lang = 'ja-JP';
        utter.rate = voiceRate;
        utter.pitch = 1;
        const voices = window.speechSynthesis
          .getVoices()
          .filter(v => v.lang.startsWith('ja'));
        utter.voice =
          voices.find(v => /Nanami|Haruka|Ayumi/i.test(v.name)) ??
          voices.find(v => /Google/i.test(v.name)) ??
          voices[0] ??
          null;
        window.speechSynthesis.speak(utter);
      }
    },
    [voiceRate],
  );
  const speakRef = useRef(speak);
  speakRef.current = speak;
  useEffect(() => {
    if (!subtitle) return;
    const timer = setTimeout(() => setSubtitle(''), 8000);
    return () => clearTimeout(timer);
  }, [subtitle]);

  const reload = useCallback(async () => {
    try {
      const getJson = async (url: string): Promise<unknown> => {
        const r = await fetch(url);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<unknown>;
      };
      const [ev, qk, src] = await Promise.all([
        getJson('/api/v1/events?limit=200'),
        getJson('/api/v1/events?kind=quake&limit=60'),
        getJson('/api/v1/sources'),
      ]);
      setLastSuccessAt(Date.now());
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
        /* ------------------
           大バナーと警報音は国内の直近情報だけ。海外災害や
           古い情報が後から同期されても速報扱いしない。
           ------------------ */
        const fresh = nextEvents.find(
          e =>
            e.status === 'active' &&
            severityRankOf(e.severity) >= 3 &&
            isJapanEvent(e) &&
            e.occurredAt !== null &&
            Date.now() - Date.parse(e.occurredAt) < 30 * 60_000 &&
            !seenAlertIds.current!.has(e.id),
        );
        for (const id of alertIds) seenAlertIds.current.add(id);
        /* ------------------
           新着地震は下部テロップで速報する。初回分は記録のみ。
           ------------------ */
        const quakeList = itemsOf<EventDto>(qk).filter(isJapanEvent);
        if (seenQuakeIds.current === null) {
          seenQuakeIds.current = new Set(quakeList.map(e => e.id));
        } else {
          const freshQuake = quakeList.find(
            e => !seenQuakeIds.current!.has(e.id),
          );
          for (const e of quakeList) seenQuakeIds.current.add(e.id);
          if (freshQuake) {
            setTelop(freshQuake);
            /* ------------------
               震度3以上は速報モードとして、地図を焦点へ固定し
               情報パネルを観測点別震度へ寄せる。
               ------------------ */
            if (intensityRank(freshQuake.maxIntensity) >= 2) {
              setNationwide(false);
              setPanel(2);
            }
            if (soundRef.current) playAlertSound(freshQuake);
            if (voiceRef.current) {
              speakRef.current(`地震情報です。${freshQuake.title}。`, true);
            }
          }
        }
        if (fresh) {
          setAlert(fresh);
          if (soundRef.current) playAlertSound(fresh);
          if (voiceRef.current) {
            speakRef.current(
              `ATLASからお知らせです。${fresh.title}。${fresh.body ?? ''}`,
              true,
            );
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

  /* ------------------
     情報パネルと地図範囲の自動ローテーション。警報表示中は
     地図を焦点へ固定し、視聴者が状況を追えるようにする。
     ------------------ */
  useEffect(() => {
    if (!rotate) return;
    const panelTimer = setInterval(() => setPanel(v => v + 1), 18_000);
    const mapTimer = setInterval(() => setNationwide(v => !v), 30_000);
    return () => {
      clearInterval(panelTimer);
      clearInterval(mapTimer);
    };
  }, [rotate]);
  useEffect(() => {
    if (alert) setNationwide(false);
  }, [alert]);
  useEffect(() => {
    if (!telop) return;
    const timer = setTimeout(() => setTelop(null), 18_000);
    return () => clearTimeout(timer);
  }, [telop]);

  useEffect(() => {
    const timer = setInterval(() => setGuideIndex(v => v + 1), 20_000);
    return () => clearInterval(timer);
  }, []);

  /* ------------------
     時報。正時になった瞬間に一度だけ鳴らし、読み上げもする。
     ------------------ */
  useEffect(() => {
    const hour = now.getHours();
    if (lastHourRef.current === null) {
      lastHourRef.current = hour;
      return;
    }
    if (hour !== lastHourRef.current && now.getMinutes() === 0) {
      lastHourRef.current = hour;
      if (soundRef.current) playTimeSignal();
      if (voiceRef.current) {
        speakRef.current(`${hour}時をお知らせします。`);
      }
    }
  }, [now]);

  /* ------------------
     キー操作。T=音声テスト、M=全国/焦点切替、F=全画面、P=PiP、L=地図層切替。
     OBS側で画面を触らずに確認できるようにする。
     ------------------ */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 't' || e.key === 'T') {
        playTimeSignal();
        speakRef.current('ATLAS音声テストです。');
      } else if (e.key === 'm' || e.key === 'M') {
        setNationwide(v => !v);
      } else if (e.key === 'f' || e.key === 'F') {
        void goFullscreenRef.current();
      } else if (e.key === 'p' || e.key === 'P') {
        void openPipRef.current();
      } else if (e.key === 'l' || e.key === 'L') {
        setMapLayer(
          v => MAP_LAYERS[(MAP_LAYERS.indexOf(v) + 1) % MAP_LAYERS.length]!,
        );
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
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

  /* ------------------
     デモ表示（?demo=eew / ?demo=quake）は実データの先頭へ
     テストイベントを差し込み、配信前の見え方と音を確認できる。
     ------------------ */
  const allEvents = useMemo(
    () => (demo ? [demo, ...events] : events),
    [demo, events],
  );
  const quakes = useMemo(() => {
    const source =
      demo?.kind === 'quake' ? [demo, ...quakeEvents] : quakeEvents;
    const all = dedupeQuakes(source);
    const japan = all.filter(isJapanEvent);
    /* ------------------
       震源地名も最大震度も無い「震源・震度情報」だけの報は、
       最新地震カードやリストに出しても情報にならないため外す。
       ------------------ */
    const informative = japan.filter(
      q =>
        (q.region && q.region.trim() !== '震源・震度情報') ||
        (q.maxIntensity && q.maxIntensity !== '-'),
    );
    if (informative.length) return informative;
    return japan.length ? japan : all;
  }, [demo, quakeEvents]);
  const latestQuake = quakes[0] ?? null;
  const focus = useMemo(
    () => pickFocus(allEvents, quakes, now.getTime()),
    [allEvents, quakes, now],
  );
  const mapQuake = focus?.kind === 'quake' ? focus : latestQuake;
  const prefLabels = useMemo(
    () => new Map(prefectures.map(p => [p.name, p.label])),
    [prefectures],
  );
  const range = useMemo(
    () =>
      mapLayer === 'world'
        ? {minLon: -180, maxLon: 180, minLat: -60, maxLat: 75}
        : nationwide ||
            // ------------------
            // 地震ライブ形式は平常時全国表示。速報中だけ寄る。
            // ------------------
            (liveLayout && !alert && !telop)
          ? liveLayout
            ? {minLon: 128.5, maxLon: 150.5, minLat: 30.0, maxLat: 47.0}
            : JAPAN_RANGE
          : fitRange(focus, prefLabels),
    [mapLayer, nationwide, focus, prefLabels, liveLayout, alert, telop],
  );
  /*
   * ------------------
   * 雨雲レーダー層のときだけ、気象庁ナウキャストの
   * 最新時刻を取得する（5分ごとに更新）。
   * ------------------
   */
  // ------------------
  // 気象庁の実況天気図（等圧線・前線・高低気圧）を地図へ
  // 重ねる。地震ライブ形式でのみ取得し、10分ごとに更新する。
  // 取得できない場合は天気図なしで通常表示を続ける。
  // ------------------
  useEffect(() => {
    if (!liveLayout) return;
    let cancelled = false;
    const load = async () => {
      try {
        const r = await fetch(
          'https://www.jma.go.jp/bosai/weather_map/data/list.json',
        );
        if (!r.ok) return;
        const data = (await r.json()) as {
          near?: {now?: string[]};
        };
        const files = data.near?.now ?? [];
        const file = files[files.length - 1];
        if (!file || cancelled) return;
        setWeatherChart(
          `https://www.jma.go.jp/bosai/weather_map/data/png/${file}`,
        );
        const m = file.match(/_(\d{4})(\d{2})(\d{2})(\d{2})\d{4}_MET_CHT/);
        setWeatherChartTime(
          m ? `${Number(m[2])}月${Number(m[3])}日 ${Number(m[4])}時` : null,
        );
      } catch {
        // ------------------
        // 天気図は補助表示であり、失敗しても配信を止めない。
        // ------------------
      }
    };
    void load();
    const timer = setInterval(load, 10 * 60_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [liveLayout]);

  useEffect(() => {
    if (mapLayer !== 'rain') return;
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(
          'https://www.jma.go.jp/bosai/jmatile/data/nowc/targetTimes_N1.json',
        );
        const list = (await res.json()) as {basetime: string}[];
        if (!cancelled && list[0]) setRainTime(list[0].basetime);
      } catch {
        /* ------------------
           取得できなければ雨雲なしで表示を続ける。
           ------------------ */
      }
    };
    void load();
    const timer = setInterval(load, 300_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [mapLayer]);
  const intensityByPref = useMemo(() => prefIntensity(mapQuake), [mapQuake]);
  const outages = useMemo(() => outageByPref(allEvents), [allEvents]);
  const layerPrefs = useMemo(
    () =>
      mapLayer === 'evacuation' || mapLayer === 'tsunami'
        ? prefEventCounts(allEvents, LAYER_KINDS[mapLayer] ?? [])
        : new Map<string, number>(),
    [allEvents, mapLayer],
  );
  const layerEvents = useMemo(() => {
    const kinds = LAYER_KINDS[mapLayer];
    if (mapLayer === 'world') {
      return allEvents
        .filter(
          e =>
            e.status === 'active' &&
            typeof e.latitude === 'number' &&
            typeof e.longitude === 'number' &&
            e.kind === 'quake' &&
            !isJapanEvent(e) &&
            (e.magnitude ?? 0) >= 4.5,
        )
        .sort((a, b) => (b.magnitude ?? 0) - (a.magnitude ?? 0))
        .slice(0, 80);
    }
    if (!kinds) return [];
    return allEvents.filter(
      e =>
        kinds.includes(e.kind) &&
        e.status === 'active' &&
        typeof e.latitude === 'number' &&
        typeof e.longitude === 'number',
    );
  }, [allEvents, mapLayer]);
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
    () => summarize(allEvents, quakes, health, now.getTime()),
    [allEvents, quakes, health, now],
  );
  const ticker = useMemo(() => {
    const recent = allEvents.filter(
      e =>
        e.occurredAt !== null &&
        e.title.trim() !== '震源・震度情報' &&
        e.region?.trim() !== '震源・震度情報' &&
        now.getTime() - Date.parse(e.occurredAt) < 48 * 3_600_000,
    );
    return (recent.length ? recent : allEvents).slice(0, 24);
  }, [allEvents, now]);
  /* ------------------
     緊急地震速報は発生直後だけ全画面級に目立たせる。
     3分を過ぎたら通常画面へ戻す。
     ------------------ */
  const eew = useMemo(
    () =>
      allEvents.find(
        e =>
          e.kind === 'eew' &&
          e.eewState !== 'cancelled' &&
          e.status === 'active' &&
          e.occurredAt !== null &&
          now.getTime() - Date.parse(e.occurredAt) < 180_000,
      ) ?? null,
    [allEvents, now],
  );
  const markers = useMemo(
    () =>
      allEvents.filter(
        e =>
          e.status === 'active' &&
          typeof e.latitude === 'number' &&
          typeof e.longitude === 'number' &&
          e.latitude >= range.minLat &&
          e.latitude <= range.maxLat &&
          e.longitude >= range.minLon &&
          e.longitude <= range.maxLon,
      ),
    [allEvents, range],
  );

  const alerts = useMemo(
    () => alertList(allEvents, now.getTime()),
    [allEvents, now],
  );
  const pointGroups = useMemo(() => intensityPointGroups(mapQuake), [mapQuake]);
  const others = useMemo(
    () => otherInfoList(allEvents, now.getTime()),
    [allEvents, now],
  );
  const hourly = useMemo(
    () => hourlyQuakeCounts(quakes, now.getTime()),
    [quakes, now],
  );
  const level = useMemo(
    () => alertLevel(allEvents, quakes, now.getTime()),
    [allEvents, quakes, now],
  );
  const todayQuakes = useMemo(() => {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    return quakes.filter(
      q => q.occurredAt && Date.parse(q.occurredAt) >= start.getTime(),
    );
  }, [quakes, now]);
  const todayMax = todayQuakes.reduce<string | null>(
    (best, q) =>
      intensityRank(q.maxIntensity) > intensityRank(best)
        ? q.maxIntensity!
        : best,
    null,
  );
  const guides = [
    '避難判断には自治体・気象庁の公式発表を確認してください。',
    '揺れを感じたら、まず身の安全を確保してください。',
    'ATLASは全情報源を監視し、重要な情報を自動でお知らせします。',
    '配信画面の見方は概要欄をご覧ください。',
  ];
  const panelModes = [
    '状況要約',
    '警戒情報',
    '観測点別震度',
    'その他情報',
  ] as const;
  const panelMode = panelModes[panel % panelModes.length]!;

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
    const native = atlasNative();
    if (native) {
      await native.enterFullscreen().catch(() => undefined);
      return;
    }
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
  goFullscreenRef.current = goFullscreen;

  /*
   * ------------------
   * ピクチャーインピクチャー（Document PiP、Edge/Chrome）。
   * 画面全体を最前面の小窓へ移し、閉じたら元の場所へ戻す。
   * Reactの描画は同じノードへ続くため更新は止まらない。
   * ------------------
   */
  const openPip = async () => {
    const native = atlasNative();
    if (native) {
      await native.enterPip().catch(() => undefined);
      return;
    }
    const root = rootRef.current;
    const pip = (
      window as Window & {
        documentPictureInPicture?: {
          requestWindow: (opts: {
            width: number;
            height: number;
          }) => Promise<Window>;
        };
      }
    ).documentPictureInPicture;
    if (!root || !pip) return;
    try {
      const pipWindow = await pip.requestWindow({width: 960, height: 540});
      const style = pipWindow.document.createElement('style');
      let css = 'html,body{margin:0;background:#000;height:100%}';
      for (const sheet of document.styleSheets) {
        try {
          for (const rule of sheet.cssRules) css += rule.cssText;
        } catch {
          /* ------------------
             読めないスタイルシートは飛ばす。
             ------------------ */
        }
      }
      style.textContent = css;
      pipWindow.document.head.append(style);
      pipWindow.document.title = 'ATLAS 地震・災害ライブ';
      const placeholder = document.createComment('atlas-pip');
      root.parentNode?.insertBefore(placeholder, root);
      pipWindow.document.body.append(root);
      pipWindow.addEventListener('pagehide', () => {
        placeholder.parentNode?.insertBefore(root, placeholder);
        placeholder.remove();
      });
    } catch {
      /*
       * ------------------
       * PiPにできなくても表示自体は続ける。
       * ------------------
       */
    }
  };
  openPipRef.current = openPip;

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
  const weekday = '日月火水木金土'[now.getDay()];
  const clock = `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, '0')}/${String(now.getDate()).padStart(2, '0')}(${weekday}) ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;

  return (
    <div
      ref={rootRef}
      className={[
        'display-root',
        cursorIdle || broadcast ? 'idle' : '',
        broadcast ? 'broadcast' : '',
        layout === 'map' ? 'layout-map' : '',
        layout === 'info' ? 'layout-info' : '',
        layout === 'chat' ? 'layout-chat' : '',
        layout === 'vertical' ? 'layout-vertical' : '',
        liveLayout ? 'layout-live' : '',
        alert || telop || eew ? 'alerting' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {broadcast && (
        <header className={`display-broadcast-bar level-${level.level}`}>
          <span className="display-broadcast-live">
            {lastSuccessAt !== null && now.getTime() - lastSuccessAt > 90_000
              ? '● 更新停止中'
              : '● LIVE'}
          </span>
          <strong>ATLAS 地震・災害ライブ</strong>
          <span className="display-level-label">{level.label}</span>
          <span>
            全情報源 {health.ok}/{health.total} 監視中
            {health.error > 0 && (
              <span className="display-health-error">
                （異常{health.error}経路）
              </span>
            )}
          </span>
          <span>
            本日 地震{todayQuakes.length}件
            {todayMax ? `・最大震度${todayMax}` : ''}
          </span>
          <span className="display-broadcast-clock">{clock}</span>
        </header>
      )}
      <div className="display-main">
        {liveLayout && (
          <aside className="display-live-rail" aria-label="地震リスト">
            <div className="display-live-clock">
              <span>
                {now.getMonth() + 1}月{now.getDate()}日
                {['日', '月', '火', '水', '木', '金', '土'][now.getDay()]}曜日
              </span>
              <strong>
                {String(now.getHours()).padStart(2, '0')}:
                {String(now.getMinutes()).padStart(2, '0')}:
                {String(now.getSeconds()).padStart(2, '0')}
              </strong>
              <span>
                {weatherChartTime
                  ? `天気図 ${weatherChartTime}実況`
                  : '天気図 取得中'}
                {' ／ '}全情報源 {health.ok}/{health.total}
              </span>
            </div>
            <ol className="display-live-quakes">
              {quakes.slice(0, 14).map(q => (
                <li key={q.id}>
                  <span className="display-live-quake-time">
                    {displayDateTime(q.occurredAt).slice(5)}
                  </span>
                  <span className="display-live-quake-region">
                    {q.region ?? q.title}
                  </span>
                  <span
                    className="display-live-quake-scale"
                    style={{
                      background:
                        INTENSITY_COLORS[intensityKey(q.maxIntensity) ?? '1'],
                    }}
                  >
                    {q.maxIntensity ?? '-'}
                  </span>
                  <span>{(magnitudeText(q) ?? '').replace(/・.*$/, '')}</span>
                </li>
              ))}
            </ol>
            <div className="display-live-note">
              本日 地震{todayQuakes.length}件
              {todayMax ? `・最大震度${todayMax}` : ''}
              <br />
              地図: Natural Earth／天気図: 気象庁
            </div>
          </aside>
        )}
        <section className="display-map" aria-label="震度分布図">
          {liveLayout && weatherChart && (
            <img
              className="display-weather-chart"
              src={weatherChart}
              alt=""
              aria-hidden
            />
          )}
          <svg
            viewBox={`0 0 ${MAP_W} ${MAP_H}`}
            preserveAspectRatio="xMidYMid meet"
          >
            {mapLayer === 'world' &&
              WORLD_LAND.map((poly, i) => (
                <polygon
                  key={`land-${i}`}
                  points={poly
                    .map(([lon, lat]) => {
                      const pt = project(lon, lat);
                      return `${pt.x},${pt.y}`;
                    })
                    .join(' ')}
                  fill="#33413a"
                  stroke="#d7e3ee"
                  strokeWidth={1}
                />
              ))}
            {prefPaths.map(p => {
              const scale = intensityByPref.get(p.name);
              const outage = outages.get(p.name);
              const layerCount = layerPrefs.get(p.name);
              const fill =
                mapLayer === 'outage' && outage
                  ? outageColor(outage.households)
                  : layerCount
                    ? mapLayer === 'tsunami'
                      ? '#5b9bd5'
                      : '#e5484d'
                    : scale
                      ? INTENSITY_COLORS[scale]
                      : '#33413a';
              return (
                <path
                  key={p.name}
                  d={pathOf(p.rings, project)}
                  fill={fill}
                  fillOpacity={scale || outage ? 0.92 : 1}
                  stroke="#d7e3ee"
                  strokeWidth={scale || outage ? 1.6 : 1}
                >
                  <title>
                    {p.name}
                    {scale ? ` 震度${INTENSITY_LABELS[scale]}` : ''}
                    {outage
                      ? ` 停電 約${outage.households.toLocaleString()}軒`
                      : ''}
                  </title>
                </path>
              );
            })}
            {(eew ?? (mapLayer === 'alert' ? mapQuake : null)) &&
              (() => {
                const src = eew ?? mapQuake!;
                if (
                  typeof src.latitude !== 'number' ||
                  typeof src.longitude !== 'number'
                )
                  return null;
                const c = project(src.longitude, src.latitude);
                const pxPerDeg =
                  MAP_W / Math.max(1, range.maxLon - range.minLon);
                return (
                  <g aria-label="強震モニタ風 推定震度円">
                    {kyoshinCircles(src.magnitude ?? null, src.depthKm ?? null)
                      .slice()
                      .reverse()
                      .map(circle => (
                        <circle
                          key={circle.label}
                          cx={c.x}
                          cy={c.y}
                          r={circle.radiusDeg * pxPerDeg}
                          fill={circle.color}
                          fillOpacity={0.16}
                          stroke={circle.color}
                          strokeWidth={2}
                          strokeDasharray="8 5"
                        >
                          <title>{circle.label}（推定）</title>
                        </circle>
                      ))}
                  </g>
                );
              })()}
            {mapLayer === 'rain' &&
              rainTime &&
              (() => {
                /*
                 * ------------------
                 * 気象庁ナウキャスト雨雲タイル（z=6）を
                 * 現在の地図範囲へ重ねる。
                 * ------------------
                 */
                const z = 6;
                const n = 2 ** z;
                const tileX = (lon: number) =>
                  Math.floor(((lon + 180) / 360) * n);
                const tileY = (lat: number) => {
                  const rad = (lat * Math.PI) / 180;
                  return Math.floor(
                    ((1 -
                      Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) /
                      2) *
                      n,
                  );
                };
                const lonOf = (x: number) => (x / n) * 360 - 180;
                const latOf = (y: number) =>
                  (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) /
                  Math.PI;
                const tiles = [];
                for (
                  let x = tileX(range.minLon);
                  x <= tileX(range.maxLon);
                  x++
                ) {
                  for (
                    let y = tileY(range.maxLat);
                    y <= tileY(range.minLat);
                    y++
                  ) {
                    const nw = project(lonOf(x), latOf(y));
                    const se = project(lonOf(x + 1), latOf(y + 1));
                    tiles.push(
                      <image
                        key={`${x}-${y}`}
                        href={`https://www.jma.go.jp/bosai/jmatile/data/nowc/${rainTime}/none/${rainTime}/surf/hrpns/${z}/${x}/${y}.png`}
                        x={nw.x}
                        y={nw.y}
                        width={se.x - nw.x}
                        height={se.y - nw.y}
                        opacity={0.75}
                        preserveAspectRatio="none"
                      />,
                    );
                  }
                }
                return <g aria-label="雨雲レーダー">{tiles}</g>;
              })()}
            {mapLayer === 'heat' &&
              quakes
                .filter(
                  q =>
                    typeof q.latitude === 'number' &&
                    typeof q.longitude === 'number',
                )
                .map(q => {
                  const pt = project(q.longitude!, q.latitude!);
                  return (
                    <circle
                      key={`heat-${q.id}`}
                      cx={pt.x}
                      cy={pt.y}
                      r={26}
                      fill="#e5484d"
                      fillOpacity={0.14}
                    >
                      <title>{q.title}</title>
                    </circle>
                  );
                })}
            {layerEvents.map(e => {
              const pt = project(e.longitude!, e.latitude!);
              return (
                <g key={`layer-${e.id}`}>
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={
                      mapLayer === 'typhoon'
                        ? 34
                        : mapLayer === 'world'
                          ? 6
                          : 10
                    }
                    fill="none"
                    stroke="#ffd966"
                    strokeWidth={2.5}
                    strokeDasharray={mapLayer === 'typhoon' ? '7 5' : undefined}
                  />
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={mapLayer === 'world' ? 3 : 5}
                    fill="#ffd966"
                  />
                  <title>{e.title}</title>
                </g>
              );
            })}
            {mapLayer !== 'world' &&
              quakes
                .filter(
                  q =>
                    q.id !== mapQuake?.id &&
                    typeof q.latitude === 'number' &&
                    typeof q.longitude === 'number' &&
                    q.latitude >= range.minLat &&
                    q.latitude <= range.maxLat &&
                    q.longitude >= range.minLon &&
                    q.longitude <= range.maxLon,
                )
                .map(q => {
                  const p = project(q.longitude!, q.latitude!);
                  const r =
                    typeof q.magnitude === 'number'
                      ? Math.max(3, Math.min(11, q.magnitude * 1.7))
                      : 4;
                  return (
                    <circle
                      key={`past-${q.id}`}
                      cx={p.x}
                      cy={p.y}
                      r={r}
                      fill="#ffb74d"
                      fillOpacity={0.55}
                      stroke="#ffffff"
                      strokeWidth={1}
                    >
                      <title>{q.title}</title>
                    </circle>
                  );
                })}
            {mapLayer !== 'world' &&
              markers.map(e => {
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
            {mapLayer !== 'world' &&
              [...intensityByPref.entries()].map(([pref, scale]) => {
                const label = prefLabels.get(pref);
                if (!label) return null;
                const p = project(label[0], label[1]);
                return (
                  <g key={pref} className="display-shindo-badge">
                    <rect
                      x={p.x - (INTENSITY_LABELS[scale]!.length > 1 ? 26 : 17)}
                      y={p.y - 17}
                      width={INTENSITY_LABELS[scale]!.length > 1 ? 52 : 34}
                      height={34}
                      rx={5}
                    />
                    <text x={p.x} y={p.y + 8} textAnchor="middle">
                      {INTENSITY_LABELS[scale]}
                    </text>
                  </g>
                );
              })}
            {range.maxLon - range.minLon < 13 &&
              prefPaths.map(pref => {
                const pt = project(pref.label[0], pref.label[1]);
                if (pt.x < 0 || pt.x > MAP_W || pt.y < 0 || pt.y > MAP_H) {
                  return null;
                }
                return (
                  <text
                    key={`name-${pref.name}`}
                    className="display-pref-name"
                    x={pt.x}
                    y={pt.y + 30}
                    textAnchor="middle"
                  >
                    {pref.name}
                  </text>
                );
              })}
            {mapLayer !== 'world' && epicenter && (
              <g className="display-epicenter">
                <circle
                  className="display-epicenter-wave"
                  cx={epicenter.x}
                  cy={epicenter.y}
                  r={18}
                />
                <circle
                  className="display-epicenter-wave delay"
                  cx={epicenter.x}
                  cy={epicenter.y}
                  r={18}
                />
                <path
                  d={`M${epicenter.x - 16},${epicenter.y - 16} L${epicenter.x + 16},${epicenter.y + 16} M${epicenter.x + 16},${epicenter.y - 16} L${epicenter.x - 16},${epicenter.y + 16}`}
                />
              </g>
            )}
          </svg>
          <div className="display-clock">
            <div>
              {clock}
              {lastSuccessAt !== null && now.getTime() - lastSuccessAt > 90_000
                ? ' 更新停止中'
                : ''}
            </div>
            <div>{newYearCountdown(now)}</div>
          </div>
          <div className="display-legend" aria-label="地図凡例">
            {mapLayer === 'outage' ? (
              <>
                {[
                  ['#ffd966', '100軒未満'],
                  ['#ed7d31', '100軒〜'],
                  ['#e5484d', '1,000軒〜'],
                  ['#c00000', '10,000軒〜'],
                ].map(([color, label]) => (
                  <span key={label}>
                    <i style={{background: color}} />
                    {label}
                  </span>
                ))}
                <span className="display-legend-note">
                  停電戸数（{outages.size}都道府県）
                </span>
              </>
            ) : (
              <>
                {(mapLayer === 'quake' || mapLayer === 'alert') &&
                  INTENSITY_ORDER.map(scale => (
                    <span key={scale}>
                      <i style={{background: INTENSITY_COLORS[scale]}} />
                      {INTENSITY_LABELS[scale]}
                    </span>
                  ))}
                <span className="display-legend-note">
                  {mapLayer === 'quake'
                    ? '震度'
                    : `${MAP_LAYER_LABEL[mapLayer]}${
                        layerEvents.length
                          ? ` ${layerEvents.length}件`
                          : layerPrefs.size
                            ? ` ${layerPrefs.size}都道府県`
                            : ''
                      }`}
                </span>
              </>
            )}
          </div>
          <div className="display-map-note">
            地図データ: Natural Earth
            {mapLayer === 'quake' && mapQuake
              ? ` / ${mapQuake.region ?? mapQuake.title}の震度分布`
              : mapLayer !== 'quake'
                ? ` / ${MAP_LAYER_LABEL[mapLayer]}`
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
            <div className="display-panel-tabs" aria-label="情報パネル">
              {panelModes.map((mode, i) => (
                <button
                  key={mode}
                  type="button"
                  className={panelMode === mode ? 'active' : ''}
                  onClick={() => setPanel(i)}
                >
                  {mode}
                </button>
              ))}
            </div>
            {!loaded ? (
              <p>全情報源へ接続しています…</p>
            ) : panelMode === '状況要約' ? (
              <>
                {summary.map(line => (
                  <p key={line}>{line}</p>
                ))}
                <div
                  className="display-hourly"
                  aria-label="直近24時間の地震回数"
                >
                  {hourly.map((count, i) => (
                    <span
                      key={i}
                      style={{
                        height: `${Math.max(8, (count / Math.max(1, ...hourly)) * 100)}%`,
                      }}
                      title={`${23 - i}時間前: ${count}件`}
                    />
                  ))}
                </div>
                <div className="display-hourly-label">
                  地震回数（直近24時間・1時間ごと）
                </div>
                <svg
                  className="display-trend"
                  viewBox="0 0 100 28"
                  preserveAspectRatio="none"
                  aria-label="震度推移"
                >
                  <polyline
                    fill="none"
                    stroke="#ffb74d"
                    strokeWidth={1.6}
                    points={quakes
                      .slice(0, 20)
                      .reverse()
                      .map((q, i, arr) => {
                        const x =
                          arr.length > 1 ? (i / (arr.length - 1)) * 100 : 50;
                        const y =
                          26 - Math.min(24, intensityRank(q.maxIntensity) * 3);
                        return `${x},${y}`;
                      })
                      .join(' ')}
                  />
                </svg>
                <div className="display-hourly-label">震度推移（直近20件）</div>
              </>
            ) : panelMode === '警戒情報' ? (
              alerts.length ? (
                <ul className="display-alert-list">
                  {alerts.map(e => (
                    <li key={e.id}>
                      <b
                        style={{
                          color: SEVERITY_COLOR[e.severity] ?? '#fff',
                        }}
                      >
                        {KIND_LABEL[e.kind] ?? e.kind}
                      </b>{' '}
                      {e.title}
                    </li>
                  ))}
                </ul>
              ) : (
                <p>現在、警戒情報はありません。</p>
              )
            ) : panelMode === 'その他情報' ? (
              others.length ? (
                <ul className="display-alert-list">
                  {others.map(e => (
                    <li key={e.id}>
                      <b
                        style={{
                          color: SEVERITY_COLOR[e.severity] ?? '#fff',
                        }}
                      >
                        {KIND_LABEL[e.kind] ?? e.kind}
                      </b>{' '}
                      {e.title}
                    </li>
                  ))}
                </ul>
              ) : (
                <p>その他情報の動きはありません。</p>
              )
            ) : pointGroups.length ? (
              <ul className="display-point-list">
                {pointGroups.map(g => (
                  <li key={g.scale}>
                    <span
                      className="display-point-scale"
                      style={{background: INTENSITY_COLORS[g.scale]}}
                    >
                      震度{g.label}
                    </span>
                    <span>{g.places.slice(0, 8).join('、')}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p>観測点別震度の情報はありません。</p>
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
                <span>
                  {displayDateTime(latestQuake.occurredAt)}ごろ（
                  {elapsedText(latestQuake.occurredAt, now.getTime())}）
                </span>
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
            {quakes.slice(1, 5).map(q => (
              <li key={q.id}>
                <div className="display-quake-main">
                  <div className="display-quake-meta">
                    <span>{displayDateTime(q.occurredAt)}ごろ</span>
                    <strong>{magnitudeText(q) ?? ''}</strong>
                    <span>{depthText(q.depthKm)}</span>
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

      {(() => {
        const tsunamiEvent = allEvents.find(
          e =>
            e.status === 'active' &&
            e.tsunamiStatus &&
            ['watch', 'warning', 'non-effective', 'checking'].includes(
              e.tsunamiStatus,
            ),
        );
        if (!tsunamiEvent?.tsunamiStatus) return null;
        return (
          <div
            className={`display-tsunami tsunami-${tsunamiEvent.tsunamiStatus}`}
            role="alert"
          >
            <strong>
              {labelOf(TSUNAMI_LABEL, tsunamiEvent.tsunamiStatus) ?? ''}
            </strong>
            <span>
              {tsunamiEvent.region ?? tsunamiEvent.title}の地震に伴う情報です。
              海岸や川の河口付近から離れてください。
            </span>
          </div>
        );
      })()}

      {liveLayout &&
        (() => {
          // ------------------
          // 下部バナー: 後発地震注意情報・南海トラフ臨時情報・
          // 津波警報級を常時表示する（地震ライブ形式）。
          // ------------------
          const banner =
            allEvents.find(
              e =>
                e.status === 'active' &&
                e.kind === 'quake-advisory' &&
                severityRankOf(e.severity) >= 3,
            ) ??
            alerts.find(e => severityRankOf(e.severity) >= 4) ??
            null;
          if (!banner) return null;
          return (
            <div className="display-live-banner" role="alert">
              <strong>{banner.title}</strong>
              <span>
                {banner.body
                  ? banner.body.slice(0, 120)
                  : '公式発表を確認してください。'}
              </span>
            </div>
          );
        })()}

      {telop && (
        <div className="display-telop" role="status">
          <span className="display-telop-kind">地震情報</span>
          <strong>
            {telop.region ?? telop.title}
            {telop.maxIntensity ? ` 最大震度${telop.maxIntensity}` : ''}
            {magnitudeText(telop) ? ` ${magnitudeText(telop)}` : ''}
          </strong>
          <span>{displayDateTime(telop.occurredAt)}ごろ</span>
        </div>
      )}

      {subtitle && (
        <div className="display-subtitle" role="status">
          {subtitle}
        </div>
      )}
      {broadcast && params.get('guide') !== '0' && !subtitle && (
        <div className="display-guide">
          {guides[guideIndex % guides.length]}
        </div>
      )}
      {layout === 'chat' && (
        <div className="display-chat-space" aria-label="コメント欄スペース">
          コメント欄
        </div>
      )}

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

      {['standby', 'break', 'ending'].includes(screen) && (
        <div className="display-screen" role="status">
          <div className="display-screen-title">
            {screen === 'standby'
              ? 'まもなく配信開始'
              : screen === 'break'
                ? '休憩中'
                : '配信終了'}
          </div>
          <div className="display-screen-sub">
            ATLAS 地震・災害ライブは全情報源の監視を続けています。
          </div>
          <div className="display-screen-clock">{clock}</div>
        </div>
      )}
      {note && <div className="display-note">{note}</div>}
      {streamUrl && <div className="display-stream-url">{streamUrl}</div>}

      {eew && (
        <div className="display-eew" role="alert">
          <div className="display-eew-head">緊急地震速報</div>
          <div className="display-eew-title">{eew.title}</div>
          {eew.body && <div className="display-eew-body">{eew.body}</div>}
          <div className="display-eew-note">
            強い揺れに警戒してください。数値は推定値です。
            {eew.occurredAt
              ? `（${elapsedText(eew.occurredAt, now.getTime())}）`
              : ''}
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
          <button type="button" onClick={() => void openPip()}>
            PiP（小窓）
          </button>
          <button
            type="button"
            onClick={() => {
              const native = atlasNative();
              if (native) {
                void native.setLandscape().catch(() => undefined);
              } else {
                // ------------------
                // screen は demo パラメータの文字列変数。
                // ブラウザ側は window.screen を使う。
                // lock は型定義に無いため、対応ブラウザだけ
                // 任意プロパティとして読む。
                // ------------------
                const orientation = window.screen.orientation as
                  | (ScreenOrientation & {
                      lock?: (orientation: string) => Promise<void>;
                    })
                  | undefined;
                void orientation?.lock?.('landscape').catch(() => undefined);
              }
            }}
          >
            横画面
          </button>
          <button
            type="button"
            onClick={() => {
              const native = atlasNative();
              if (native) {
                void native.setOrientationAuto().catch(() => undefined);
              } else {
                window.screen.orientation?.unlock();
              }
            }}
          >
            向き自動
          </button>
          <button
            type="button"
            onClick={() =>
              setMapLayer(
                v =>
                  MAP_LAYERS[(MAP_LAYERS.indexOf(v) + 1) % MAP_LAYERS.length]!,
              )
            }
          >
            地図:{MAP_LAYER_LABEL[mapLayer]}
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
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard
                ?.writeText(streamTitle(quakes, level, new Date()))
                .catch(() => undefined);
            }}
          >
            配信タイトルをコピー
          </button>
          <button
            type="button"
            onClick={() => {
              const text = [
                'ATLAS 地震・災害ライブ',
                '',
                '全34種別の災害・インフラ情報を自動監視し、',
                '地震・津波・警報などを速報します。',
                '',
                '【画面の見方】',
                '・左: 震度分布図（最新地震へ自動ズーム）',
                '・右上: 状況要約／警戒情報／観測点別震度',
                '・右下: 最新地震と最近の地震リスト',
                '・下部: 全種別の最新情報ティッカー',
                '',
                '※ATLASは非公式の情報集約です。',
                '避難判断には自治体・気象庁の公式発表を確認してください。',
              ].join('\n');
              void navigator.clipboard?.writeText(text).catch(() => undefined);
            }}
          >
            概要欄をコピー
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
