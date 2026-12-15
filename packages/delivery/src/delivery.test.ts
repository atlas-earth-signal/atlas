import {describe, test} from 'node:test';

import {expect} from 'expect';
import {Store, createLogger, parseConfig} from '@atlas/core';
import {Delivery, formatMessage} from './delivery.ts';

const silent = createLogger('test', () => {});
const describeSource = () => ({
  displayName: '米国地質調査所（USGS）',
  attribution: '出典: 米国地質調査所（USGS）',
});

function setup(env: Record<string, string> = {}) {
  const store = new Store(':memory:');
  // ------------------
  // 従来のイベント単位の挙動。集約は別途扱う。
  // ------------------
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

describe('delivery', () => {
  test('EEW text carries the estimate disclaimer and attribution', () => {
    const {store} = setup();
    const {event} = store.upsertEvent({
      sourceId: 'wolfx-ws',
      externalId: 'eew1',
      kind: 'eew',
      title: '緊急地震速報 X',
      severity: 'high',
    });
    const text = formatMessage(event, 'new', describeSource);
    expect(text).toContain(
      '推定値です。公式発表を確認してください（本情報は非公式です）',
    );
    expect(text).toContain('出典: 米国地質調査所（USGS）');
    store.close();
  });
  test('reviewed quake text shows 精査値 and magnitude scale', () => {
    const {store} = setup();
    const {event} = store.upsertEvent({
      sourceId: 'usgs',
      externalId: 'rev1',
      kind: 'quake',
      title: 'M4.9 フィリピン',
      magnitude: 4.9,
      region: 'フィリピン',
      metadata: {reviewStatus: 'reviewed', magType: 'mb'},
    });
    const text = formatMessage(event, 'updated', describeSource);
    expect(text).toContain('マグニチュード: M4.9（mb）');
    expect(text).toContain('値の状態: 精査値');
    expect(text).not.toContain('速報値');
    store.close();
  });
  test('dry-run by default: recorded, not sent', async () => {
    const {store, delivery, event} = setup();
    const jobs = delivery.enqueue(event, 'new');
    expect(jobs.length).toBe(1);
    const counts = await delivery.processDue();
    expect(counts.dryRun).toBe(1);
    expect(store.getDelivery(jobs[0]!.id)?.status).toBe('dry-run');
    store.close();
  });
  test('below severity threshold is not enqueued; recovery always is', () => {
    const {store, delivery} = setup();
    const {event: small} = store.upsertEvent({
      sourceId: 'jma',
      externalId: 'f1',
      kind: 'forecast',
      title: '天気予報',
      severity: 'info',
    });
    expect(delivery.enqueue(small, 'new').length).toBe(0);
    expect(delivery.enqueue(small, 'recovered').length).toBe(1);
    expect(delivery.enqueue(small, 'unchanged').length).toBe(0);
    store.close();
  });
  test('cooldown suppresses rapid updates', async () => {
    const {store, delivery, event} = setup({
      ATLAS_DELIVERY_COOLDOWN_SEC: '1800',
    });
    delivery.enqueue(event, 'new');
    await delivery.processDue();
    expect(delivery.enqueue(event, 'updated').length).toBe(0);
    store.close();
  });
  test('live mode posts to webhook and retries with backoff on failure', async () => {
    const store = new Store(':memory:');
    const config = parseConfig({
      ATLAS_DELIVERY_AGGREGATION: 'off',
      ATLAS_DELIVERY_MODE: 'live',
      ATLAS_DISCORD_WEBHOOK_URL: 'https://example.invalid/hook',
      ATLAS_DELIVERY_MAX_ATTEMPTS: '2',
    });
    let calls = 0;
    const delivery = new Delivery({
      store,
      config,
      logger: silent,
      describeSource,
      fetchFn: (async () => {
        calls++;
        return new Response('no', {status: 500});
      }) as unknown as typeof fetch,
    });
    const {event} = store.upsertEvent({
      sourceId: 'usgs',
      externalId: 'e2',
      kind: 'quake',
      title: 'M6.0 X',
      magnitude: 6.0,
    });
    const [job] = delivery.enqueue(event, 'new');
    expect(job?.channel).toBe('discord');
    const payload = JSON.parse(job!.payload);
    expect(payload.embeds[0].title).toContain('M6.0 X');
    expect(payload.allowed_mentions).toEqual({parse: []});
    const t0 = new Date();
    expect((await delivery.processDue(t0)).retried).toBe(1);
    const later = new Date(t0.getTime() + 3600_000);
    expect((await delivery.processDue(later)).failed).toBe(1);
    expect(calls).toBe(2);
    expect(store.getDelivery(job!.id)?.status).toBe('failed');
    store.close();
  });
});
