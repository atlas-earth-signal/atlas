import {describe, test} from 'node:test';
import {expect} from 'expect';
import {
  counterRows,
  decisionsPath,
  dryRunLabel,
  pageLabel,
  relativeWindow,
  type DeliveryDecisionDto,
} from './delivery.ts';

describe('delivery view helpers', () => {
  test('decisionsPath encodes filters and paging', () => {
    expect(
      decisionsPath({decision: '', source: '', limit: 50, offset: 0}),
    ).toBe('/api/v1/delivery-decisions?limit=50');
    expect(
      decisionsPath({
        decision: 'carried',
        source: 'mlit-road',
        limit: 100,
        offset: 200,
      }),
    ).toBe(
      '/api/v1/delivery-decisions?decision=carried&source=mlit-road&limit=100&offset=200',
    );
  });

  test('counterRows zero-fills all decision kinds in stable order', () => {
    const rows = counterRows({immediate: 3, digested: 1});
    expect(rows).toHaveLength(14);
    expect(rows[0]).toEqual({kind: 'immediate', label: '即時配信', count: 3});
    expect(rows.find(r => r.kind === 'offset')?.count).toBe(0);
    expect(rows.find(r => r.kind === 'below-threshold')?.label).toBe(
      '閾値未満',
    );
    expect(rows.find(r => r.kind === 'duplicate-suppressed')?.label).toBe(
      '経路横断の重複で抑制',
    );
  });

  test('relativeWindow labels future and past window ends', () => {
    const now = new Date('2026-12-12T05:00:00Z');
    expect(relativeWindow('2026-12-12T05:00:42Z', now)).toBe('あと42秒');
    expect(relativeWindow('2026-12-12T05:05:00Z', now)).toBe('あと5分');
    expect(relativeWindow('2026-12-12T04:57:00Z', now)).toBe('3分前に終了');
  });

  test('dryRunLabel distinguishes dry-run, sent, and no job', () => {
    const base = {dryRun: null, jobStatus: null} as DeliveryDecisionDto;
    expect(dryRunLabel({...base, dryRun: true, jobStatus: 'dry-run'})).toBe(
      '試行（未送信）',
    );
    expect(dryRunLabel({...base, dryRun: false, jobStatus: 'sent'})).toBe(
      '送信済み',
    );
    expect(dryRunLabel(base)).toBe('—');
  });

  test('pageLabel formats ranges', () => {
    expect(pageLabel(1276, 50, 0, 50)).toBe('1–50 / 1,276件');
    expect(pageLabel(1276, 50, 1250, 26)).toBe('1,251–1,276 / 1,276件');
    expect(pageLabel(0, 50, 0, 0)).toBe('0件');
  });
});
