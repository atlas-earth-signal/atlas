/* ------------------
   地図画面の描画コンポーネント。状態と取得は MapView が持ち、
   ここは props を描くだけに徹する。
   ------------------ */
import type {RefObject} from 'react';
import {
  SEVERITY_LABEL,
  labelOf,
  magnitudeText,
  type EventDto,
} from './common.tsx';
import {formatDateTime} from './delivery.ts';
import {
  MAP_HEIGHT,
  MAP_WIDTH,
  SEVERITY_COLOR,
  hasPosition,
  type MapCluster,
} from './map.ts';
import {
  lonLatToScreen,
  tileUrl,
  type MapViewState,
  type ScreenCluster,
  type TileLayer,
  type ViewportTile,
} from './map-tiles.ts';

/**
 * ------------------
 * タイル地図部品への入力。表示イベント・ビュー・レイヤー・操作コールバック。
 * ------------------
 */
export interface TileMapProps {
  mapRef: RefObject<HTMLDivElement | null>;
  dragging: boolean;
  shownCount: number;
  layer: TileLayer;
  tiles: ViewportTile[];
  clusters: ScreenCluster[];
  clusterKey: string | null;
  selectedId: string | null;
  popup: EventDto | null;
  view: MapViewState;
  size: {width: number; height: number};
  onPointerDown: (e: React.PointerEvent) => void;
  onPointerMove: (e: React.PointerEvent) => void;
  endPointer: (e: React.PointerEvent) => void;
  onPan: (dx: number, dy: number) => void;
  zoomAt: (delta: number, px: number, py: number) => void;
  onTileLoad: () => void;
  onTileError: (e: React.SyntheticEvent<HTMLImageElement>) => void;
  onClusterClick: (
    key: string,
    lon: number,
    lat: number,
    events: EventDto[],
  ) => void;
  setPopupId: (id: string | null) => void;
  zoomBy: (delta: number) => void;
  fitAll: () => void;
}

/**
 * ------------------
 * 実タイル地図（タイル・マーカー・ポップアップ・操作系）。
 * ------------------
 */
export function TileMapView(props: TileMapProps) {
  const {
    mapRef,
    dragging,
    shownCount,
    layer,
    tiles,
    clusters: screenClusters,
    clusterKey,
    selectedId,
    popup,
    view,
    size,
    onPointerDown,
    onPointerMove,
    endPointer,
    onTileLoad,
    onTileError,
    onClusterClick,
    setPopupId,
    zoomBy,
    fitAll,
  } = props;
  return (
    <div
      ref={mapRef}
      className={`tile-map${dragging ? ' dragging' : ''}`}
      role="application"
      aria-label={`地図。表示中イベント ${shownCount}件。ドラッグで移動、ホイールまたはピンチで拡大縮小`}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endPointer}
      onPointerCancel={endPointer}
      onDoubleClick={e => {
        const rect = mapRef.current!.getBoundingClientRect();
        props.zoomAt(
          e.shiftKey ? -1 : 1,
          e.clientX - rect.left,
          e.clientY - rect.top,
        );
      }}
      onKeyDown={e => {
        const step = 80;
        if (e.key === 'ArrowLeft') props.onPan(step, 0);
        else if (e.key === 'ArrowRight') props.onPan(-step, 0);
        else if (e.key === 'ArrowUp') props.onPan(0, step);
        else if (e.key === 'ArrowDown') props.onPan(0, -step);
        else if (e.key === '+' || e.key === '=') zoomBy(1);
        else if (e.key === '-') zoomBy(-1);
        else return;
        e.preventDefault();
      }}
    >
      <div className="tile-layer" aria-hidden="true">
        {tiles.map(t => (
          <img
            key={`${layer.id}/${t.key}`}
            className="tile-img"
            src={tileUrl(layer.urlTemplate, t.z, t.x, t.y)}
            alt=""
            draggable={false}
            loading="lazy"
            referrerPolicy="strict-origin-when-cross-origin"
            style={{left: t.left, top: t.top}}
            onLoad={onTileLoad}
            onError={onTileError}
          />
        ))}
      </div>
      <div className="marker-layer">
        {screenClusters.map(c => {
          const color = SEVERITY_COLOR[c.maxSeverity] ?? SEVERITY_COLOR.info;
          const isCluster = c.events.length > 1;
          const isActive =
            c.key === clusterKey ||
            (!isCluster && c.events[0]?.id === selectedId);
          const r = isCluster ? Math.min(15 + c.events.length, 28) : 9;
          return (
            <button
              key={c.key}
              type="button"
              className={`map-marker${isActive ? ' active' : ''}`}
              style={{
                left: c.x,
                top: c.y,
                width: r * 2,
                height: r * 2,
                background: color,
                zIndex: isActive ? 4 : isCluster ? 3 : 2,
              }}
              title={
                isCluster
                  ? `${c.events.length}件（最大重要度: ${labelOf(SEVERITY_LABEL, c.maxSeverity) ?? c.maxSeverity}）。クリックで拡大`
                  : c.events[0]!.title
              }
              aria-label={
                isCluster
                  ? `${c.events.length}件のまとまり、最大重要度${labelOf(SEVERITY_LABEL, c.maxSeverity) ?? c.maxSeverity}`
                  : c.events[0]!.title
              }
              onPointerDown={e => e.stopPropagation()}
              onClick={() => onClusterClick(c.key, c.lon, c.lat, c.events)}
            >
              {isCluster && (
                <span className="marker-count">{c.events.length}</span>
              )}
            </button>
          );
        })}
      </div>
      {popup &&
        hasPosition(popup) &&
        (() => {
          const p = lonLatToScreen(
            popup.longitude!,
            popup.latitude!,
            view,
            size.width,
            size.height,
          );
          const half = Math.min(150, size.width / 2 - 6);
          const left = Math.min(
            Math.max(p.x, half + 6),
            Math.max(size.width - half - 6, half + 6),
          );
          const above = p.y > 190;
          return (
            <div
              className="map-popup"
              style={{
                left,
                top: above ? p.y - 14 : p.y + 14,
                transform: above
                  ? 'translate(-50%,-100%)'
                  : 'translate(-50%,0)',
              }}
              onPointerDown={e => e.stopPropagation()}
            >
              <button
                type="button"
                className="map-popup-close"
                aria-label="閉じる"
                onClick={() => setPopupId(null)}
              >
                ×
              </button>
              <div className="event-title">
                <span className="badge">
                  {labelOf(SEVERITY_LABEL, popup.severity) ?? popup.severity}
                </span>
                <span>{popup.title}</span>
              </div>
              <div className="event-meta">
                <span>{formatDateTime(popup.occurredAt)}</span>
                {popup.region && <span>{popup.region}</span>}
                {magnitudeText(popup) && <span>{magnitudeText(popup)}</span>}
                {popup.source?.displayName && (
                  <span>{popup.source.displayName}</span>
                )}
              </div>
              {popup.body && <p className="event-body">{popup.body}</p>}
            </div>
          );
        })()}
      <div className="map-controls" onPointerDown={e => e.stopPropagation()}>
        <button type="button" aria-label="拡大" onClick={() => zoomBy(1)}>
          ＋
        </button>
        <button type="button" aria-label="縮小" onClick={() => zoomBy(-1)}>
          −
        </button>
        <button type="button" aria-label="全体に合わせる" onClick={fitAll}>
          ⤢
        </button>
      </div>
      <div className="map-zoom-label" aria-hidden="true">
        z{view.zoom} / {view.centerLat.toFixed(2)}, {view.centerLon.toFixed(2)}
      </div>
      <div className="map-attribution">
        {layer.attributionUrl ? (
          <a href={layer.attributionUrl} target="_blank" rel="noreferrer">
            {layer.attribution}
          </a>
        ) : (
          layer.attribution
        )}
      </div>
    </div>
  );
}

/**
 * ------------------
 * 概略図部品への入力。表示イベント・表示範囲・選択状態。
 * ------------------
 */
export interface SchematicMapProps {
  mapRef: RefObject<HTMLDivElement | null>;
  shownCount: number;
  grid: ReturnType<typeof import('./map.ts').graticule>;
  coast: string[];
  clusters: MapCluster[];
  clusterKey: string | null;
  selectedId: string | null;
  setClusterKey: (key: string | null) => void;
  selectEvent: (id: string, scroll?: boolean) => void;
}

/**
 * ------------------
 * 自前描画の模式図（タイル不使用時のフォールバック）。
 * ------------------
 */
export function SchematicMapView(props: SchematicMapProps) {
  const {
    mapRef,
    shownCount,
    grid,
    coast,
    clusters: schematicClusters,
    clusterKey,
    selectedId,
    setClusterKey,
    selectEvent,
  } = props;
  return (
    <div ref={mapRef}>
      <svg
        className="map-svg"
        viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`}
        role="img"
        aria-label={`日本周辺の概略地図。表示中イベント ${shownCount}件`}
      >
        {grid.map((g, i) => (
          <g key={i} className="graticule">
            <line x1={g.x1} y1={g.y1} x2={g.x2} y2={g.y2} />
            <text x={Math.min(g.lx, MAP_WIDTH - 44)} y={g.ly}>
              {g.label}
            </text>
          </g>
        ))}
        {coast.map((d, i) => (
          <path key={i} d={d} className="coast" />
        ))}
        {schematicClusters.map(c => {
          const color = SEVERITY_COLOR[c.maxSeverity] ?? SEVERITY_COLOR.info;
          const isCluster = c.events.length > 1;
          const isActive =
            c.key === clusterKey ||
            (!isCluster && c.events[0]?.id === selectedId);
          const r = isCluster ? Math.min(13 + c.events.length, 26) : 8;
          return (
            <g
              key={c.key}
              className="marker"
              transform={`translate(${c.x},${c.y})`}
              role="button"
              tabIndex={0}
              aria-label={
                isCluster
                  ? `${c.events.length}件のまとまり`
                  : c.events[0]!.title
              }
              onClick={() => {
                if (isCluster) setClusterKey(c.key);
                else setClusterKey(null);
                selectEvent(c.events[0]!.id, true);
              }}
              onKeyDown={e => {
                if (e.key !== 'Enter' && e.key !== ' ') return;
                e.preventDefault();
                if (isCluster) setClusterKey(c.key);
                else setClusterKey(null);
                selectEvent(c.events[0]!.id, true);
              }}
            >
              <title>
                {isCluster
                  ? `${c.events.length}件（最大重要度: ${labelOf(SEVERITY_LABEL, c.maxSeverity) ?? c.maxSeverity}）`
                  : c.events[0]!.title}
              </title>
              <circle r={r + 7} className="marker-hit" />
              <circle
                r={r}
                fill={color}
                className={isActive ? 'marker-dot active' : 'marker-dot'}
              />
              {isCluster && (
                <text className="marker-count" textAnchor="middle" dy="0.35em">
                  {c.events.length}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/**
 * ------------------
 * 地図脇の一覧部品への入力。表示イベントと選択中のまとまり。
 * ------------------
 */
export interface MapSidePanelProps {
  selected: EventDto | null;
  layer: TileLayer | null;
  activeClusterCount: number | null;
  listEvents: EventDto[];
  listTotal: number;
  listLimit: number;
  selectedId: string | null;
  listRef: RefObject<HTMLUListElement | null>;
  onCenterSelected: () => void;
  onPick: (id: string) => void;
}

/**
 * ------------------
 * 地図脇の詳細とイベント一覧。
 * ------------------
 */
export function MapSidePanel(props: MapSidePanelProps) {
  const {
    selected,
    layer,
    activeClusterCount,
    listEvents,
    listTotal,
    listLimit: LIST_RENDER_LIMIT,
    selectedId,
    listRef,
  } = props;
  return (
    <div className="map-side">
      {selected && (
        <div className={`map-detail sev-${selected.severity}`}>
          <div className="event-title">
            <span className="badge">
              {labelOf(SEVERITY_LABEL, selected.severity) ?? selected.severity}
            </span>
            <span>{selected.title}</span>
          </div>
          <div className="event-meta">
            <span>{formatDateTime(selected.occurredAt)}</span>
            {selected.region && <span>{selected.region}</span>}
            {hasPosition(selected) && (
              <span className="mono">
                {selected.latitude?.toFixed(3)},{' '}
                {selected.longitude?.toFixed(3)}
              </span>
            )}
            {magnitudeText(selected) && <span>{magnitudeText(selected)}</span>}
            {selected.source?.attribution && (
              <span>{selected.source.attribution}</span>
            )}
          </div>
          {selected.body && <p className="event-body">{selected.body}</p>}
          {hasPosition(selected) && layer && (
            <button
              type="button"
              className="btn"
              style={{marginTop: 8}}
              onClick={props.onCenterSelected}
            >
              地図で中心に表示
            </button>
          )}
        </div>
      )}
      <h3 className="map-list-head">
        {activeClusterCount !== null
          ? `まとまり内 ${listTotal}件`
          : `表示中 ${listTotal}件`}
        {listTotal > LIST_RENDER_LIMIT &&
          `（先頭${LIST_RENDER_LIMIT}件を表示）`}
      </h3>
      {listEvents.length === 0 ? (
        <p className="empty">一覧に表示するイベントはありません。</p>
      ) : (
        <ul className="event-list map-list" ref={listRef}>
          {listEvents.map(e => (
            <li
              key={e.id}
              data-event-id={e.id}
              className={`event sev-${e.severity}${e.id === selectedId ? ' selected' : ''}`}
            >
              <button
                type="button"
                className="event-button"
                onClick={() => props.onPick(e.id)}
              >
                <span className="event-title">
                  <span className="badge">
                    {labelOf(SEVERITY_LABEL, e.severity) ?? e.severity}
                  </span>
                  <span>{e.title}</span>
                </span>
                <span className="event-meta">
                  <span>{formatDateTime(e.occurredAt)}</span>
                  {e.region && <span>{e.region}</span>}
                  {e.source?.displayName && <span>{e.source.displayName}</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
