import {describe, test} from 'node:test';

import {expect} from 'expect';
import {Store, createLogger, parseConfig} from '@atlas/core';
import {Delivery} from './delivery.ts';

const silent = createLogger('test', () => {});
const describeSource = () => ({
  displayName: '米国地質調査所（USGS）',
  attribution: null,
});

function setup(env: Record<string, string> = {}) {
  const store = new Store(':memory:');
  const config = parseConfig({ATLAS_DELIVERY_AGGREGATION: 'off', ...env});
  const delivery = new Delivery({
    store,
    config,
    logger: silent,
    describeSource,
  });
  const {event} = store.upsertEvent({
    sourceId: 'usgs',
    externalId: 'e1',
    kind: 'quake',
    title: 'M6.0 X',
    magnitude: 6.0,
    region: 'X',
  });
  return {store, config, delivery, event};
}

describe('approval gate', () => {
  test('default off: transitions deliver immediately, no approvals', () => {
    const {store, delivery, event} = setup();
    expect(delivery.enqueue(event, 'new').length).toBe(1);
    expect(store.listApprovals().total).toBe(0);
    store.close();
  });

  test('kind gate holds matching transitions; approval releases at approval time', () => {
    const {store, delivery, event} = setup({ATLAS_APPROVAL_KINDS: 'quake'});
    const t0 = new Date('2026-12-12T00:00:00Z');
    expect(delivery.enqueue(event, 'new', t0)).toEqual([]);
    expect(store.listDeliveries().length).toBe(0);
    const {items, total} = store.listApprovals({status: 'pending'});
    expect(total).toBe(1);
    expect(items[0]).toMatchObject({
      eventId: event.id,
      kind: 'quake',
      transition: 'new',
    });
    expect(store.listDecisions(5).map(d => d.decision)).toContain(
      'approval-pending',
    );

    const t1 = new Date('2026-12-12T01:00:00Z');
    const decided = store.decideApproval(
      items[0]!.id,
      'approved',
      'operator',
      null,
      t1,
    )!;
    const jobs = delivery.releaseApproval(decided, t1);
    expect(jobs.length).toBe(1);
    expect(jobs[0]!.createdAt).toBe(t1.toISOString());
    expect(jobs[0]!.nextAttemptAt).toBe(t1.toISOString());
    store.close();
  });

  test('non-matching kind passes; severity floor and AND semantics', () => {
    const {store, delivery, event} = setup({
      ATLAS_APPROVAL_KINDS: 'tsunami',
      ATLAS_APPROVAL_MIN_SEVERITY: 'high',
    });
    // ------------------
    // quake/high：種別が一致しない→ゲート対象外。
    // ------------------
    expect(delivery.enqueue(event, 'new').length).toBe(1);
    const {event: wave} = store.upsertEvent({
      sourceId: 'jma-xml',
      externalId: 't1',
      kind: 'tsunami',
      title: '津波注意報',
      severity: 'medium',
    });
    // ------------------
    // tsunami だが重要度の下限未満→ゲート対象外。
    // ------------------
    expect(delivery.enqueue(wave, 'new').length).toBe(1);
    const {event: bigWave} = store.upsertEvent({
      sourceId: 'jma-xml',
      externalId: 't2',
      kind: 'tsunami',
      title: '津波警報',
      severity: 'critical',
    });
    expect(delivery.enqueue(bigWave, 'new')).toEqual([]);
    expect(store.listApprovals({status: 'pending'}).total).toBe(1);
    store.close();
  });

  test('severity-only gate applies to every kind', () => {
    const {store, delivery, event} = setup({
      ATLAS_APPROVAL_MIN_SEVERITY: 'high',
    });
    // ------------------
    // quake M6 = high
    // ------------------
    expect(delivery.enqueue(event, 'new')).toEqual([]);
    const {event: small} = store.upsertEvent({
      sourceId: 'usgs',
      externalId: 'e2',
      kind: 'quake',
      title: 'M5.0 Y',
      magnitude: 5.0,
    });
    // ------------------
    // medium：配信しきい値以上、承認下限未満。
    // ------------------
    expect(delivery.enqueue(small, 'new').length).toBe(1);
    store.close();
  });

  test('below-threshold transitions never enter the approval queue', () => {
    const {store, delivery} = setup({ATLAS_APPROVAL_KINDS: 'forecast'});
    const {event} = store.upsertEvent({
      sourceId: 'jma',
      externalId: 'f1',
      kind: 'forecast',
      title: '天気予報',
      severity: 'info',
    });
    expect(delivery.enqueue(event, 'new')).toEqual([]);
    expect(store.listApprovals().total).toBe(0);
    expect(store.listDecisions(5)[0]?.decision).toBe('below-threshold');
    store.close();
  });

  test('rejection discards; repeated gated updates refresh one pending request', () => {
    const {store, delivery, event} = setup({ATLAS_APPROVAL_KINDS: 'quake'});
    delivery.enqueue(event, 'new');
    delivery.enqueue({...event, title: 'M6.1 X'}, 'new');
    const {items, total} = store.listApprovals({status: 'pending'});
    expect(total).toBe(1);
    expect(items[0]!.event.title).toBe('M6.1 X');
    const rejected = store.decideApproval(
      items[0]!.id,
      'rejected',
      'admin',
      '誤報',
      new Date(),
    )!;
    expect(rejected.status).toBe('rejected');
    expect(store.listDeliveries().length).toBe(0);
    expect(store.listDecisions(10).map(d => d.decision)).toContain(
      'approval-rejected',
    );
    store.close();
  });

  test('pending approvals expire on the delivery tick (TTL)', async () => {
    const {store, delivery, event} = setup({
      ATLAS_APPROVAL_KINDS: 'quake',
      ATLAS_APPROVAL_TTL_SEC: '60',
    });
    const t0 = new Date('2026-12-12T00:00:00Z');
    delivery.enqueue(event, 'new', t0);
    await delivery.processDue(new Date('2026-12-12T00:00:30Z'));
    expect(store.listApprovals({status: 'pending'}).total).toBe(1);
    await delivery.processDue(new Date('2026-12-12T00:02:00Z'));
    expect(store.listApprovals({status: 'pending'}).total).toBe(0);
    expect(store.listApprovals({status: 'expired'}).total).toBe(1);
    expect(store.listDeliveries().length).toBe(0);
    store.close();
  });

  test('approved initial-sync backlog still aggregates into the initial digest', () => {
    const store = new Store(':memory:');
    // ------------------
    // 集約オン
    // ------------------
    const config = parseConfig({ATLAS_APPROVAL_KINDS: 'quake'});
    const delivery = new Delivery({
      store,
      config,
      logger: silent,
      describeSource,
    });
    const {event} = store.upsertEvent({
      sourceId: 'usgs',
      externalId: 'e1',
      kind: 'quake',
      title: 'M6.0 X',
      magnitude: 6.0,
    });
    expect(
      delivery.enqueue(event, 'new', new Date(), {initialSync: true}),
    ).toEqual([]);
    const approval = store.listApprovals({status: 'pending'}).items[0]!;
    expect(approval.initialSync).toBe(true);
    const decided = store.decideApproval(
      approval.id,
      'approved',
      'operator',
      null,
      new Date(),
    )!;
    // ------------------
    // 初回同期バケットへ解放され、即時送信されない。
    // ------------------
    expect(delivery.releaseApproval(decided)).toEqual([]);
    expect(store.pendingDigestItems().length).toBe(1);
    expect(store.pendingDigestItems()[0]?.initialSync).toBe(true);
    store.close();
  });
});
