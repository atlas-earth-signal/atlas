import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {AtlasEvent} from '@atlas/core';
import {buildLiveEmbed, DiscordLivePoster} from './live.ts';

function event(partial: Partial<AtlasEvent>): AtlasEvent {
  return {
    id: 'e1',
    fingerprint: 'f',
    contentHash: 'h',
    status: 'active',
    firstSeenAt: '2026-12-16T05:00:00Z',
    lastSeenAt: '2026-12-16T05:00:00Z',
    sourceId: 'test',
    externalId: null,
    kind: 'quake',
    title: '地震情報 熊本県熊本地方 M3.6',
    body: null,
    region: '熊本県熊本地方',
    severity: 'low',
    state: 'active',
    magnitude: 3.6,
    depthKm: 10,
    latitude: 32.8,
    longitude: 130.7,
    occurredAt: '2026-12-16T05:00:00Z',
    expiresAt: null,
    metadata: {},
    ...partial,
  };
}

test('live embed summarizes quakes, alerts and sources', () => {
  const embed = buildLiveEmbed({
    events: [
      event({}),
      event({
        id: 'e2',
        kind: 'global-alert',
        title: '世界災害警報 干ばつ',
        severity: 'high',
        region: null,
      }),
    ],
    sources: [
      {sourceId: 'a', health: 'ok'},
      {sourceId: 'b', health: 'error'},
    ],
    now: new Date('2026-12-16T06:00:00Z'),
  });
  assert.match(embed.title, /平常監視中/);
  assert.match(embed.fields[0]!.value, /熊本県熊本地方/);
  assert.match(embed.fields[1]!.value, /ありません/);
  assert.match(embed.fields[2]!.value, /異常1経路/);
});

test('live poster posts once then edits the same message', async () => {
  const calls: {url: string; method: string}[] = [];
  const poster = new DiscordLivePoster('token', '123', async (url, init) => {
    calls.push({url, method: init.method});
    return {
      ok: true,
      status: 200,
      json: async () => ({id: '999'}),
    };
  });
  const snapshot = {events: [], sources: [], now: new Date()};
  assert.equal(await poster.update(snapshot), 'posted');
  assert.equal(await poster.update(snapshot), 'edited');
  assert.equal(calls[0]!.method, 'POST');
  assert.equal(calls[1]!.method, 'PATCH');
  assert.match(calls[1]!.url, /messages\/999$/);
});
