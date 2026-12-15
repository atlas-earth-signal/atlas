import {describe, test} from 'node:test';

import {expect} from 'expect';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  Store,
  createLogger,
  parseConfig,
  type AtlasEvent,
  type Severity,
} from '@atlas/core';
import {Delivery} from './delivery.ts';

const silent = createLogger('test', () => {});
const describeSource = (id: string) => ({
  displayName: `表示名:${id}`,
  attribution: `出典: 表示名:${id}`,
});
const T0 = new Date('2026-12-12T00:00:00.000Z');
const at = (sec: number) => new Date(T0.getTime() + sec * 1000);

function setup(
  env: Record<string, string> = {},
  store = new Store(':memory:'),
) {
  const config = parseConfig(env);
  const delivery = new Delivery({
    store,
    config,
    logger: silent,
    describeSource,
  });
  let n = 0;
  const makeEvent = (
    over: Partial<Parameters<Store['upsertEvent']>[0]> = {},
  ): AtlasEvent => {
    n++;
    return store.upsertEvent(
      {
        sourceId: 'mlit-road',
        externalId: `e${n}`,
        kind: 'road-closure',
        title: `通行止め ${n}`,
        region: '北海道',
        severity: 'medium' as Severity,
        ...over,
      },
      T0,
    ).event;
  };
  return {store, config, delivery, makeEvent};
}

describe('delivery aggregation', () => {
  test('burst of 1300 medium events becomes one digest (dry-run recorded)', async () => {
    const {store, delivery, makeEvent} = setup();
    for (let i = 0; i < 1300; i++) {
      expect(delivery.enqueue(makeEvent(), 'new', at(i % 30)).length).toBe(0);
    }
    expect(store.pendingDigestItems().length).toBe(1300);
    // ------------------
    // ウィンドウ（最初の項目から60秒）はまだ閉じていない。
    // ------------------
    expect((await delivery.processDue(at(59))).digests).toBe(0);
    const counts = await delivery.processDue(at(60));
    expect(counts.digests).toBe(1);
    expect(counts.dryRun).toBe(1);
    const jobs = store.listDeliveries(10);
    expect(jobs.length).toBe(1);
    expect(jobs[0]!.jobType).toBe('digest');
    expect(jobs[0]!.status).toBe('dry-run');
    expect(jobs[0]!.metadata.total).toBe(1300);
    const payload = JSON.parse(jobs[0]!.payload);
    expect(payload.type).toBe('atlas.digest');
    expect(payload.digest.total).toBe(1300);
    expect(payload.digest.examples.length).toBe(5);
    expect(payload.message).toContain('ほか1295件');
    expect(store.pendingDigestItems().length).toBe(0);
    const stats = store.deliveryStats();
    expect(stats.decisions.aggregated).toBe(1300);
    expect(stats.decisions.digested).toBe(1);
    store.close();
  });

  test('735 tile events: level3 aggregated, level4/5 immediate bypass', async () => {
    const {store, delivery, makeEvent} = setup();
    let immediate = 0;
    for (let i = 0; i < 735; i++) {
      const severity: Severity =
        i < 700 ? 'medium' : i < 730 ? 'high' : 'critical';
      const jobs = delivery.enqueue(
        makeEvent({
          sourceId: 'jma-risk',
          kind: 'flood',
          severity,
          title: `キキクル ${i}`,
        }),
        'new',
        at(1),
      );
      immediate += jobs.length;
    }
    // ------------------
    // high 30件 + critical 5件、設計上イベント単位
    // ------------------
    expect(immediate).toBe(35);
    const counts = await delivery.processDue(at(61));
    expect(counts.digests).toBe(1);
    // ------------------
    // 即時35件 + ダイジェスト1件
    // ------------------
    expect(counts.dryRun).toBe(36);
    const digest = store.listDeliveries(100).find(j => j.jobType === 'digest');
    expect(digest!.metadata.total).toBe(700);
    store.close();
  });

  test('immediate threshold is configurable (critical only)', async () => {
    const {store, delivery, makeEvent} = setup({
      ATLAS_DELIVERY_IMMEDIATE_SEVERITY: 'critical',
    });
    expect(
      delivery.enqueue(makeEvent({severity: 'high'}), 'new', at(0)).length,
    ).toBe(0);
    expect(
      delivery.enqueue(makeEvent({severity: 'critical'}), 'new', at(0)).length,
    ).toBe(1);
    expect((await delivery.processDue(at(60))).digests).toBe(1);
    store.close();
  });

  test('window boundary: item after close starts a new window', async () => {
    const {store, delivery, makeEvent} = setup();
    delivery.enqueue(makeEvent(), 'new', at(0));
    delivery.enqueue(makeEvent(), 'new', at(59));
    expect((await delivery.processDue(at(60))).digests).toBe(1);
    delivery.enqueue(makeEvent(), 'new', at(61));
    expect((await delivery.processDue(at(120))).digests).toBe(0);
    expect((await delivery.processDue(at(121))).digests).toBe(1);
    expect(store.listDeliveries(10).length).toBe(2);
    store.close();
  });

  test('separate source x kind buckets digest separately', async () => {
    const {store, delivery, makeEvent} = setup();
    delivery.enqueue(makeEvent(), 'new', at(0));
    delivery.enqueue(
      makeEvent({kind: 'river', sourceId: 'kawabou'}),
      'new',
      at(0),
    );
    delivery.enqueue(makeEvent({kind: 'river'}), 'new', at(0));
    expect((await delivery.processDue(at(60))).digests).toBe(3);
    store.close();
  });

  test('rate limit carries excess digests instead of dropping them', async () => {
    const {store, delivery, makeEvent} = setup({
      ATLAS_DELIVERY_RATE_LIMIT_COUNT: '2',
      ATLAS_DELIVERY_RATE_LIMIT_WINDOW_SEC: '600',
      ATLAS_DELIVERY_DIGEST_WINDOW_SEC: '60',
    });
    // ------------------
    // 3種別→3バケットだが、10分あたり配信は2件まで。
    // ------------------
    for (const kind of ['road-closure', 'river', 'flood'] as const) {
      delivery.enqueue(makeEvent({kind}), 'new', at(0));
    }
    let counts = await delivery.processDue(at(60));
    expect(counts.digests).toBe(2);
    expect(counts.carried).toBe(1);
    expect(store.pendingDigestItems().length).toBe(1);
    expect(store.deliveryStats().decisions.carried).toBe(1);
    // ------------------
    // レートウィンドウ内：再び繰り越し、破棄しない。
    // ------------------
    counts = await delivery.processDue(at(660));
    expect(counts.digests).toBe(1);
    expect(store.pendingDigestItems().length).toBe(0);
    const carried = store
      .listDeliveries(10)
      .find(j => j.metadata.carried === 1);
    expect(carried).toBeDefined();
    expect(JSON.parse(carried!.payload).message).toContain('繰り越し 1');
    store.close();
  });

  test('immediate jobs do not consume the rate limit', async () => {
    const {store, delivery, makeEvent} = setup({
      ATLAS_DELIVERY_RATE_LIMIT_COUNT: '1',
    });
    for (let i = 0; i < 5; i++) {
      delivery.enqueue(makeEvent({severity: 'critical'}), 'new', at(0));
    }
    delivery.enqueue(makeEvent(), 'new', at(0));
    const counts = await delivery.processDue(at(60));
    expect(counts.digests).toBe(1);
    expect(counts.carried).toBe(0);
    store.close();
  });

  test('max age force-flushes past the rate limit', async () => {
    const {store, delivery, makeEvent} = setup({
      ATLAS_DELIVERY_RATE_LIMIT_COUNT: '1',
      ATLAS_DELIVERY_RATE_LIMIT_WINDOW_SEC: '100000',
      ATLAS_DELIVERY_DIGEST_MAX_AGE_SEC: '300',
    });
    delivery.enqueue(makeEvent({kind: 'river'}), 'new', at(0));
    // ------------------
    // 唯一のスロットを消費する
    // ------------------
    await delivery.processDue(at(60));
    delivery.enqueue(makeEvent(), 'new', at(61));
    let counts = await delivery.processDue(at(121));
    expect(counts.carried).toBe(1);
    counts = await delivery.processDue(at(61 + 301));
    expect(counts.digests).toBe(1);
    const forced = store
      .listDeliveries(10)
      .find(j => j.metadata.forcedByMaxAge === true);
    expect(forced).toBeDefined();
    store.close();
  });

  test('recovery inside the window is offset in the same digest', async () => {
    const {store, delivery, makeEvent} = setup();
    const a = makeEvent();
    const b = makeEvent();
    delivery.enqueue(a, 'new', at(0));
    delivery.enqueue(b, 'new', at(0));
    expect(delivery.enqueue(a, 'recovered', at(10)).length).toBe(0);
    const counts = await delivery.processDue(at(60));
    expect(counts.digests).toBe(1);
    const job = store.listDeliveries(10)[0]!;
    expect(job.metadata.total).toBe(2);
    expect(job.metadata.active).toBe(1);
    expect(job.metadata.offsetPairs).toBe(1);
    expect(JSON.parse(job.payload).message).toContain('発生→復旧');
    expect(store.deliveryStats().decisions.offset).toBe(1);
    store.close();
  });

  test('mass recovery after delivery aggregates instead of bursting', async () => {
    const {store, delivery, makeEvent} = setup();
    const events = Array.from({length: 100}, () => makeEvent());
    for (const e of events) delivery.enqueue(e, 'new', at(0));
    await delivery.processDue(at(60));
    for (const e of events) {
      expect(delivery.enqueue(e, 'recovered', at(120)).length).toBe(0);
    }
    const counts = await delivery.processDue(at(180));
    expect(counts.digests).toBe(1);
    const job = store.listDeliveries(10)[0]!;
    expect(job.metadata.recovered).toBe(100);
    store.close();
  });

  test('initial sync backlog becomes one digest per source, high severity included', async () => {
    const {store, delivery, makeEvent} = setup();
    for (let i = 0; i < 1300; i++) {
      const severity: Severity = i === 0 ? 'critical' : 'medium';
      const jobs = delivery.enqueue(makeEvent({severity}), 'new', at(0), {
        initialSync: true,
      });
      expect(jobs.length).toBe(0);
    }
    delivery.endInitialSync('mlit-road', at(5));
    const counts = await delivery.processDue(at(5));
    expect(counts.digests).toBe(1);
    const job = store.listDeliveries(10)[0]!;
    expect(job.metadata.total).toBe(1300);
    expect(job.metadata.initialSync).toBe(true);
    expect(JSON.parse(job.payload).message).toContain('[初期同期]');
    store.close();
  });

  test('initial sync silent records decisions and sends nothing', async () => {
    const {store, delivery, makeEvent} = setup({
      ATLAS_DELIVERY_INITIAL_SYNC: 'silent',
    });
    for (let i = 0; i < 10; i++) {
      delivery.enqueue(makeEvent(), 'new', at(0), {initialSync: true});
    }
    delivery.endInitialSync('mlit-road', at(1));
    const counts = await delivery.processDue(at(120));
    expect(counts.digests).toBe(0);
    expect(store.listDeliveries(10).length).toBe(0);
    expect(store.deliveryStats().decisions['suppressed-initial']).toBe(10);
    store.close();
  });

  test('pending cap overflow is dropped with a recorded decision', async () => {
    const {store, delivery, makeEvent} = setup({
      ATLAS_DELIVERY_DIGEST_MAX_PENDING: '3',
    });
    for (let i = 0; i < 5; i++) delivery.enqueue(makeEvent(), 'new', at(0));
    expect(store.pendingDigestItems().length).toBe(3);
    expect(store.deliveryStats().decisions['dropped-overflow']).toBe(2);
    expect((await delivery.processDue(at(60))).digests).toBe(1);
    store.close();
  });

  test('aggregation off restores per-event delivery', async () => {
    const {store, delivery, makeEvent} = setup({
      ATLAS_DELIVERY_AGGREGATION: 'off',
    });
    for (let i = 0; i < 3; i++) {
      expect(delivery.enqueue(makeEvent(), 'new', at(0)).length).toBe(1);
    }
    expect(store.pendingDigestItems().length).toBe(0);
    store.close();
  });

  test('discord digest uses an embed within Discord limits', async () => {
    const {store, delivery, makeEvent} = setup({
      ATLAS_DISCORD_WEBHOOK_URL: 'https://example.invalid/hook',
      ATLAS_CONSOLE_URL: 'https://example.invalid/atlas',
    });
    for (let i = 0; i < 50; i++) {
      delivery.enqueue(
        makeEvent({title: '長いタイトル'.repeat(50)}),
        'new',
        at(0),
      );
    }
    await delivery.processDue(at(60));
    const job = store.listDeliveries(10)[0]!;
    expect(job.channel).toBe('discord');
    const payload = JSON.parse(job.payload);
    expect(payload.embeds[0].title.length).toBeLessThanOrEqual(256);
    expect(payload.embeds[0].description.length).toBeLessThanOrEqual(4096);
    expect(payload.embeds[0].description).toContain(
      'https://example.invalid/atlas',
    );
    store.close();
  });

  test('pending windows survive a restart (persisted in SQLite)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'atlas-digest-'));
    const dbPath = join(dir, 'atlas.db');
    try {
      const first = setup({}, new Store(dbPath));
      for (let i = 0; i < 20; i++)
        first.delivery.enqueue(first.makeEvent(), 'new', at(0));
      first.store.close();

      const second = setup({}, new Store(dbPath));
      expect(second.store.pendingDigestItems().length).toBe(20);
      const counts = await second.delivery.processDue(at(60));
      expect(counts.digests).toBe(1);
      expect(second.store.listDeliveries(10)[0]!.metadata.total).toBe(20);
      second.store.close();
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });

  test('decisions are traceable per event in dry-run', async () => {
    const {store, delivery, makeEvent} = setup();
    const medium = makeEvent();
    const critical = makeEvent({severity: 'critical'});
    delivery.enqueue(medium, 'new', at(0));
    delivery.enqueue(critical, 'new', at(0));
    await delivery.processDue(at(60));
    const decisions = store.listDecisions(10);
    expect(
      decisions.some(
        d => d.eventId === medium.id && d.decision === 'aggregated',
      ),
    ).toBe(true);
    expect(decisions.find(d => d.eventId === critical.id)?.decision).toBe(
      'immediate',
    );
    expect(decisions.some(d => d.decision === 'digested')).toBe(true);
    store.close();
  });
});

describe('stale backlog immediate-bypass guard', () => {
  test('old high-severity event updated after initial sync is aggregated, not immediate', async () => {
    const {store, delivery, makeEvent} = setup();
    // ------------------
    // 数か月前に発令された避難指示、初回同期で初めて検知。
    // ------------------
    const event = makeEvent({
      sourceId: 'evac-portal',
      kind: 'evacuation',
      severity: 'high',
      title: '避難情報 草津町',
      occurredAt: '2026-05-01T00:00:00+09:00',
    });
    expect(
      delivery.enqueue(event, 'new', at(0), {initialSync: true}).length,
    ).toBe(0);
    await delivery.processDue(at(61));
    // ------------------
    // 後のポーリング：内容が変化し、もはや初回同期ではない。
    // ------------------
    const jobs = delivery.enqueue(event, 'updated', at(3600));
    // ------------------
    // 集約され、即時ではない
    // ------------------
    expect(jobs.length).toBe(0);
    expect(store.deliveryStats().decisions.immediate ?? 0).toBe(0);
    expect(store.pendingDigestItems().length).toBe(1);
    store.close();
  });

  test('null occurredAt first seen long ago is aggregated; fresh high is immediate', () => {
    const {store, delivery, makeEvent} = setup();
    const stale = makeEvent({
      sourceId: 'evac-yahoo',
      kind: 'evacuation',
      severity: 'high',
      title: '避難情報 和歌山市 レベル4',
      occurredAt: null,
    });
    // ------------------
    // firstSeenAt = T0。41分後の更新で迂回してはならない。
    // ------------------
    expect(delivery.enqueue(stale, 'updated', at(41 * 60)).length).toBe(0);
    const fresh = makeEvent({
      sourceId: 'wolfx-ws',
      kind: 'eew',
      severity: 'high',
      title: '緊急地震速報',
      occurredAt: at(41 * 60).toISOString(),
    });
    expect(delivery.enqueue(fresh, 'new', at(41 * 60)).length).toBeGreaterThan(
      0,
    );
    store.close();
  });
});

describe('mass active-set closure delivery', () => {
  test('aggregateOnly recovery joins the digest even at high severity', async () => {
    const {store, delivery, makeEvent} = setup();
    // ------------------
    // 新しい高重要度の避難解除：通常は即時。
    // ------------------
    const single = makeEvent({
      sourceId: 'evac-yahoo',
      kind: 'evacuation',
      severity: 'high',
      title: '避難情報 和歌山市 レベル4',
      occurredAt: at(0).toISOString(),
    });
    expect(
      delivery.enqueue(single, 'recovered', at(60)).length,
    ).toBeGreaterThan(0);
    // ------------------
    // 大量閉鎖：同じ重要度だが、1件のダイジェストに集約。
    // ------------------
    for (let i = 0; i < 30; i++) {
      const event = makeEvent({
        sourceId: 'evac-yahoo',
        kind: 'evacuation',
        severity: 'high',
        title: `避難情報 市${i} レベル4`,
        occurredAt: at(0).toISOString(),
      });
      expect(
        delivery.enqueue(event, 'recovered', at(120), {aggregateOnly: true})
          .length,
      ).toBe(0);
    }
    expect(store.pendingDigestItems().length).toBe(30);
    const counts = await delivery.processDue(at(120 + 61));
    expect(counts.digests).toBe(1);
    // ------------------
    // ドライラン：ダイジェストは記録され、送信されない。
    // ------------------
    const digest = store.listDeliveries(10).find(j => j.jobType === 'digest');
    expect(digest?.status).toBe('dry-run');
    expect(digest?.metadata.recovered).toBe(30);
    const decisions = store.listDecisions({limit: 100});
    expect(
      decisions.some(
        d =>
          d.decision === 'aggregated' &&
          (d.detail ?? '').includes('mass closure'),
      ),
    ).toBe(true);
    store.close();
  });
});

describe('cross-route duplicate suppression', () => {
  test('duplicateOf records a decision and sends nothing (dry-run audit)', async () => {
    const {store, delivery, makeEvent} = setup();
    const primary = makeEvent({
      sourceId: 'wolfx-ws',
      kind: 'eew',
      severity: 'high',
      title: '緊急地震速報 千葉県',
      occurredAt: at(0).toISOString(),
    });
    expect(delivery.enqueue(primary, 'new', at(0)).length).toBeGreaterThan(0);
    const duplicate = makeEvent({
      sourceId: 'wolfx-http',
      kind: 'eew',
      severity: 'high',
      title: '緊急地震速報 千葉県',
      occurredAt: at(0).toISOString(),
    });
    expect(
      delivery.enqueue(duplicate, 'new', at(30), {duplicateOf: primary.id})
        .length,
    ).toBe(0);
    const decisions = store.listDecisions({limit: 10});
    const suppressed = decisions.find(
      d => d.decision === 'duplicate-suppressed',
    );
    expect(suppressed?.eventId).toBe(duplicate.id);
    expect(suppressed?.detail).toContain(primary.id);
    expect(store.deliveryStats().decisions['duplicate-suppressed']).toBe(1);
    // ------------------
    // 主ジョブのみ存在。processDue がドライランとして記録する。
    // ------------------
    const counts = await delivery.processDue(at(60));
    expect(counts.dryRun).toBe(1);
    store.close();
  });

  test('message lists aggregated incident sources', () => {
    const {store, delivery, makeEvent} = setup();
    const event = makeEvent({
      sourceId: 'p2p',
      kind: 'quake',
      severity: 'high',
      title: '地震情報 千葉県 M6.0',
      occurredAt: at(0).toISOString(),
    });
    const withSources = {
      ...event,
      sources: [
        {
          sourceId: 'p2p',
          externalId: 'p1',
          eventId: event.id,
          firstSeenAt: at(0).toISOString(),
          lastSeenAt: at(0).toISOString(),
          primary: true,
          representative: true,
        },
        {
          sourceId: 'usgs',
          externalId: 'us1',
          eventId: 'other',
          firstSeenAt: at(0).toISOString(),
          lastSeenAt: at(0).toISOString(),
          primary: false,
          representative: false,
        },
      ],
    };
    const jobs = delivery.enqueue(withSources, 'new', at(0));
    expect(jobs.length).toBeGreaterThan(0);
    const payload = JSON.parse(jobs[0]!.payload);
    expect(payload.message).toContain('統合情報源: 表示名:p2p / 表示名:usgs');
    expect(payload.event.sources).toEqual(['表示名:p2p', '表示名:usgs']);
    store.close();
  });
});
