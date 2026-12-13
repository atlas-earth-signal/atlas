import {describe, test} from 'node:test';
import {expect} from 'expect';
import {
  archivePath,
  hasActiveFilter,
  localToIso,
  type ArchiveFilter,
} from './archive.ts';

const base: ArchiveFilter = {
  from: '',
  to: '',
  source: '',
  kind: '',
  severity: '',
  status: '',
  q: '',
  limit: 50,
  offset: 0,
};

describe('archive helpers', () => {
  test('archivePath omits empty filters and encodes values', () => {
    expect(archivePath(base)).toBe('/api/v1/archive?limit=50');
    const path = archivePath({
      ...base,
      source: 'jma',
      kind: 'quake',
      severity: 'high',
      status: 'resolved',
      q: ' 宮城 沖 ',
      offset: 100,
    });
    expect(path).toContain('source=jma');
    expect(path).toContain('kind=quake');
    expect(path).toContain('severity=high');
    expect(path).toContain('status=resolved');
    expect(path).toContain(
      `q=${encodeURIComponent('宮城 沖').replace(/%20/g, '+')}`,
    );
    expect(path).toContain('offset=100');
  });

  test('archivePath converts datetime-local bounds to ISO', () => {
    const path = archivePath({
      ...base,
      from: '2026-12-01T00:00',
      to: '2026-12-12T23:59',
    });
    const params = new URLSearchParams(path.split('?')[1]);
    expect(params.get('from')).toBe(new Date('2026-12-01T00:00').toISOString());
    expect(params.get('to')).toBe(new Date('2026-12-12T23:59').toISOString());
  });

  test('localToIso tolerates empty and invalid input', () => {
    expect(localToIso('')).toBe('');
    expect(localToIso('not-a-date')).toBe('');
  });

  test('hasActiveFilter ignores paging only', () => {
    expect(hasActiveFilter(base)).toBe(false);
    expect(hasActiveFilter({...base, offset: 50})).toBe(false);
    expect(hasActiveFilter({...base, q: '  '})).toBe(false);
    expect(hasActiveFilter({...base, kind: 'quake'})).toBe(true);
  });
});
