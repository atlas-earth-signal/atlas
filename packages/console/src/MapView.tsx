import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  SEVERITIES,
  SEVERITY_LABEL,
  isRecord,
  itemsOf,
  useLatestRequest,
  type EventDto,
} from './common.tsx';
import {formatDateTime} from './delivery.ts';
import {
  MapSidePanel,
  SchematicMapView,
  TileMapView,
} from './map-components.tsx';
import {
  MAP_RANGES,
  SEVERITY_COLOR,
  clusterEvents,
  compareEvents,
  coastlinePath,
  filterMapEvents,
  graticule,
  hasPosition,
  mapCounts,
  mapFilterOptions,
} from './map.ts';
import {
  TILE_LAYERS,
  clampZoom,
  clusterEventsScreen,
  lonLatToScreen,
  panView,
  tileLayerById,
  tilesForViewport,
  viewForEvents,
  viewForRange,
  zoomViewAt,
  type MapViewState,
  type TileLayer,
  type TileLayerId,
} from './map-tiles.ts';

const EVENT_LIMIT = 500;
const LIST_RENDER_LIMIT = 200;

type LoadState =
  | {status: 'loading'}
  | {status: 'error'; message: string}
  | {status: 'ok'; events: EventDto[]};

interface ConsoleMapConfig {
  tilesEnabled: boolean;
  defaultLayer: string;
  customTileUrl: string | null;
  customAttribution: string | null;
  selfHosted: {
    attribution: string | null;
    minZoom: number;
    maxZoom: number;
    format: string;
  } | null;
}

/* ------------------
   地図レイヤーの選択値。タイルレイヤーIDか、タイルを使わない
   模式図（schematic）のいずれか。設定ファイル由来の文字列は
   layerChoiceOfで検証してから使う。
   ------------------ */
type LayerChoice = TileLayerId | 'schematic';

function layerChoiceOf(value: string | null | undefined): LayerChoice {
  return value === 'gsi-pale' ||
    value === 'gsi-std' ||
    value === 'osm' ||
    value === 'custom' ||
    value === 'self-hosted' ||
    value === 'schematic'
    ? value
    : 'gsi-pale';
}

/* ------------------
   console-config 応答の検証。形が壊れた設定で地図全体を落とさず、
   既定値（GSI淡色）へ倒す。カスタムタイルURLは http(s) の
   テンプレートだけ受け付ける。
   ------------------ */
function parseMapConfig(raw: unknown): ConsoleMapConfig | null {
  if (!isRecord(raw) || !isRecord(raw.map)) return null;
  const map = raw.map;
  const strOrNull = (v: unknown) => (typeof v === 'string' && v ? v : null);
  let customTileUrl = strOrNull(map.customTileUrl);
  if (customTileUrl) {
    const ok =
      ['{z}', '{x}', '{y}'].every(t => customTileUrl!.includes(t)) &&
      /^https?:\/\//.test(customTileUrl);
    if (!ok) customTileUrl = null;
  }
  const selfHosted = isRecord(map.selfHosted)
    ? {
        attribution: strOrNull(map.selfHosted.attribution),
        minZoom:
          typeof map.selfHosted.minZoom === 'number' &&
          Number.isFinite(map.selfHosted.minZoom)
            ? map.selfHosted.minZoom
            : 0,
        maxZoom:
          typeof map.selfHosted.maxZoom === 'number' &&
          Number.isFinite(map.selfHosted.maxZoom)
            ? map.selfHosted.maxZoom
            : 18,
        format:
          typeof map.selfHosted.format === 'string'
            ? map.selfHosted.format
            : 'png',
      }
    : null;
  return {
    tilesEnabled: map.tilesEnabled !== false,
    defaultLayer:
      typeof map.defaultLayer === 'string' ? map.defaultLayer : 'gsi-pale',
    customTileUrl,
    customAttribution: strOrNull(map.customAttribution),
    selfHosted,
  };
}

/**
 * ------------------
 * 地図画面。タイル地図と概略図を切り替え、重要度・種別・情報源で絞り込む。
 * ------------------
 */
export function MapView() {
  const [state, setState] = useState<LoadState>({status: 'loading'});
  const [mapConfig, setMapConfig] = useState<ConsoleMapConfig | null>(null);
  const [layerChoice, setLayerChoice] = useState<LayerChoice>('gsi-pale');
  const [tileFailed, setTileFailed] = useState(false);
  const [rangeId, setRangeId] = useState('japan');
  const [minSeverity, setMinSeverity] = useState('');
  const [kindFilter, setKindFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [clusterKey, setClusterKey] = useState<string | null>(null);
  const [popupId, setPopupId] = useState<string | null>(null);
  const [view, setView] = useState<MapViewState>({
    centerLon: 137.5,
    centerLat: 37.8,
    zoom: 5,
  });
  const [size, setSize] = useState({width: 0, height: 0});
  const [dragging, setDragging] = useState(false);
  const mapRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const pointers = useRef(new Map<number, {x: number; y: number}>());
  const dragStart = useRef<{x: number; y: number} | null>(null);
  const pinchDist = useRef<number | null>(null);
  const moved = useRef(false);
  const tileStats = useRef({loaded: 0, errors: 0});
  const initialised = useRef(false);

  const range = MAP_RANGES.find(r => r.id === rangeId) ?? MAP_RANGES[0]!;

  const layers = useMemo<TileLayer[]>(() => {
    const list = [...TILE_LAYERS];
    if (mapConfig?.selfHosted) {
      // ------------------
      // ATLASサーバー自身が配信（/tiles/）: オフラインでも動作する。
      // ------------------
      list.unshift({
        id: 'self-hosted',
        label: '自前ホスト（オフライン）',
        urlTemplate: '/tiles/{z}/{x}/{y}.png',
        attribution: mapConfig.selfHosted.attribution ?? '自前ホストタイル',
        attributionUrl: null,
        minZoom: mapConfig.selfHosted.minZoom,
        maxZoom: mapConfig.selfHosted.maxZoom,
      });
    }
    if (mapConfig?.customTileUrl) {
      list.push({
        id: 'custom',
        label: 'カスタムタイル',
        urlTemplate: mapConfig.customTileUrl,
        attribution: mapConfig.customAttribution ?? 'カスタムタイル提供元',
        attributionUrl: null,
        minZoom: 0,
        maxZoom: 19,
      });
    }
    return list;
  }, [mapConfig]);

  const tilesEnabled = mapConfig?.tilesEnabled ?? true;
  const layer =
    !tilesEnabled || layerChoice === 'schematic' || tileFailed
      ? null
      : (layers.find(l => l.id === layerChoice) ?? tileLayerById('gsi-pale'));

  const latest = useLatestRequest();
  const reload = useCallback(async () => {
    const signal = latest.begin();
    try {
      const res = await fetch(`/api/v1/events?limit=${EVENT_LIMIT}`, {signal});
      if (!latest.isCurrent(signal)) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw: unknown = await res.json();
      if (!latest.isCurrent(signal)) return;
      setState({status: 'ok', events: itemsOf<EventDto>(raw)});
    } catch (err) {
      if (!latest.isCurrent(signal)) return;
      setState({
        status: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }, [latest]);

  useEffect(() => {
    void reload();
    const timer = setInterval(() => {
      if (!document.hidden) void reload();
    }, 30_000);
    const es = new EventSource('/api/v1/stream');
    let debounce: ReturnType<typeof setTimeout> | undefined;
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
    fetch('/api/v1/console-config')
      .then(r => (r.ok ? (r.json() as Promise<unknown>) : null))
      .then(raw => {
        const config = parseMapConfig(raw);
        if (cancelled || !config) return;
        setMapConfig(config);
        if (!config.tilesEnabled) setLayerChoice('schematic');
        else if (config.defaultLayer)
          setLayerChoice(layerChoiceOf(config.defaultLayer));
      })
      .catch(() => {
        /*
         * ------------------
         * 既定値: GSI淡色タイル
         * ------------------
         */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // ------------------
  // タイル/マーカー配置のため地図要素のサイズを追跡する。
  // ------------------
  useEffect(() => {
    const el = mapRef.current;
    if (!el) return;
    const update = () =>
      setSize({width: el.clientWidth, height: el.clientHeight});
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [state.status, layer?.id]);

  /* ------------------
     初期表示: 要素サイズ判明後に全国へフィットさせる。
     一度だけ実行し、その時点のレイヤー制約でズームを決める。
     ------------------ */
  useEffect(() => {
    if (initialised.current || size.width === 0 || size.height === 0) return;
    initialised.current = true;
    setView(viewForRange(MAP_RANGES[0]!, size.width, size.height, layer));
  }, [size.width, size.height, layer]);

  const events = state.status === 'ok' ? state.events : [];
  const options = useMemo(() => mapFilterOptions(events), [events]);
  const filtered = useMemo(
    () =>
      filterMapEvents(events, {
        minSeverity,
        kind: kindFilter,
        sourceName: sourceFilter,
      }),
    [events, minSeverity, kindFilter, sourceFilter],
  );
  const located = useMemo(() => filtered.filter(hasPosition), [filtered]);

  const inViewport = useMemo(() => {
    if (!layer || size.width === 0) return located;
    return located.filter(e => {
      const p = lonLatToScreen(
        e.longitude!,
        e.latitude!,
        view,
        size.width,
        size.height,
      );
      return (
        p.x >= -20 &&
        p.y >= -20 &&
        p.x <= size.width + 20 &&
        p.y <= size.height + 20
      );
    });
  }, [located, layer, size, view]);

  const screenClusters = useMemo(
    () =>
      layer && size.width > 0
        ? clusterEventsScreen(located, view, size.width, size.height)
        : [],
    [located, layer, size, view],
  );
  const tiles = useMemo(
    () =>
      layer && size.width > 0
        ? tilesForViewport(view, size.width, size.height)
        : [],
    [layer, size, view],
  );

  // ------------------
  // 模式図フォールバック用データ（従来どおりプリセット範囲基準）。
  // ------------------
  const schematic = useMemo(
    () => mapCounts(filtered, range, ''),
    [filtered, range],
  );
  const schematicClusters = useMemo(
    () => clusterEvents(schematic.visible, range),
    [schematic.visible, range],
  );
  const coast = useMemo(() => coastlinePath(range), [range]);
  const grid = useMemo(() => graticule(range), [range]);

  const shownCount = layer ? inViewport.length : schematic.counts.shown;
  const outOfRange = located.length - shownCount;
  const activeCluster =
    screenClusters.find(c => c.key === clusterKey) ??
    schematicClusters.find(c => c.key === clusterKey) ??
    null;
  const listEventsAll = activeCluster
    ? activeCluster.events
    : layer
      ? [...inViewport].sort(compareEvents)
      : schematic.visible;
  const listEvents = listEventsAll.slice(0, LIST_RENDER_LIMIT);
  const selected = filtered.find(e => e.id === selectedId) ?? null;
  const popup = filtered.find(e => e.id === popupId) ?? null;
  const latestAt = filtered.reduce<string | null>((best, e) => {
    if (!e.occurredAt) return best;
    const t = Date.parse(e.occurredAt);
    if (!Number.isFinite(t)) return best;
    return !best || t > Date.parse(best) ? e.occurredAt : best;
  }, null);

  const selectEvent = useCallback((id: string, scroll = false) => {
    setSelectedId(id);
    if (scroll) {
      requestAnimationFrame(() => {
        listRef.current
          ?.querySelector(`[data-event-id="${CSS.escape(id)}"]`)
          ?.scrollIntoView({block: 'nearest'});
      });
    }
  }, []);

  const applyPreset = (id: string) => {
    setRangeId(id);
    setClusterKey(null);
    setPopupId(null);
    const preset = MAP_RANGES.find(r => r.id === id) ?? MAP_RANGES[0]!;
    if (size.width > 0)
      setView(viewForRange(preset, size.width, size.height, layer));
  };

  const fitAll = () => {
    if (size.width === 0) return;
    const fitted = viewForEvents(located, size.width, size.height, layer);
    if (fitted) {
      setView(fitted);
      setClusterKey(null);
    }
  };

  const zoomBy = useCallback(
    (delta: number, px?: number, py?: number) => {
      setView(v =>
        zoomViewAt(
          v,
          v.zoom + delta,
          px ?? size.width / 2,
          py ?? size.height / 2,
          size.width,
          size.height,
          layer,
        ),
      );
    },
    [size, layer],
  );

  // ------------------
  // ホイールズームはページスクロール防止のため非passiveリスナーが必要。
  // ------------------
  useEffect(() => {
    const el = mapRef.current;
    if (!el || !layer) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      zoomBy(
        e.deltaY < 0 ? 1 : -1,
        e.clientX - rect.left,
        e.clientY - rect.top,
      );
    };
    el.addEventListener('wheel', onWheel, {passive: false});
    return () => el.removeEventListener('wheel', onWheel);
  }, [layer, zoomBy, state.status, size.width]);

  const onPointerDown = (e: React.PointerEvent) => {
    if (!layer) return;
    (e.target as Element).setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, {x: e.clientX, y: e.clientY});
    if (pointers.current.size === 1) {
      dragStart.current = {x: e.clientX, y: e.clientY};
      moved.current = false;
    }
    setDragging(true);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!layer || !pointers.current.has(e.pointerId)) return;
    const prev = pointers.current.get(e.pointerId)!;
    pointers.current.set(e.pointerId, {x: e.clientX, y: e.clientY});
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()] as [
        {x: number; y: number},
        {x: number; y: number},
      ];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (
        pinchDist.current !== null &&
        Math.abs(dist - pinchDist.current) > 24
      ) {
        const rect = mapRef.current!.getBoundingClientRect();
        zoomBy(
          dist > pinchDist.current ? 1 : -1,
          (a.x + b.x) / 2 - rect.left,
          (a.y + b.y) / 2 - rect.top,
        );
        pinchDist.current = dist;
        moved.current = true;
      } else if (pinchDist.current === null) {
        pinchDist.current = dist;
      }
      return;
    }
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    if (dx !== 0 || dy !== 0) {
      /*
       * ------------------
       * 小刻みな移動の累積でもクリックと誤判定しない。
       * ------------------
       */
      if (
        dragStart.current &&
        Math.hypot(
          e.clientX - dragStart.current.x,
          e.clientY - dragStart.current.y,
        ) > 4
      ) {
        moved.current = true;
      }
      setView(v => panView(v, dx, dy));
    }
  };
  const endPointer = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinchDist.current = null;
    if (pointers.current.size === 0) {
      setDragging(false);
      dragStart.current = null;
    }
  };

  const onTileLoad = () => {
    tileStats.current.loaded += 1;
  };
  const onTileError = (e: React.SyntheticEvent<HTMLImageElement>) => {
    // -------------------------------------------------------------
    // 欠けた端タイル（自己ホストの部分カバー）では、壊れた画像アイコン
    // ではなく地図の背景を表示する。
    // -------------------------------------------------------------
    e.currentTarget.style.visibility = 'hidden';
    tileStats.current.errors += 1;
    // --------------------------------------------------------------
    // このレイヤーでタイルが一度も読めていない: 提供元到達不可/
    // オフライン。空白地図ではなく模式図へフォールバックする。
    // --------------------------------------------------------------
    if (tileStats.current.loaded === 0 && tileStats.current.errors >= 4) {
      setTileFailed(true);
    }
  };
  const retryTiles = () => {
    tileStats.current = {loaded: 0, errors: 0};
    setTileFailed(false);
    if (layerChoice === 'schematic') {
      setLayerChoice(layerChoiceOf(mapConfig?.defaultLayer));
    }
  };

  /* ------------------
     レイヤー切替時はタイル成否の集計をリセットする。前レイヤーの
     成功数が残ると、新レイヤーが全滅しても模式図へ倒れない。
     選択値そのものはここで上書きしない。
     ------------------ */
  const chooseLayer = (choice: string) => {
    setLayerChoice(layerChoiceOf(choice));
    tileStats.current = {loaded: 0, errors: 0};
    if (choice !== 'schematic') setTileFailed(false);
  };

  const onClusterClick = (
    key: string,
    lon: number,
    lat: number,
    clusterEventsList: EventDto[],
  ) => {
    if (moved.current) return;
    if (
      clusterEventsList.length > 1 &&
      layer &&
      view.zoom < clampZoom(99, layer)
    ) {
      setView(v => ({
        centerLon: lon,
        centerLat: lat,
        zoom: clampZoom(v.zoom + 2, layer),
      }));
      setClusterKey(null);
      selectEvent(clusterEventsList[0]!.id, true);
    } else if (clusterEventsList.length > 1) {
      setClusterKey(key);
      selectEvent(clusterEventsList[0]!.id, true);
    } else {
      setClusterKey(null);
      setPopupId(clusterEventsList[0]!.id);
      selectEvent(clusterEventsList[0]!.id, true);
    }
  };

  return (
    <div className="view">
      <section className="panel">
        <div className="panel-head">
          <h2>地図</h2>
          <span className="counts">
            表示中 {shownCount}件 / 位置あり {located.length}件
            {outOfRange > 0 && <>（範囲外 {outOfRange}件）</>}/ 位置なし{' '}
            {filtered.length - located.length}件
            {events.length >= EVENT_LIMIT && <>（取得上限 {EVENT_LIMIT}件）</>}
            {latestAt && <> / 最新 {formatDateTime(latestAt)}</>}
          </span>
        </div>
        <div className="filters map-filters">
          <label>
            範囲
            <select value={rangeId} onChange={e => applyPreset(e.target.value)}>
              {MAP_RANGES.map(r => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            地図
            <select
              value={tileFailed ? 'schematic' : layerChoice}
              onChange={e => chooseLayer(e.target.value)}
            >
              {tilesEnabled &&
                layers.map(l => (
                  <option key={l.id} value={l.id}>
                    {l.label}
                  </option>
                ))}
              <option value="schematic">概略図（オフライン）</option>
            </select>
          </label>
          <label>
            重要度
            <select
              value={minSeverity}
              onChange={e => {
                setMinSeverity(e.target.value);
                setClusterKey(null);
              }}
            >
              <option value="">すべて</option>
              {SEVERITIES.map(s => (
                <option key={s} value={s}>
                  {s === 'critical' ? '重大のみ' : `${SEVERITY_LABEL[s]}以上`}
                </option>
              ))}
            </select>
          </label>
          <label>
            種別
            <select
              value={kindFilter}
              onChange={e => {
                setKindFilter(e.target.value);
                setClusterKey(null);
              }}
            >
              <option value="">すべて</option>
              {kindFilter && !options.kinds.includes(kindFilter) && (
                <option value={kindFilter}>{kindFilter}</option>
              )}
              {options.kinds.map(k => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
          </label>
          <label>
            情報源
            <select
              value={sourceFilter}
              onChange={e => {
                setSourceFilter(e.target.value);
                setClusterKey(null);
              }}
            >
              <option value="">すべて</option>
              {sourceFilter && !options.sources.includes(sourceFilter) && (
                <option value={sourceFilter}>{sourceFilter}</option>
              )}
              {options.sources.map(s => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="btn"
            onClick={fitAll}
            disabled={!located.length}
          >
            全体に合わせる
          </button>
          <button type="button" className="btn" onClick={() => void reload()}>
            再読み込み
          </button>
          {activeCluster && (
            <button
              type="button"
              className="btn"
              onClick={() => setClusterKey(null)}
            >
              まとまりの選択を解除（{activeCluster.events.length}件）
            </button>
          )}
        </div>

        {state.status === 'loading' && (
          <p className="empty">地図のイベントを読み込んでいます…</p>
        )}
        {state.status === 'error' && (
          <div className="banner" role="alert">
            地図のイベント取得に失敗しました（{state.message}
            ）。接続を確認し、「再読み込み」を押してください。
          </div>
        )}
        {tileFailed && tilesEnabled && (
          <div className="banner" role="alert">
            地図タイルを取得できないため概略図を表示しています（オフラインまたは提供元に到達不可）。
            <button
              type="button"
              className="btn"
              onClick={retryTiles}
              style={{marginLeft: 8}}
            >
              タイルを再試行
            </button>
          </div>
        )}

        {state.status === 'ok' && (
          <div className="map-layout">
            <div className="map-wrap">
              {layer ? (
                <TileMapView
                  mapRef={mapRef}
                  dragging={dragging}
                  shownCount={shownCount}
                  layer={layer}
                  tiles={tiles}
                  clusters={screenClusters}
                  clusterKey={clusterKey}
                  selectedId={selectedId}
                  popup={popup}
                  view={view}
                  size={size}
                  onPointerDown={onPointerDown}
                  onPointerMove={onPointerMove}
                  endPointer={endPointer}
                  onPan={(dx, dy) => setView(v => panView(v, dx, dy))}
                  zoomAt={(delta, px, py) => zoomBy(delta, px, py)}
                  onTileLoad={onTileLoad}
                  onTileError={onTileError}
                  onClusterClick={onClusterClick}
                  setPopupId={setPopupId}
                  zoomBy={zoomBy}
                  fitAll={fitAll}
                />
              ) : (
                <SchematicMapView
                  mapRef={mapRef}
                  shownCount={shownCount}
                  grid={grid}
                  coast={coast}
                  clusters={schematicClusters}
                  clusterKey={clusterKey}
                  selectedId={selectedId}
                  setClusterKey={setClusterKey}
                  selectEvent={selectEvent}
                />
              )}
              <ul className="legend" aria-label="重要度の凡例">
                {SEVERITIES.map(s => (
                  <li key={s}>
                    <span
                      className="legend-dot"
                      style={{background: SEVERITY_COLOR[s]}}
                    />
                    {SEVERITY_LABEL[s]}
                  </li>
                ))}
              </ul>
              <p className="hint">
                {layer ? (
                  <>
                    地図タイル: {layer.label}（出典:{' '}
                    {layer.attributionUrl ? (
                      <a
                        href={layer.attributionUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {layer.attribution}
                      </a>
                    ) : (
                      layer.attribution
                    )}
                    ）。タイルはブラウザから提供元へ直接取得します。
                  </>
                ) : (
                  '自前描画の概略図です（外部地図タイル不使用）。海岸線は目安です。'
                )}{' '}
                イベント位置・時刻は各情報源の発表に基づきます。
                測量・航行・避難判断には使わないでください。
                近接するイベントはまとめて表示し、クリックすると拡大します。
              </p>
              {shownCount === 0 && (
                <p className="empty">
                  この範囲・条件で位置のあるイベントはありません
                  {filtered.length - located.length > 0 &&
                    `（位置なし ${filtered.length - located.length}件は地図に表示されません）`}
                  。
                </p>
              )}
            </div>
            <MapSidePanel
              selected={selected}
              layer={layer}
              activeClusterCount={activeCluster?.events.length ?? null}
              listEvents={listEvents}
              listTotal={listEventsAll.length}
              listLimit={LIST_RENDER_LIMIT}
              selectedId={selectedId}
              listRef={listRef}
              onCenterSelected={() => {
                if (!selected || !hasPosition(selected)) return;
                setView(v => ({
                  centerLon: selected.longitude!,
                  centerLat: selected.latitude!,
                  zoom: Math.max(v.zoom, 10),
                }));
              }}
              onPick={id => {
                selectEvent(id);
                setPopupId(id);
              }}
            />
          </div>
        )}
      </section>
    </div>
  );
}
