import {describe, test} from 'node:test';

import {expect} from 'expect';
import {matchIncident} from './incident.ts';
import type {IncidentCandidate} from './incident.ts';
import {Store} from './store.ts';
import type {EventInput} from './types.ts';

const T0 = new Date('2026-12-12T00:00:00.000Z');
const at = (sec: number) => new Date(T0.getTime() + sec * 1000);

function candidate(over: Partial<IncidentCandidate> = {}): IncidentCandidate {
  return {
    sourceId: 'p2p',
    externalId: 'p1',
    kind: 'quake',
    magnitude: 6.0,
    latitude: 35.0,
    longitude: 140.0,
    occurredAt: T0.toISOString(),
    metadata: {},
    ...over,
  };
}

describe('incident matching', () => {
  test('same quake from two routes matches', () => {
    const a = candidate();
    const b = candidate({
      sourceId: 'usgs',
      externalId: 'us1',
      magnitude: 6.2,
      latitude: 35.2,
      longitude: 140.1,
      occurredAt: at(8).toISOString(),
    });
    expect(matchIncident(a, b).matched).toBe(true);
  });

  test('distinct aftershock minutes later does not merge', () => {
    const a = candidate();
    const b = candidate({
      sourceId: 'usgs',
      externalId: 'us2',
      magnitude: 5.9,
      occurredAt: at(180).toISOString(),
    });
    expect(matchIncident(a, b).matched).toBe(false);
  });

  test('similar magnitude far away does not merge', () => {
    const a = candidate();
    const b = candidate({
      sourceId: 'emsc',
      externalId: 'e1',
      latitude: 38.0,
      longitude: 142.0, // ------- 約370km先 -----------
      occurredAt: at(5).toISOString(),
    });
    expect(matchIncident(a, b).matched).toBe(false);
  });

  test('magnitude disagreement does not merge', () => {
    const a = candidate();
    const b = candidate({
      sourceId: 'usgs',
      externalId: 'us3',
      magnitude: 5.2,
      occurredAt: at(5).toISOString(),
    });
    expect(matchIncident(a, b).matched).toBe(false);
  });

  test('missing coordinates or time never guesses', () => {
    const a = candidate();
    expect(
      matchIncident(
        a,
        candidate({
          sourceId: 'jma-xml',
          externalId: 'x',
          latitude: null,
          longitude: null,
        }),
      ).matched,
    ).toBe(false);
    expect(
      matchIncident(
        a,
        candidate({
          sourceId: 'jma-xml',
          externalId: 'x',
          occurredAt: null,
        }),
      ).matched,
    ).toBe(false);
  });

  test('same source and cross-kind never merge', () => {
    const a = candidate();
    expect(matchIncident(a, candidate({externalId: 'p2'})).matched).toBe(false);
    expect(
      matchIncident(
        a,
        candidate({
          sourceId: 'wolfx-ws',
          kind: 'eew',
          externalId: 'w1',
        }),
      ).matched,
    ).toBe(false);
    expect(
      matchIncident(
        a,
        candidate({
          sourceId: 'p2p',
          kind: 'tsunami',
          externalId: 'p3',
        }),
      ).matched,
    ).toBe(false);
  });

  test('EEW shared EventID matches across relays despite estimate drift', () => {
    const ws = candidate({
      sourceId: 'wolfx-ws',
      kind: 'eew',
      externalId: '20261212090000',
      magnitude: 6.5,
    });
    const http = candidate({
      sourceId: 'wolfx-http',
      kind: 'eew',
      externalId: '20261212090000',
      magnitude: 5.4,
      latitude: 36.5,
      longitude: 141.5,
      occurredAt: at(20).toISOString(),
    });
    const match = matchIncident(ws, http);
    expect(match.matched).toBe(true);
    expect(match.reason).toBe('shared-event-id');
    // ------- dmdataはメタデータに同じJMAイベントidを持つ。 -----------
    const dmdss = candidate({
      sourceId: 'dmdss',
      kind: 'eew',
      externalId: 'dmdss-msg-9',
      metadata: {eventId: '20261212090000'},
      magnitude: null,
      latitude: null,
      longitude: null,
      occurredAt: at(15).toISOString(),
    });
    expect(matchIncident(ws, dmdss).matched).toBe(true);
    // ------------------------------------------------------
    // 異なるEEWイベントidはidでは一致せず、近似基準もずれた推定値を
    // 棄却する。
    // ------------------------------------------------------
    const other = candidate({
      sourceId: 'wolfx-http',
      kind: 'eew',
      externalId: '20261212110000',
      magnitude: 5.4,
      latitude: 36.5,
      longitude: 141.5,
      occurredAt: at(20).toISOString(),
    });
    expect(matchIncident(ws, other).matched).toBe(false);
  });

  test('tsunami bulletin window is wider but still bounded', () => {
    const a = candidate({kind: 'tsunami', externalId: 'p-tsu'});
    const b = candidate({
      sourceId: 'ptwc',
      kind: 'tsunami',
      externalId: 'ptwc-1',
      magnitude: 6.4,
      latitude: 35.5,
      longitude: 140.5,
      occurredAt: at(420).toISOString(), // ------- 発表時刻、発生の7分後 -----------
    });
    expect(matchIncident(a, b).matched).toBe(true);
    const late = candidate({
      sourceId: 'ptwc',
      kind: 'tsunami',
      externalId: 'ptwc-2',
      occurredAt: at(1800).toISOString(),
    });
    expect(matchIncident(a, late).matched).toBe(false);
  });
});

function quake(over: Partial<EventInput> = {}): EventInput {
  return {
    sourceId: 'p2p',
    externalId: 'p1',
    kind: 'quake',
    title: '地震情報 千葉県 M6.0',
    region: '千葉県',
    magnitude: 6.0,
    latitude: 35.0,
    longitude: 140.0,
    occurredAt: T0.toISOString(),
    metadata: {reviewStatus: 'preliminary'},
    ...over,
  };
}

describe('incident grouping in store', () => {
  test('second route is duplicate-suppressed; sources aggregate', () => {
    const store = new Store(':memory:');
    const first = store.upsertEvent(quake(), at(0));
    expect(first.incident.duplicateOf).toBeNull();
    const second = store.upsertEvent(
      quake({
        sourceId: 'usgs',
        externalId: 'us1',
        title: 'M 6.1 千葉県沖',
        magnitude: 6.1,
        occurredAt: at(6).toISOString(),
        metadata: {reviewStatus: 'preliminary'},
      }),
      at(60),
    );
    expect(second.transition).toBe('new');
    expect(second.incident.duplicateOf).toBe(first.event.id);
    expect(second.event.incidentId).toBe(first.event.id);
    expect(second.event.sources?.map(s => s.sourceId).sort()).toEqual([
      'p2p',
      'usgs',
    ]);
    // ----------------------------------------------------------
    // 重複排除後の一覧は代表を1件表示する（p2pがusgsより優先）。
    // includeDuplicatesは両メンバーの報告を表示する。
    // ----------------------------------------------------------
    const listed = store.listEvents({kind: 'quake'});
    expect(listed.length).toBe(1);
    expect(listed[0]!.sourceId).toBe('p2p');
    expect(listed[0]!.sources?.length).toBe(2);
    expect(
      store.listEvents({kind: 'quake', includeDuplicates: true}).length,
    ).toBe(2);
    const archive = store.searchArchive({kind: 'quake'});
    expect(archive.total).toBe(1);
    store.close();
  });

  test('representative follows route priority, primary stays first arrival', () => {
    const store = new Store(':memory:');
    const usgs = store.upsertEvent(
      quake({
        sourceId: 'usgs',
        externalId: 'us1',
        metadata: {reviewStatus: 'preliminary'},
      }),
      at(0),
    );
    const p2p = store.upsertEvent(quake(), at(30));
    expect(p2p.incident.duplicateOf).toBe(usgs.event.id);
    const listed = store.listEvents({kind: 'quake'});
    expect(listed.length).toBe(1);
    expect(listed[0]!.sourceId).toBe('p2p'); // ------- 代表 -----------
    expect(listed[0]!.sources?.find(s => s.primary)?.sourceId).toBe('usgs');
    // ------- プライマリの更新は配信される。重複の続報は配信されない。 -----------
    const primaryUpdate = store.upsertEvent(
      quake({
        sourceId: 'usgs',
        externalId: 'us1',
        magnitude: 6.3,
        title: 'M 6.3 千葉県沖',
        metadata: {reviewStatus: 'preliminary'},
      }),
      at(120),
    );
    expect(primaryUpdate.transition).toBe('updated');
    expect(primaryUpdate.incident.duplicateOf).toBeNull();
    const dupUpdate = store.upsertEvent(
      quake({
        magnitude: 6.2,
        title: '地震情報 千葉県 M6.2',
      }),
      at(180),
    );
    expect(dupUpdate.transition).toBe('updated');
    expect(dupUpdate.incident.duplicateOf).toBe(usgs.event.id);
    store.close();
  });

  test('material duplicate update is not suppressed (reviewed values)', () => {
    const store = new Store(':memory:');
    store.upsertEvent(quake(), at(0));
    // ------- USGSの精査解が新メンバーとして到着: 実質的である。 -----------
    const reviewed = store.upsertEvent(
      quake({
        sourceId: 'usgs',
        externalId: 'us1',
        magnitude: 6.1,
        occurredAt: at(6).toISOString(),
        metadata: {reviewStatus: 'reviewed'},
      }),
      at(3600),
    );
    expect(reviewed.incident.duplicateOf).toBeNull();
    store.close();
  });

  test('EEW duplicate serial suppressed, final report delivered', () => {
    const store = new Store(':memory:');
    const eew = (over: Partial<EventInput> = {}): EventInput => ({
      sourceId: 'wolfx-ws',
      externalId: '20261212090000',
      kind: 'eew',
      title: '緊急地震速報 千葉県',
      region: '千葉県',
      magnitude: 6.5,
      latitude: 35.0,
      longitude: 140.0,
      occurredAt: T0.toISOString(),
      metadata: {isFinal: false, reviewStatus: 'preliminary'},
      ...over,
    });
    const first = store.upsertEvent(eew(), at(0));
    const dup = store.upsertEvent(
      eew({
        sourceId: 'wolfx-http',
      }),
      at(30),
    );
    expect(dup.incident.duplicateOf).toBe(first.event.id);
    // ------- プライマリに最終報が無い間の、重複経路経由の最終報。 -----------
    const final = store.upsertEvent(
      eew({
        sourceId: 'wolfx-http',
        magnitude: 6.4,
        title: '緊急地震速報 千葉県（最終報）',
        metadata: {isFinal: true, reviewStatus: 'final'},
      }),
      at(90),
    );
    expect(final.transition).toBe('updated');
    expect(final.incident.duplicateOf).toBeNull();
    store.close();
  });

  test('distinct quakes stay separate; kill switch disables grouping', () => {
    const store = new Store(':memory:');
    store.upsertEvent(quake(), at(0));
    const other = store.upsertEvent(
      quake({
        sourceId: 'usgs',
        externalId: 'us9',
        magnitude: 5.8,
        occurredAt: at(600).toISOString(), // ------- 10分後: 別の地震 -----------
      }),
      at(660),
    );
    expect(other.incident.duplicateOf).toBeNull();
    expect(other.event.incidentId).toBeNull();
    expect(store.listEvents({kind: 'quake'}).length).toBe(2);
    store.close();

    const off = new Store(':memory:', {incidentDedup: false});
    off.upsertEvent(quake(), at(0));
    const dup = off.upsertEvent(
      quake({
        sourceId: 'usgs',
        externalId: 'us1',
        magnitude: 6.1,
        occurredAt: at(6).toISOString(),
      }),
      at(60),
    );
    expect(dup.incident.duplicateOf).toBeNull();
    expect(off.listEvents({kind: 'quake'}).length).toBe(2);
    off.close();
  });
});
