import {describe, test} from 'node:test';
import {expect} from 'expect';
import type {EventDto} from './common.ts';
import {
  alertList,
  dedupeQuakes,
  depthText,
  fitRange,
  hourlyQuakeCounts,
  isJapanEvent,
  JAPAN_RANGE,
  intensityKey,
  intensityPointGroups,
  kyoshinCircles,
  newYearCountdown,
  outageByPref,
  outageColor,
  pickFocus,
  prefIntensity,
  speechText,
  summarize,
} from './display.ts';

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

describe('display mode helpers', () => {
  test('japan range covers Okinawa to offshore Hokkaido', () => {
    // ------------------
    // 与那国島・沖縄本島・北海道東方沖（東経147度）が
    // 全国表示の範囲内にあること。
    // ------------------
    for (const [lon, lat] of [
      [122.9, 24.5],
      [127.7, 26.2],
      [147.0, 43.7],
    ] as const) {
      expect(lon).toBeGreaterThanOrEqual(JAPAN_RANGE.minLon);
      expect(lon).toBeLessThanOrEqual(JAPAN_RANGE.maxLon);
      expect(lat).toBeGreaterThanOrEqual(JAPAN_RANGE.minLat);
      expect(lat).toBeLessThanOrEqual(JAPAN_RANGE.maxLat);
    }
  });

  test('far-field tsunami stays a domestic alert', () => {
    // ------------------
    // カムチャツカ震源の津波報は震度点を持たないが、日本向け
    // 警報として国内関連に残ること。通常の海外小地震は落ちる。
    // ------------------
    expect(
      isJapanEvent(ev({kind: 'tsunami', latitude: 52.5, longitude: 160.0})),
    ).toBe(true);
    expect(
      isJapanEvent(ev({kind: 'quake', latitude: 52.5, longitude: 160.0})),
    ).toBe(true);
    expect(
      isJapanEvent(
        ev({
          kind: 'quake',
          latitude: -33.4,
          longitude: -70.6,
          magnitude: 6.0,
        }),
      ),
    ).toBe(false);
  });

  test('dedupeQuakes bundles the same quake from several routes', () => {
    const base = {
      region: '熊本県熊本地方',
      magnitude: 2.8,
      occurredAt: '2026-12-14T18:58:20+09:00',
    };
    const quakes = dedupeQuakes([
      ev({id: 'a', ...base}),
      ev({
        id: 'b',
        ...base,
        occurredAt: '2026-12-14T18:58:45+09:00',
        maxIntensity: '1',
        intensityPoints: [
          {pref: '熊本県', addr: '熊本市', scale: '1', isArea: false},
        ],
      }),
      ev({
        id: 'c',
        region: '八丈島東方沖',
        magnitude: 4.8,
        occurredAt: '2026-12-14T17:56:00+09:00',
      }),
      ev({id: 'd', kind: 'dam', occurredAt: '2026-12-14T19:00:00+09:00'}),
    ]);
    expect(quakes.map(q => q.id)).toEqual(['b', 'c']);
  });

  test('prefIntensity keeps the strongest scale per prefecture', () => {
    const map = prefIntensity(
      ev({
        intensityPoints: [
          {pref: '熊本県', addr: 'a', scale: '1', isArea: false},
          {pref: '熊本県', addr: 'b', scale: '3', isArea: false},
          {pref: '福岡県', addr: 'c', scale: '5弱', isArea: false},
          {pref: '佐賀県', addr: 'd', scale: 'x', isArea: false},
        ],
      }),
    );
    expect(map.get('熊本県')).toBe('3');
    expect(map.get('福岡県')).toBe('5-');
    expect(map.has('佐賀県')).toBe(false);
    expect(intensityKey('6強')).toBe('6+');
    expect(intensityKey('constructor')).toBeNull();
  });

  test('fitRange zooms to the focus and falls back to Japan', () => {
    const labels = new Map<string, [number, number]>([
      ['熊本県', [130.7, 32.8]],
    ]);
    const range = fitRange(
      ev({
        latitude: 32.7,
        longitude: 130.6,
        intensityPoints: [
          {pref: '熊本県', addr: 'a', scale: '1', isArea: false},
        ],
      }),
      labels,
    );
    expect(range.minLon).toBeLessThan(130.6);
    expect(range.maxLon).toBeGreaterThan(130.7);
    expect(range.maxLon - range.minLon).toBeGreaterThan(5);
    expect(fitRange(null, labels).maxLat).toBeGreaterThan(45);
    expect(fitRange(ev({}), labels).minLon).toBe(122.5);
  });

  test('fitRange caps the span for far-field epicentres', () => {
    const labels = new Map<string, [number, number]>([
      ['北海道', [142.0, 43.5]],
    ]);
    const range = fitRange(
      ev({
        kind: 'tsunami',
        latitude: 52.5,
        longitude: 160.0,
        intensityPoints: [
          {pref: '北海道', addr: 'a', scale: '1', isArea: false},
        ],
      }),
      labels,
    );
    expect(range.maxLon - range.minLon).toBeLessThanOrEqual(30);
    expect(range.maxLat - range.minLat).toBeLessThanOrEqual(22);
    expect(range.minLon).toBeLessThan(160.0);
    expect(range.maxLon).toBeGreaterThan(160.0);
  });

  test('pickFocus prefers recent high severity, else latest quake', () => {
    const now = Date.parse('2026-12-16T13:00:00+09:00');
    const quake = ev({
      id: 'q',
      occurredAt: '2026-12-16T12:00:00+09:00',
    });
    const warning = ev({
      id: 'w',
      kind: 'warning',
      severity: 'high',
      occurredAt: '2026-12-16T12:30:00+09:00',
    });
    expect(pickFocus([quake, warning], [quake], now)?.id).toBe('w');
    expect(pickFocus([quake], [quake], now)?.id).toBe('q');
    const old = ev({
      id: 'old',
      kind: 'warning',
      severity: 'critical',
      occurredAt: '2026-12-15T00:00:00+09:00',
    });
    expect(pickFocus([quake, old], [quake], now)?.id).toBe('q');
  });

  test('summarize reports quakes, alerts, kinds and source health', () => {
    const now = Date.parse('2026-12-16T13:00:00+09:00');
    const quake = ev({
      region: '熊本県熊本地方',
      maxIntensity: '1',
      occurredAt: '2026-12-16T12:00:00+09:00',
    });
    const lines = summarize(
      [quake],
      [quake],
      {total: 19, ok: 12, error: 5, disabled: 2},
      now,
    );
    expect(lines[0]).toContain('地震は1件');
    expect(lines[0]).toContain('震度1');
    expect(lines.join('')).toContain('19経路中12経路が正常');
    expect(lines.join('')).toContain('異常5経路');
  });

  test('hourly counts, point groups and alert list', () => {
    const now = Date.parse('2026-12-16T13:30:00+09:00');
    const counts = hourlyQuakeCounts(
      [
        ev({occurredAt: '2026-12-16T13:10:00+09:00'}),
        ev({occurredAt: '2026-12-16T12:10:00+09:00'}),
        ev({occurredAt: '2026-12-14T12:10:00+09:00'}),
      ],
      now,
    );
    expect(counts).toHaveLength(24);
    expect(counts[23]).toBe(1);
    expect(counts[22]).toBe(1);
    const groups = intensityPointGroups(
      ev({
        intensityPoints: [
          {pref: '熊本県', addr: '熊本市', scale: '5+', isArea: false},
          {pref: '福岡県', addr: '大牟田市', scale: '4', isArea: false},
          {pref: '熊本県', addr: '熊本市', scale: '5+', isArea: false},
        ],
      }),
    );
    expect(groups[0]).toEqual({
      scale: '5+',
      label: '5強',
      places: ['熊本市'],
    });
    const alerts = alertList(
      [
        ev({
          id: 'a',
          kind: 'warning',
          severity: 'medium',
          occurredAt: '2026-12-16T12:00:00+09:00',
        }),
        ev({
          id: 'b',
          kind: 'quake',
          severity: 'high',
          occurredAt: '2026-12-16T12:30:00+09:00',
        }),
      ],
      now,
    );
    expect(alerts.map(e => e.id)).toEqual(['a']);
  });

  test('countdown and depth text', () => {
    expect(newYearCountdown(new Date(2026, 11, 31, 23, 59, 0))).toContain(
      '0日 0時間 1分 0秒',
    );
    expect(depthText(5)).toBe('深さごく浅い');
    expect(depthText(42.4)).toBe('深さ42km');
    expect(depthText(null)).toBe('');
  });
});

describe('speechText', () => {
  test('normalizes units, abbreviations and intensity', () => {
    const out = speechText(
      'ATLASからお知らせです。震度5弱、M6.1、深さ10km、EEW【警戒レベル 緑・低】',
    );
    expect(out).toContain('アトラス');
    expect(out).toContain('しんどごじゃく');
    expect(out).toContain('マグニチュード6.1');
    expect(out).toContain('10キロメートル');
    expect(out).toContain('緊急地震速報');
    expect(out).not.toContain('【');
  });
  test('truncates long text to first sentences', () => {
    const out = speechText('一文目です。二文目です。三文目です。四文目です。');
    expect(out).toBe('一文目です。二文目です。三文目です。');
  });
});

describe('outage map helpers', () => {
  test('aggregates outage households by prefecture', () => {
    const map = outageByPref([
      ev({
        kind: 'power-outage',
        status: 'active',
        region: '千葉県千葉市',
        title: '停電情報 千葉県千葉市',
        body: '約1,200軒が停電しています',
      }),
      ev({
        kind: 'power-outage',
        status: 'active',
        region: '千葉県船橋市',
        title: '停電情報',
        body: '約300戸',
      }),
      ev({
        kind: 'power-outage',
        status: 'recovered',
        region: '東京都',
        title: '復旧',
        body: '約999軒',
      }),
    ]);
    expect(map.get('千葉県')).toEqual({households: 1500, count: 2});
    expect(map.has('東京都')).toBe(false);
    expect(outageColor(1500)).toBe('#e5484d');
  });
  test('kyoshin circles grow with magnitude', () => {
    const small = kyoshinCircles(4, 10);
    const big = kyoshinCircles(7, 10);
    expect(big[0]!.radiusDeg).toBeGreaterThan(small[0]!.radiusDeg);
    expect(big).toHaveLength(4);
  });
});
