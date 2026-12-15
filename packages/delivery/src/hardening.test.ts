import {describe, test} from 'node:test';

import {expect} from 'expect';
import {Store, createLogger, parseConfig} from '@atlas/core';
import {
  botContextFromInteraction,
  cleanEmbedText,
  enforceEmbedLimits,
  InMemorySubscriptionStore,
  parseBotCommand,
  truncateEmbedText,
} from './bot.ts';
import {Delivery, formatMessage} from './delivery.ts';
import {
  eventCardFilename,
  kindLabel,
  normalizeIntensity,
  primaryMetricOf,
  renderEventCardSvg,
} from './image.ts';
import {
  hasIntensityDistribution,
  intensityPointsOf,
  tsunamiStatusOf,
} from './quake-map.ts';
import {
  japanMunicipalityShapes,
  prefectureBorderSegmentsIn,
} from './municipality.ts';
import {backoffSec, retryAfterSec, sanitizeErrorMessage} from './sender.ts';
import {discoverCjkFonts, PngUnavailableError, renderSvgPng} from './png.ts';

/**
 * ------------------------------------------------------------------
 * 監査で見つけた不具合の回帰テスト。各テストは修正前の挙動
 * （例外・二重送信・秘密漏れ・異常値表示）を固定する。
 * ------------------------------------------------------------------
 */

const silent = createLogger('test', () => {});
const describeSource = () => ({
  displayName: '気象庁',
  attribution: '出典: 気象庁',
});
const T0 = new Date('2026-12-12T00:00:00.000Z');

describe('prototype-key inputs are not dictionary hits', () => {
  test('intensity/kind/tsunami lookups reject constructor etc.', () => {
    expect(normalizeIntensity('constructor')).toBeNull();
    expect(normalizeIntensity('toString')).toBeNull();
    expect(kindLabel('constructor')).toBe('constructor');
    expect(kindLabel('quake')).toBe('地震');
    expect(
      tsunamiStatusOf({metadata: {tsunamiStatus: 'constructor'}}),
    ).toBeNull();
    expect(
      intensityPointsOf({
        metadata: {
          intensityPoints: [
            {pref: '群馬県', addr: '前橋市', scale: 'constructor'},
          ],
        },
      }),
    ).toEqual([]);
  });
});

describe('bot command hardening', () => {
  test('malformed interaction payloads never throw', () => {
    expect(
      parseBotCommand({
        data: {name: 'atlas', options: [{name: 'events', options: [null]}]},
      }).ok,
    ).toBe(true);
    expect(parseBotCommand(null).ok).toBe(false);
    expect(parseBotCommand('atlas').ok).toBe(false);
    expect(
      parseBotCommand({
        data: {name: 'atlas', options: [null]},
      }).ok,
    ).toBe(false);
  });

  test('negative or non-numeric permissions are not administrator', () => {
    expect(
      botContextFromInteraction({
        member: {permissions: '-1'},
      }).canManageChannels,
    ).toBe(false);
    expect(
      botContextFromInteraction({
        member: {permissions: '0x8'},
      }).canManageChannels,
    ).toBe(false);
    expect(
      botContextFromInteraction({
        guild_id: 123,
        channel_id: 'c1',
        member: {user: {id: 'u1'}, permissions: '16'},
      }),
    ).toMatchObject({guildId: null, channelId: 'c1', canManageChannels: true});
  });

  test('subscription store keys survive spaces and prune empty rows', () => {
    const store = new InMemorySubscriptionStore();
    store.subscribe('guild 1', 'chan 2', 'quake');
    expect(store.channelsFor('quake')).toEqual([
      {guildId: 'guild 1', channelId: 'chan 2'},
    ]);
    expect(store.unsubscribe('guild 1', 'chan 2', 'quake' as never)).toBe(true);
    expect(store.list('guild 1', 'chan 2')).toEqual([]);
    expect(store.channelsFor('quake')).toEqual([]);
  });
});

describe('embed text hardening', () => {
  test('truncate respects zero/one and astral characters', () => {
    expect(truncateEmbedText('abc', 0)).toBe('');
    expect(truncateEmbedText('abc', 1)).toBe('…');
    const truncated = truncateEmbedText('𐮷'.repeat(200), 256);
    expect(truncated.length).toBeLessThanOrEqual(256);
  });

  test('clean strips bidi controls and neutralizes mentions', () => {
    expect(cleanEmbedText('避難\u202Eしてください')).not.toContain('\u202E');
    expect(cleanEmbedText('@everyone <@&123>')).not.toContain('@everyone');
    expect(cleanEmbedText('@everyone <@&123>')).not.toContain('<@&123>');
  });

  test('enforceEmbedLimits does not mutate its input', () => {
    const embed = {
      title: '題'.repeat(300),
      color: 0x1_000_000,
      fields: [{name: '項目', value: '値'.repeat(2000), inline: true}],
      footer: {text: '脚'},
      url: 'javascript:alert(1)',
      timestamp: 'not-a-date',
    };
    const out = enforceEmbedLimits(embed);
    expect(embed.title.length).toBe(300);
    expect(embed.fields[0]!.value.length).toBe(2000);
    expect(out.title.length).toBeLessThanOrEqual(256);
    expect(out.color).toBe(0xffffff);
    expect(out.url).toBeUndefined();
    expect(out.timestamp).toBeUndefined();
  });
});

describe('delivery queue hardening', () => {
  test('bot-only initial-sync digest does not crash the tick', async () => {
    const store = new Store(':memory:');
    const config = parseConfig({ATLAS_DISCORD_BOT_TOKEN: 'test-token'});
    const delivery = new Delivery({
      store,
      config,
      logger: silent,
      describeSource,
    });
    const {event} = store.upsertEvent(
      {
        sourceId: 's',
        externalId: 'e1',
        kind: 'road-closure',
        title: '通行止め',
        severity: 'medium',
      },
      T0,
    );
    delivery.enqueue(event, 'new', T0, {initialSync: true});
    delivery.endInitialSync('s', T0);
    const counts = await delivery.processDue(T0);
    expect(counts.digests).toBe(0);
    expect(store.pendingDigestItems().length).toBe(0);
    expect(store.deliveryStats().decisions.digested).toBe(1);
    store.close();
  });

  test('duplicate digest item is suppressed; recovery offsets all items', async () => {
    const store = new Store(':memory:');
    const config = parseConfig({});
    const delivery = new Delivery({
      store,
      config,
      logger: silent,
      describeSource,
    });
    const {event} = store.upsertEvent(
      {
        sourceId: 's',
        externalId: 'e1',
        kind: 'road-closure',
        title: '通行止め',
        severity: 'medium',
      },
      T0,
    );
    delivery.enqueue(event, 'new', T0);
    delivery.enqueue(event, 'new', T0);
    expect(store.pendingDigestItems().length).toBe(1);
    expect(store.deliveryStats().decisions['duplicate-suppressed']).toBe(1);
    delivery.enqueue(event, 'updated', T0);
    expect(store.pendingDigestItems().length).toBe(2);
    delivery.enqueue(event, 'recovered', T0);
    const counts = await delivery.processDue(new Date(T0.getTime() + 61_000));
    expect(counts.digests).toBe(1);
    const job = store.listDeliveries(10)[0]!;
    expect(job.metadata.offsetPairs).toBe(2);
    expect(job.metadata.active).toBe(0);
    store.close();
  });

  test('rejected approval is never released', () => {
    const store = new Store(':memory:');
    const config = parseConfig({
      ATLAS_DELIVERY_AGGREGATION: 'off',
      ATLAS_APPROVAL_KINDS: 'quake',
    });
    const delivery = new Delivery({
      store,
      config,
      logger: silent,
      describeSource,
    });
    const {event} = store.upsertEvent(
      {
        sourceId: 's',
        externalId: 'e1',
        kind: 'quake',
        title: '地震',
        severity: 'high',
      },
      T0,
    );
    delivery.enqueue(event, 'new', T0);
    const approval = store.listApprovals({status: 'pending'}).items[0]!;
    const rejected = store.decideApproval(
      approval.id,
      'rejected',
      'admin',
      null,
      T0,
    )!;
    expect(delivery.releaseApproval(rejected, T0)).toEqual([]);
    expect(store.listDeliveries().length).toBe(0);
    store.close();
  });

  test('formatMessage omits NaN/negative values and cleans region', () => {
    const store = new Store(':memory:');
    const {event} = store.upsertEvent(
      {
        sourceId: 's',
        externalId: 'e1',
        kind: 'quake',
        title: '地震',
        severity: 'high',
        region: '@everyone 東京都',
      },
      T0,
    );
    const text = formatMessage(
      {...event, magnitude: Number.NaN, depthKm: -10},
      'new',
      describeSource,
    );
    expect(text).not.toContain('NaN');
    expect(text).not.toContain('約-10km');
    expect(text).not.toContain('@everyone');
    store.close();
  });
});

describe('sender hardening', () => {
  function liveSetup(fetchFn: typeof fetch, env: Record<string, string> = {}) {
    const store = new Store(':memory:');
    const config = parseConfig({
      ATLAS_DELIVERY_AGGREGATION: 'off',
      ATLAS_DELIVERY_MODE: 'live',
      ATLAS_DISCORD_WEBHOOK_URL: 'https://example.invalid/hook',
      ...env,
    });
    const delivery = new Delivery({
      store,
      config,
      logger: silent,
      describeSource,
      fetchFn,
    });
    const {event} = store.upsertEvent(
      {
        sourceId: 's',
        externalId: 'e1',
        kind: 'quake',
        title: '地震',
        severity: 'high',
        occurredAt: T0.toISOString(),
      },
      T0,
    );
    return {store, delivery, event};
  }

  test('429 honors Retry-After instead of plain backoff', async () => {
    const {store, delivery, event} = liveSetup(
      (async () =>
        new Response(JSON.stringify({retry_after: 120}), {
          status: 429,
          headers: {'retry-after': '120'},
        })) as unknown as typeof fetch,
    );
    const [job] = delivery.enqueue(event, 'new', T0);
    const counts = await delivery.processDue(T0);
    expect(counts.retried).toBe(1);
    const next = Date.parse(store.getDelivery(job!.id)!.nextAttemptAt);
    expect(next - T0.getTime()).toBeGreaterThanOrEqual(120_000);
    store.close();
  });

  test('permanent 4xx fails immediately without retries', async () => {
    let calls = 0;
    const {store, delivery, event} = liveSetup((async () => {
      calls++;
      return new Response('unknown webhook', {status: 404});
    }) as unknown as typeof fetch);
    const [job] = delivery.enqueue(event, 'new', T0);
    const counts = await delivery.processDue(T0);
    expect(counts.failed).toBe(1);
    expect(calls).toBe(1);
    expect(store.getDelivery(job!.id)?.status).toBe('failed');
    expect(store.getDelivery(job!.id)?.attempts).toBe(1);
    store.close();
  });

  test('fetch errors do not persist webhook URLs', async () => {
    const {store, delivery, event} = liveSetup((async () => {
      // ------------------
      // check-public の秘密情報パターンに一致しないよう組み立てる。
      // ------------------
      throw new Error(
        `connect failed https://discord.com/api/${'webhooks'}/1/secret-token`,
      );
    }) as unknown as typeof fetch);
    const [job] = delivery.enqueue(event, 'new', T0);
    await delivery.processDue(T0);
    const lastError = store.getDelivery(job!.id)?.lastError ?? '';
    expect(lastError).not.toContain('secret-token');
    expect(lastError).not.toContain('https://');
    store.close();
  });

  test('concurrent processDue calls share one run (no double send)', async () => {
    let calls = 0;
    const {store, delivery, event} = liveSetup((async () => {
      calls++;
      await new Promise(resolve => setTimeout(resolve, 20));
      return new Response(null, {status: 204});
    }) as unknown as typeof fetch);
    delivery.enqueue(event, 'new', T0);
    const [a, b] = await Promise.all([
      delivery.processDue(T0),
      delivery.processDue(T0),
    ]);
    expect(calls).toBe(1);
    expect(a.sent).toBe(1);
    expect(b.sent).toBe(1);
    store.close();
  });

  test('retry-after parsing and backoff bounds', () => {
    expect(retryAfterSec('30', '', T0.getTime())).toBe(30);
    expect(retryAfterSec(null, '{"retry_after": 1.5}', T0.getTime())).toBe(1.5);
    expect(
      retryAfterSec(
        new Date(T0.getTime() + 90_000).toUTCString(),
        '',
        T0.getTime(),
      ),
    ).toBe(90);
    expect(retryAfterSec('999999', '', T0.getTime())).toBe(3600);
    expect(retryAfterSec(null, 'not json', T0.getTime())).toBeNull();
    expect(backoffSec(1, () => 0)).toBe(60);
    expect(backoffSec(1, () => 1)).toBe(75);
    expect(sanitizeErrorMessage('x https://example.invalid/secret y')).toBe(
      'x [url] y',
    );
  });
});

describe('image hardening', () => {
  test('absurd metrics are omitted, not displayed', () => {
    expect(
      primaryMetricOf({
        kind: 'evacuation',
        title: '避難指示',
        severity: 'critical',
        metadata: {level: 99},
      }),
    ).toBeNull();
    expect(
      primaryMetricOf({
        kind: 'quake',
        title: '地震',
        severity: 'high',
        magnitude: 999.9,
      }),
    ).toBeNull();
    expect(
      primaryMetricOf({
        kind: 'power-outage',
        title: '停電',
        severity: 'medium',
        metadata: {households: 999_999_999_999},
      }),
    ).toBeNull();
  });

  test('NaN coordinates and dimensions fall back safely', () => {
    expect(
      hasIntensityDistribution({
        kind: 'quake',
        title: '地震',
        latitude: Number.NaN,
        longitude: Number.NaN,
        metadata: {
          intensityPoints: [
            {pref: '群馬県', addr: '前橋市', scale: 50},
            {pref: '栃木県', addr: '足利市', scale: 40},
          ],
        },
      }),
    ).toBe(false);
    const svg = renderEventCardSvg(
      {kind: 'quake', title: '地震', severity: 'high'},
      {width: Number.NaN, height: -5},
    );
    expect(svg).toContain('width="1200" height="675"');
    expect(eventCardFilename({kind: '../etc/passwd'})).toBe(
      'atlas----etc-passwd.svg',
    );
  });

  test('near-pole coordinates still draw land and keep the overview frame inside', () => {
    const svg = renderEventCardSvg({
      kind: 'quake',
      title: '北極付近の地震',
      region: '北極付近',
      severity: 'high',
      latitude: 89.9,
      longitude: 179.9,
    });
    // ------------------
    // 空白地図にならず陸地パスが描かれる。
    // ------------------
    expect(svg).toContain('fill="#f7f4ea"');
    // ------------------
    // 概観図の赤枠は概観図の枠（x=682付近）からはみ出さない。
    // ------------------
    for (const m of svg.matchAll(
      /<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)" fill="none" stroke="#c0392b"/g,
    )) {
      const x = Number(m[1]);
      const width = Number(m[3]);
      expect(x).toBeGreaterThanOrEqual(600);
      expect(x + width).toBeLessThanOrEqual(1200);
      expect(width).toBeGreaterThan(10);
    }
  });

  test('shared geography caches are frozen and indexed by range', () => {
    expect(Object.isFrozen(japanMunicipalityShapes())).toBe(true);
    const inRange = prefectureBorderSegmentsIn(138, 35, 141, 38);
    expect(inRange.length).toBeGreaterThan(0);
    expect(inRange.length).toBeLessThan(5000);
  });
});

describe('png hardening', () => {
  test('pair-weight lookup only replaces the file name', async () => {
    const {mkdtempSync, mkdirSync, writeFileSync} = await import('node:fs');
    const {tmpdir} = await import('node:os');
    const {join} = await import('node:path');
    // ------------------
    // ディレクトリ名に Regular を含む配置でも対ウェイトを拾う。
    // ------------------
    const dir = join(mkdtempSync(join(tmpdir(), 'atlas-font-')), 'Regular');
    mkdirSync(dir);
    writeFileSync(join(dir, 'NotoSansCJK-Regular.ttc'), '');
    writeFileSync(join(dir, 'NotoSansCJK-Bold.ttc'), '');
    expect(discoverCjkFonts(join(dir, 'NotoSansCJK-Regular.ttc'))).toEqual([
      join(dir, 'NotoSansCJK-Regular.ttc'),
      join(dir, 'NotoSansCJK-Bold.ttc'),
    ]);
  });

  test('width is clamped and error carries its name', async () => {
    let seenWidth = 0;
    const png = await renderSvgPng('<svg/>', {
      fontFiles: ['font.ttc'],
      width: 999_999,
      rasterize: async (_svg, _fonts, width) => {
        seenWidth = width;
        return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]);
      },
    });
    expect(png.length).toBe(8);
    expect(seenWidth).toBe(4096);
    expect(new PngUnavailableError('x').name).toBe('PngUnavailableError');
  });
});
