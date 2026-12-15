import {describe, test} from 'node:test';
import {expect} from 'expect';
import {
  applyDecision,
  approvalActionPath,
  isActionable,
  pendingCount,
  type ApprovalItem,
} from './approvals.ts';

function item(partial: Partial<ApprovalItem>): ApprovalItem {
  return {
    id: 'a1',
    eventId: 'e1',
    sourceId: 'jma',
    kind: 'quake',
    severity: 'high',
    transition: 'new',
    status: 'pending',
    createdAt: '2026-12-12T00:00:00Z',
    event: {title: 't', region: null, occurredAt: null},
    ...partial,
  };
}

describe('approvals helpers', () => {
  test('approvalActionPath encodes the id', () => {
    expect(approvalActionPath('a/b c', 'approve')).toBe(
      '/api/v1/approvals/a%2Fb%20c/approve',
    );
    expect(approvalActionPath('a1', 'reject')).toBe(
      '/api/v1/approvals/a1/reject',
    );
  });

  test('isActionable only for undecided items', () => {
    expect(isActionable(item({status: 'pending'}))).toBe(true);
    expect(isActionable(item({status: 'approved'}))).toBe(false);
    expect(isActionable(item({status: 'rejected'}))).toBe(false);
    expect(isActionable(item({status: 'expired'}))).toBe(false);
  });

  test('applyDecision merges the updated item in place', () => {
    const items = [item({id: 'a1'}), item({id: 'a2'})];
    const next = applyDecision(
      items,
      item({id: 'a2', status: 'approved', event: null}),
    );
    expect(next[0]?.status).toBe('pending');
    expect(next[1]?.status).toBe('approved');
    // ------------------
    // 未知のidでは一覧を変更しない。
    // ------------------
    expect(applyDecision(items, item({id: 'zz'}))).toBe(items);
  });

  test('pendingCount counts actionable items', () => {
    expect(
      pendingCount([
        item({status: 'pending'}),
        item({status: 'approved'}),
        item({status: 'rejected'}),
        item({status: 'pending'}),
      ]),
    ).toBe(2);
  });
});
