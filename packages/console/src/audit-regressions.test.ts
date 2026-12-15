/* ------------------
   監査で見つけた不具合の回帰テスト（console）。
   ------------------ */
import {describe, test} from 'node:test';
import {expect} from 'expect';
import {archivePath, type ArchiveFilter} from './archive.ts';
import {isActionable, pendingCount, type ApprovalItem} from './approvals.ts';
import {
  labelOf,
  magnitudeText,
  SEVERITY_LABEL,
  type EventDto,
} from './common.ts';
import {
  counterRows,
  decisionsPath,
  pageLabel,
  relativeWindow,
} from './delivery.ts';
import {compareEvents, graticule, MAP_RANGES} from './map.ts';
import {clampZoom, viewForEvents} from './map-tiles.ts';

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

describe('console hardening', () => {
  test('label lookup never returns prototype members', () => {
    expect(labelOf(SEVERITY_LABEL, 'constructor')).toBeUndefined();
    expect(labelOf(SEVERITY_LABEL, 'high')).toBe('高');
    expect(magnitudeText({magnitude: Number.NaN})).toBeNull();
    expect(
      magnitudeText({
        magnitude: 5.1,
        reviewStatus: 'constructor',
      }),
    ).toBe('M5.1');
  });

  test('approval actions only for pending items', () => {
    const item = (status: string): ApprovalItem => ({
      id: 'a',
      eventId: 'e',
      sourceId: 's',
      kind: 'quake',
      severity: 'high',
      transition: 'new',
      status,
      createdAt: '2026-12-12T00:00:00Z',
      event: null,
    });
    expect(isActionable(item('pending'))).toBe(true);
    expect(isActionable(item('queued'))).toBe(false);
    expect(pendingCount([item('pending'), item('queued')])).toBe(1);
  });

  test('paging parameters are normalized in request paths', () => {
    const filter: ArchiveFilter = {
      from: '',
      to: '',
      source: '',
      kind: '',
      severity: '',
      status: '',
      q: '',
      limit: Number.NaN,
      offset: -10,
    };
    expect(archivePath(filter)).toBe('/api/v1/archive?limit=50');
    expect(
      decisionsPath({
        decision: '',
        source: '',
        limit: -1,
        offset: Number.NaN,
      }),
    ).toBe('/api/v1/delivery-decisions?limit=50');
    expect(pageLabel(10, 50, -5, 10)).toBe('1–10 / 10件');
    expect(
      relativeWindow('2026-12-12T05:00:00Z', new Date('2026-12-12T05:00:00Z')),
    ).toBe('あと0秒');
  });

  test('counter rows include approval decisions and sanitize counts', () => {
    const rows = counterRows({
      'approval-pending': 2,
      immediate: Number.NaN,
    } as Record<string, number>);
    expect(rows).toHaveLength(14);
    expect(rows.find(r => r.kind === 'approval-pending')?.count).toBe(2);
    expect(rows.find(r => r.kind === 'immediate')?.count).toBe(0);
  });

  test('graticule rejects a zero step instead of looping forever', () => {
    expect(graticule(MAP_RANGES[0]!, 0).length).toBeGreaterThan(0);
    expect(graticule(MAP_RANGES[0]!, Number.NaN).length).toBeGreaterThan(0);
    for (const line of graticule(MAP_RANGES[0]!, 0.5)) {
      expect(line.label).not.toMatch(/\d{6,}/);
    }
  });

  test('zoom clamping tolerates NaN and broken layer bounds', () => {
    expect(clampZoom(Number.NaN)).toBe(4);
    expect(
      clampZoom(10, {
        id: 'custom',
        label: 'x',
        urlTemplate: '',
        attribution: '',
        attributionUrl: null,
        minZoom: Number.NaN,
        maxZoom: Number.NaN,
      }),
    ).toBe(10);
  });

  test('event ordering compares instants, not timestamp strings', () => {
    const a = ev({id: 'a', occurredAt: '2026-12-12T10:00:00+09:00'});
    const b = ev({id: 'b', occurredAt: '2026-12-12T05:00:00Z'});
    /*
     * ------------------
     * b（05Z）は a（01Z）より新しい。
     * ------------------
     */
    expect([a, b].sort(compareEvents).map(e => e.id)).toEqual(['b', 'a']);
  });

  test('viewForEvents crosses the antimeridian the short way', () => {
    const view = viewForEvents(
      [
        ev({id: 'a', latitude: -17, longitude: 179}),
        ev({id: 'b', latitude: -17, longitude: -179}),
      ],
      900,
      600,
    )!;
    expect(Math.abs(Math.abs(view.centerLon) - 180)).toBeLessThan(1);
    expect(view.zoom).toBeGreaterThan(4);
  });
});
