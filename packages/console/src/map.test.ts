import {describe, test} from 'node:test';
import {expect} from 'expect';
import type {EventDto} from './common.ts';
import {
  MAP_HEIGHT,
  MAP_RANGES,
  MAP_WIDTH,
  clusterEvents,
  coastlinePath,
  filterMapEvents,
  graticule,
  hasPosition,
  inRange,
  mapCounts,
  mapFilterOptions,
  project,
} from './map.ts';
import {
  TILE_LAYERS,
  clampZoom,
  clusterEventsScreen,
  lonLatToScreen,
  lonLatToWorldPx,
  panView,
  tileCoordFor,
  tileUrl,
  tilesForViewport,
  viewForEvents,
  viewForRange,
  worldPxToLonLat,
  zoomViewAt,
} from './map-tiles.ts';

function ev(partial: Partial<EventDto>): EventDto {
  return {
    id: 'e',
    kind: 'quake',
    title: 't',
    body: null,
    region: null,
    severity: 'info',
    status: 'active',
    magnitude: null,
    latitude: null,
    longitude: null,
    occurredAt: null,
    source: null,
    ...partial,
  };
}

const japan = MAP_RANGES[0]!;

describe('map helpers', () => {
  test('project keeps the range centred inside the viewBox', () => {
    const nw = project(japan.minLon, japan.maxLat, japan);
    const se = project(japan.maxLon, japan.minLat, japan);
    expect(nw.x).toBeGreaterThanOrEqual(0);
    expect(nw.y).toBeGreaterThanOrEqual(0);
    expect(se.x).toBeLessThanOrEqual(MAP_WIDTH);
    expect(se.y).toBeLessThanOrEqual(MAP_HEIGHT);
    // ------------------
    // 中央寄せ: 対向する辺の余白が一致する。
    // ------------------
    expect(Math.abs(nw.x - (MAP_WIDTH - se.x))).toBeLessThan(0.001);
    expect(Math.abs(nw.y - (MAP_HEIGHT - se.y))).toBeLessThan(0.001);
    const tokyo = project(139.7, 35.7, japan);
    expect(tokyo.x).toBeGreaterThan(MAP_WIDTH / 2);
    // ------------------
    // 画面上で東京は九州の北、北海道の南にある。
    // ------------------
    expect(tokyo.y).toBeLessThan(project(130.4, 33.6, japan).y);
    expect(tokyo.y).toBeGreaterThan(project(141.35, 43.06, japan).y);
  });

  test('presets cover Sakishima and trench-side epicentres', () => {
    const range = (id: string) => MAP_RANGES.find(r => r.id === id)!;
    // ------------------
    // 与那国島は全国・九州沖縄、北海道東方沖は全国・北海道、
    // 三陸沖は東北、千葉県東方沖は関東の範囲内。
    // ------------------
    expect(inRange(122.9, 24.5, range('japan'))).toBe(true);
    expect(inRange(122.9, 24.5, range('kyushu-okinawa'))).toBe(true);
    expect(inRange(147.0, 43.7, range('japan'))).toBe(true);
    expect(inRange(147.0, 43.7, range('hokkaido'))).toBe(true);
    expect(inRange(143.5, 39.0, range('tohoku'))).toBe(true);
    expect(inRange(141.8, 35.5, range('kanto'))).toBe(true);
  });

  test('hasPosition rejects null / out-of-earth coordinates', () => {
    expect(hasPosition(ev({latitude: 35, longitude: 139}))).toBe(true);
    expect(hasPosition(ev({latitude: null, longitude: 139}))).toBe(false);
    expect(hasPosition(ev({latitude: 91, longitude: 139}))).toBe(false);
    expect(hasPosition(ev({latitude: Number.NaN, longitude: 139}))).toBe(false);
  });

  test('clusterEvents grid-aggregates near events and keeps max severity', () => {
    const events = [
      ev({id: 'a', latitude: 35.68, longitude: 139.69, severity: 'low'}),
      ev({id: 'b', latitude: 35.69, longitude: 139.7, severity: 'critical'}),
      ev({id: 'c', latitude: 43.06, longitude: 141.35, severity: 'medium'}),
      ev({id: 'd', latitude: null, longitude: null}),
      // ------------------
      // 範囲外
      // ------------------
      ev({id: 'e', latitude: 10, longitude: 100}),
    ];
    const clusters = clusterEvents(events, japan);
    expect(clusters).toHaveLength(2);
    const tokyo = clusters.find(c => c.events.length === 2)!;
    expect(tokyo.maxSeverity).toBe('critical');
    // ------------------
    // クラスタ内は深刻度優先
    // ------------------
    expect(tokyo.events[0]?.id).toBe('b');
    // ------------------
    // クラスタ自体もソート済み
    // ------------------
    expect(clusters[0]?.maxSeverity).toBe('critical');
  });

  test('mapCounts separates no-position / out-of-range and filters severity', () => {
    const events = [
      ev({id: 'a', latitude: 35.7, longitude: 139.7, severity: 'high'}),
      ev({id: 'b', latitude: null, longitude: null, severity: 'high'}),
      // ------------------
      // グアム、全国の範囲外
      // ------------------
      ev({id: 'c', latitude: 13.4, longitude: 144.7, severity: 'high'}),
      ev({id: 'd', latitude: 34.7, longitude: 135.5, severity: 'info'}),
    ];
    const all = mapCounts(events, japan, '');
    expect(all.counts).toEqual({
      total: 4,
      located: 3,
      noPosition: 1,
      outOfRange: 1,
      shown: 2,
    });
    const highOnly = mapCounts(events, japan, 'high');
    expect(highOnly.counts.total).toBe(3);
    expect(highOnly.visible.map(e => e.id)).toEqual(['a']);
    const south = MAP_RANGES.find(r => r.id === 'kyushu-okinawa')!;
    expect(mapCounts(events, south, '').visible.map(e => e.id)).not.toContain(
      'c',
    );
  });

  test('coastline and graticule produce drawable paths for every range', () => {
    for (const range of MAP_RANGES) {
      const paths = coastlinePath(range);
      expect(paths.length).toBeGreaterThanOrEqual(5);
      for (const d of paths) {
        expect(d.startsWith('M')).toBe(true);
        expect(d.endsWith('Z')).toBe(true);
        expect(d).not.toContain('NaN');
      }
      expect(graticule(range).length).toBeGreaterThanOrEqual(4);
    }
  });
});

describe('web mercator tile map', () => {
  test('lonLat <-> world px round-trips and matches known tile coords', () => {
    // ------------------
    // 東京駅付近。z10タイルは既知の909/403。
    // ------------------
    expect(tileCoordFor(139.767, 35.681, 10)).toEqual({z: 10, x: 909, y: 403});
    expect(tileCoordFor(0, 0, 1)).toEqual({z: 1, x: 1, y: 1});
    for (const [lon, lat, z] of [
      [139.7, 35.7, 12],
      [127.7, 26.2, 8],
      [141.35, 43.06, 15],
    ] as const) {
      const px = lonLatToWorldPx(lon, lat, z);
      const back = worldPxToLonLat(px.x, px.y, z);
      expect(Math.abs(back.lon - lon)).toBeLessThan(1e-9);
      expect(Math.abs(back.lat - lat)).toBeLessThan(1e-9);
    }
    // ------------------
    // 緯度はメルカトル上限へクランプされる。
    // ------------------
    expect(lonLatToWorldPx(0, 89, 5).y).toBeGreaterThanOrEqual(0);
  });

  test('tileUrl substitutes z/x/y and layers carry attribution', () => {
    expect(tileUrl('https://example.test/{z}/{x}/{y}.png', 10, 909, 403)).toBe(
      'https://example.test/10/909/403.png',
    );
    for (const layer of TILE_LAYERS) {
      expect(layer.urlTemplate).toContain('{z}');
      expect(layer.attribution.length).toBeGreaterThan(0);
      expect(layer.attributionUrl).toBeTruthy();
    }
    expect(TILE_LAYERS.map(l => l.id)).toEqual(['gsi-pale', 'gsi-std', 'osm']);
  });

  test('tilesForViewport covers the viewport without prefetch margin', () => {
    const view = {centerLon: 139.767, centerLat: 35.681, zoom: 12};
    const tiles = tilesForViewport(view, 800, 600);
    // ------------------
    // 256pxタイルで800x600 => 最大5x4タイル。
    // ------------------
    expect(tiles.length).toBeLessThanOrEqual(20);
    expect(tiles.length).toBeGreaterThanOrEqual(12);
    for (const t of tiles) {
      expect(t.z).toBe(12);
      expect(t.left).toBeGreaterThan(-256);
      expect(t.left).toBeLessThan(800);
      expect(t.top).toBeGreaterThan(-256);
      expect(t.top).toBeLessThan(600);
    }
    expect(tilesForViewport(view, 0, 600)).toEqual([]);
    // ------------------
    // 東京z12の中心タイルは中心点を含む。
    // ------------------
    const centre = tileCoordFor(view.centerLon, view.centerLat, 12);
    expect(tiles.some(t => t.x === centre.x && t.y === centre.y)).toBe(true);
  });

  test('viewForRange fits Japan and presets; zoom clamps per layer', () => {
    const japanView = viewForRange(japan, 900, 600);
    expect(japanView.zoom).toBeGreaterThanOrEqual(4);
    expect(japanView.zoom).toBeLessThanOrEqual(7);
    const kanto = MAP_RANGES.find(r => r.id === 'kanto')!;
    expect(viewForRange(kanto, 900, 600).zoom).toBeGreaterThan(japanView.zoom);
    expect(MAP_RANGES.map(r => r.id)).toEqual([
      'japan',
      'hokkaido',
      'tohoku',
      'kanto',
      'chubu',
      'kinki',
      'chugoku-shikoku',
      'kyushu-okinawa',
    ]);
    const gsi = TILE_LAYERS[0]!;
    expect(clampZoom(2, gsi)).toBe(5);
    expect(clampZoom(99, gsi)).toBe(18);
  });

  test('pan and zoom-at-point keep the anchor fixed', () => {
    const view = {centerLon: 139.767, centerLat: 35.681, zoom: 10};
    const panned = panView(view, 256, 0);
    expect(panned.centerLon).toBeLessThan(view.centerLon);
    const zoomed = zoomViewAt(view, 12, 600, 150, 800, 600);
    expect(zoomed.zoom).toBe(12);
    // ------------------
    // ズーム前に(600,150)の下にあった経緯度は(600,150)の下に留まる。
    // ------------------
    const before = lonLatToScreen(140.1, 35.9, view, 800, 600);
    const anchored = zoomViewAt(view, 12, before.x, before.y, 800, 600);
    const after = lonLatToScreen(140.1, 35.9, anchored, 800, 600);
    expect(Math.abs(after.x - before.x)).toBeLessThan(0.01);
    expect(Math.abs(after.y - before.y)).toBeLessThan(0.01);
  });

  test('screen clustering breaks apart as zoom increases, scales to 1000+', () => {
    const events = Array.from({length: 1200}, (_, i) =>
      ev({
        id: `e${i}`,
        latitude: 35.6 + (i % 40) * 0.01,
        longitude: 139.6 + Math.floor(i / 40) * 0.01,
        severity: i % 97 === 0 ? 'critical' : 'medium',
      }),
    );
    const low = clusterEventsScreen(
      events,
      {centerLon: 139.75, centerLat: 35.8, zoom: 8},
      900,
      600,
    );
    const high = clusterEventsScreen(
      events,
      {centerLon: 139.75, centerLat: 35.8, zoom: 14},
      900,
      600,
    );
    expect(low.length).toBeLessThan(high.length);
    expect(low.some(c => c.maxSeverity === 'critical')).toBe(true);
    const total = low.reduce((n, c) => n + c.events.length, 0);
    expect(total).toBeGreaterThan(0);
    expect(total).toBeLessThanOrEqual(1200);
  });

  test('viewForEvents fits located events only', () => {
    expect(viewForEvents([ev({})], 900, 600)).toBeNull();
    const view = viewForEvents(
      [
        ev({id: 'a', latitude: 35.68, longitude: 139.69}),
        ev({id: 'b', latitude: 34.69, longitude: 135.5}),
        ev({id: 'c'}),
      ],
      900,
      600,
    )!;
    expect(view.centerLon).toBeGreaterThan(135);
    expect(view.centerLon).toBeLessThan(140);
    expect(view.zoom).toBeGreaterThanOrEqual(6);
  });

  test('kind/source/severity filters and options', () => {
    const events = [
      ev({
        id: 'a',
        kind: 'quake',
        severity: 'high',
        latitude: 35,
        longitude: 139,
        source: {
          displayName: 'P2P地震情報',
          attribution: null,
          coverageNote: null,
        },
      }),
      ev({
        id: 'b',
        kind: 'flood',
        severity: 'low',
        latitude: 35,
        longitude: 139,
        source: {displayName: '気象庁', attribution: null, coverageNote: null},
      }),
    ];
    expect(
      filterMapEvents(events, {
        minSeverity: 'medium',
        kind: '',
        sourceName: '',
      }).map(e => e.id),
    ).toEqual(['a']);
    expect(
      filterMapEvents(events, {
        minSeverity: '',
        kind: 'flood',
        sourceName: '',
      }).map(e => e.id),
    ).toEqual(['b']);
    expect(
      filterMapEvents(events, {
        minSeverity: '',
        kind: '',
        sourceName: '気象庁',
      }).map(e => e.id),
    ).toEqual(['b']);
    expect(mapFilterOptions(events)).toEqual({
      kinds: ['flood', 'quake'],
      sources: ['P2P地震情報', '気象庁'],
    });
  });
});
