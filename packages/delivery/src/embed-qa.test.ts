import {describe, test} from 'node:test';

import {expect} from 'expect';
import type {AtlasEvent} from '@atlas/core';
import {
  buildAlertEmbed,
  cleanEmbedText,
  enforceEmbedLimits,
  truncateEmbedText,
} from './bot.ts';
import {replaceEmbedImage} from './delivery.ts';
import {checkEmbed, runEmbedQa} from './embed-qa.ts';

describe('discord embed QA', () => {
  test('all 34 kinds x 7 variants plus digest pass embed checks', () => {
    const cases = runEmbedQa();
    expect(cases.length).toBe(34 * 7 + 1);
    for (const qaCase of cases) {
      expect({id: qaCase.id, issues: qaCase.issues}).toEqual({
        id: qaCase.id,
        issues: [],
      });
    }
  });

  test('cleaning drops internal strings and neutralizes mentions', () => {
    expect(
      cleanEmbedText(
        '避難指示です。badges=避難指示 source=x。確認してください。',
      ),
    ).toBe('避難指示です。確認してください。');
    expect(cleanEmbedText('@everyone <@123>')).not.toContain('@everyone');
    expect(truncateEmbedText('あ'.repeat(300), 256).length).toBeLessThanOrEqual(
      256,
    );
  });

  test('limits cover fields, footer, and total', () => {
    const embed = enforceEmbedLimits({
      title: '題'.repeat(300),
      description: '説'.repeat(5000),
      color: 0,
      fields: Array.from({length: 30}, (_, i) => ({
        name: `項目${i}`.repeat(100),
        value: '値'.repeat(2000),
        inline: true,
      })),
      footer: {text: '脚'.repeat(3000)},
    });
    expect(
      checkEmbed({
        ...embed,
        footer: {text: '出典 非公式'},
      }).filter(
        issue => issue.includes('too long') || issue.includes('too many'),
      ),
    ).toEqual([]);
  });

  test('quake embed carries intensity, tsunami, and image reference', () => {
    const event: AtlasEvent = {
      id: 'e1',
      fingerprint: 'f',
      contentHash: 'h',
      sourceId: 'p2p',
      externalId: null,
      kind: 'quake',
      title: '地震情報 群馬県南部 M5.4',
      body: '震源地は群馬県南部です。badges=x。津波の心配はありません。',
      region: '群馬県南部',
      severity: 'high',
      state: 'active',
      status: 'active',
      magnitude: 5.4,
      depthKm: 40,
      latitude: 36.42,
      longitude: 139.06,
      occurredAt: '2099-01-01T10:00:00+09:00',
      expiresAt: null,
      firstSeenAt: '2099-01-01T10:03:00+09:00',
      lastSeenAt: '2099-01-01T10:03:00+09:00',
      metadata: {
        maxScale: 50,
        tsunamiStatus: 'none',
        reviewStatus: 'preliminary',
        intensityPoints: [
          {pref: '群馬県', addr: '前橋市', scale: 50, isArea: false},
          {pref: '栃木県', addr: '足利市', scale: 40, isArea: false},
        ],
      },
    };
    const embed = buildAlertEmbed(
      event,
      () => ({
        displayName: 'P2P地震情報',
        attribution: '出典: 気象庁（再配信: P2P地震情報）',
      }),
      {transition: 'updated', imageFilename: 'atlas-quake.png'},
    );
    expect(embed.title).toContain('続報');
    expect(embed.image?.url).toBe('attachment://atlas-quake.png');
    expect(embed.fields?.map(f => f.name)).toContain('各地の最大震度');
    expect(embed.fields?.find(f => f.name === '津波')?.value).toBe('心配なし');
    expect(embed.description).not.toContain('badges');
    expect(embed.footer?.text).toContain('速報値');
    expect(checkEmbed(embed)).toEqual([]);
    const stripped = JSON.parse(
      replaceEmbedImage(JSON.stringify({embeds: [embed]}), null),
    );
    expect(stripped.embeds[0].image).toBeUndefined();
  });
});
