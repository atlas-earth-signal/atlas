import {describe, test} from 'node:test';

import {expect} from 'expect';
import type {AtlasEvent} from '@atlas/core';
import {
  BOT_COMMAND_DEFINITION,
  InMemorySubscriptionStore,
  botContextFromInteraction,
  buildAlertEmbed,
  handleBotCommand,
  parseBotCommand,
  type BotCommandContext,
  type BotDataSource,
} from './bot.ts';

function event(partial: Partial<AtlasEvent>): AtlasEvent {
  return {
    id: 'e1',
    fingerprint: 'f',
    contentHash: 'h',
    sourceId: 'p2p',
    externalId: null,
    kind: 'quake',
    title: '能登で地震',
    body: null,
    region: '石川県能登地方',
    severity: 'high',
    state: 'active',
    status: 'active',
    magnitude: 5.9,
    depthKm: 10,
    latitude: 37.5,
    longitude: 137.3,
    occurredAt: '2026-12-12T05:05:00.000Z',
    expiresAt: null,
    firstSeenAt: '2026-12-12T05:06:00.000Z',
    lastSeenAt: '2026-12-12T05:06:00.000Z',
    metadata: {maxScale: 50, reviewStatus: 'preliminary'},
    ...partial,
  };
}

const data: BotDataSource = {
  listEvents: filter =>
    filter.kind === 'tsunami'
      ? []
      : [event({}), event({id: 'e2', kind: 'eew', title: '緊急地震速報'})],
  sourceStates: () => [
    {sourceId: 'p2p', health: 'ok'},
    {sourceId: 'jma', health: 'error'},
    {sourceId: 'usgs', health: 'unknown'},
  ],
  describeSource: id => ({
    displayName: id === 'jma' ? '気象庁' : id,
    attribution: id === 'p2p' ? '出典: P2P地震情報' : null,
  }),
};

const manager: BotCommandContext = {
  guildId: 'g1',
  channelId: 'c1',
  userId: 'u1',
  canManageChannels: true,
};
const member: BotCommandContext = {...manager, canManageChannels: false};

function deps() {
  return {data, subscriptions: new InMemorySubscriptionStore()};
}

describe('discord bot logic', () => {
  test('parses interaction payloads and rejects malformed ones', () => {
    expect(
      parseBotCommand({
        data: {name: 'atlas', options: [{name: 'status'}]},
      }),
    ).toEqual({ok: true, command: {name: 'status'}});
    expect(
      parseBotCommand({
        data: {
          name: 'atlas',
          options: [
            {
              name: 'events',
              options: [{name: 'kind', value: 'earthquake'}],
            },
          ],
        },
      }),
    ).toEqual({ok: true, command: {name: 'events', kind: 'quake'}});
    expect(
      parseBotCommand({
        data: {
          name: 'atlas',
          options: [
            {
              name: 'events',
              options: [{name: 'kind', value: 'bogus'}],
            },
          ],
        },
      }),
    ).toEqual({
      ok: true,
      command: {name: 'events', kind: null, invalidKind: 'bogus'},
    });
    expect(parseBotCommand(null).ok).toBe(false);
    expect(parseBotCommand({data: {name: 'other', options: []}}).ok).toBe(
      false,
    );
    expect(
      parseBotCommand({
        data: {name: 'atlas', options: [{name: 'subscribe'}]},
      }).ok,
    ).toBe(false);
  });

  test('context derives manage permission from the bitfield', () => {
    const base = {guild_id: 'g', channel_id: 'c'};
    expect(
      botContextFromInteraction({
        ...base,
        member: {user: {id: 'u'}, permissions: '16'},
      }).canManageChannels,
    ).toBe(true);
    expect(
      botContextFromInteraction({
        ...base,
        member: {user: {id: 'u'}, permissions: '8'},
      }).canManageChannels,
    ).toBe(true);
    expect(
      botContextFromInteraction({
        ...base,
        member: {user: {id: 'u'}, permissions: '1024'},
      }).canManageChannels,
    ).toBe(false);
    expect(
      botContextFromInteraction({
        ...base,
        member: {user: {id: 'u'}, permissions: 'junk'},
      }).canManageChannels,
    ).toBe(false);
  });

  test('status summarizes source health and flags errors', () => {
    const res = handleBotCommand({name: 'status'}, member, deps());
    expect(res.ephemeral).toBe(false);
    expect(res.embed?.title).toBe('ATLAS 状況');
    const text = JSON.stringify(res.embed);
    expect(text).toContain('全3経路');
    expect(text).toContain('気象庁: 異常');
    expect(res.embed?.color).toBe(0xe67e22);
  });

  test('events lists latest with EEW disclaimer; invalid kind is ephemeral', () => {
    const res = handleBotCommand({name: 'events', kind: null}, member, deps());
    expect(res.embed?.description).toContain('地震');
    expect(res.embed?.description).toContain('推定値です');
    const bad = handleBotCommand(
      {name: 'events', kind: null, invalidKind: 'bogus'},
      member,
      deps(),
    );
    expect(bad.ephemeral).toBe(true);
    expect(bad.content).toContain('bogus');
    const empty = handleBotCommand(
      {name: 'events', kind: 'tsunami'},
      member,
      deps(),
    );
    expect(empty.embed?.description).toBe('イベントはありません。');
  });

  test('subscribe/unsubscribe require manage permission and canonical kind', () => {
    const d = deps();
    const denied = handleBotCommand(
      {name: 'subscribe', kind: 'quake'},
      member,
      d,
    );
    expect(denied.ephemeral).toBe(true);
    expect(denied.content).toContain('チャンネルの管理');
    expect(d.subscriptions.list('g1', 'c1')).toEqual([]);

    const ok = handleBotCommand(
      {name: 'subscribe', kind: 'earthquake'},
      manager,
      d,
    );
    expect(ok.content).toContain('購読を開始しました');
    expect(d.subscriptions.list('g1', 'c1')).toEqual(['quake']);
    expect(d.subscriptions.channelsFor('quake')).toEqual([
      {guildId: 'g1', channelId: 'c1'},
    ]);

    const again = handleBotCommand(
      {name: 'subscribe', kind: 'quake'},
      manager,
      d,
    );
    expect(again.ephemeral).toBe(true);
    expect(again.content).toContain('既に購読中');

    const invalid = handleBotCommand(
      {name: 'subscribe', kind: 'bogus'},
      manager,
      d,
    );
    expect(invalid.ephemeral).toBe(true);
    expect(invalid.content).toContain('指定できる種別');

    const list = handleBotCommand({name: 'subscriptions'}, member, d);
    expect(list.content).toContain('`quake`（地震）');

    const removed = handleBotCommand(
      {name: 'unsubscribe', kind: 'quake'},
      manager,
      d,
    );
    expect(removed.content).toContain('購読を解除しました');
    const gone = handleBotCommand(
      {name: 'unsubscribe', kind: 'quake'},
      manager,
      d,
    );
    expect(gone.ephemeral).toBe(true);
    const empty = handleBotCommand({name: 'subscriptions'}, member, d);
    expect(empty.content).toContain('購読していません');
  });

  test('alert embed carries intensity, attribution, disclaimer, limits', () => {
    const embed = buildAlertEmbed(event({}), data.describeSource, {
      transition: 'updated',
      dashboardUrl: 'https://example.invalid/',
    });
    expect(embed.title).toBe('【続報】能登で地震');
    const text = JSON.stringify(embed);
    expect(text).toContain('最大震度');
    expect(text).toContain('5強');
    expect(text).toContain('M5.9');
    expect(text).toContain('出典: P2P地震情報');
    expect(embed.footer?.text).toContain('速報値');
    const reviewed = buildAlertEmbed(
      event({
        magnitude: 4.9,
        metadata: {reviewStatus: 'reviewed', magType: 'mb'},
      }),
      data.describeSource,
      {transition: 'updated'},
    );
    const reviewedText = JSON.stringify(reviewed);
    expect(reviewedText).toContain('M4.9（mb）');
    expect(reviewedText).toContain('精査値');
    expect(reviewed.footer?.text).not.toContain('速報値');
    expect(embed.timestamp).toBe('2026-12-12T05:05:00.000Z');

    const huge = buildAlertEmbed(
      event({title: 'あ'.repeat(1000), body: 'い'.repeat(10000)}),
      data.describeSource,
    );
    expect(huge.title.length).toBeLessThanOrEqual(256);
    const total =
      huge.title.length +
      (huge.description?.length ?? 0) +
      (huge.footer?.text.length ?? 0) +
      (huge.fields ?? []).reduce(
        (s, f) => s + f.name.length + f.value.length,
        0,
      );
    expect(total).toBeLessThanOrEqual(5900);
  });

  test('command definition has the five old subcommands', () => {
    expect(BOT_COMMAND_DEFINITION.name).toBe('atlas');
    expect(BOT_COMMAND_DEFINITION.options.map(o => o.name)).toEqual([
      'status',
      'events',
      'subscribe',
      'unsubscribe',
      'subscriptions',
    ]);
  });
});
