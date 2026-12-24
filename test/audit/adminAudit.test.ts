import { describe, expect, it, vi } from 'vitest';

import { recordAdminAction } from '../../src/audit/adminAudit.js';

describe('recordAdminAction', () => {
  it('writes only the expected audit fields and never saves secrets', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'audit-1' });
    const writer = { adminAuditLog: { create } };

    await recordAdminAction(
      writer as unknown as Parameters<typeof recordAdminAction>[0],
      'GADMINADDRESS123',
      'VERIFY_NGO',
      'ngo-42',
      'Verified NGO registration after review',
    );

    expect(create).toHaveBeenCalledTimes(1);
    const payload = create.mock.calls[0]?.[0] as { data: Record<string, unknown> };
    expect(payload).toEqual({
      data: {
        adminAddress: 'GADMINADDRESS123',
        action: 'VERIFY_NGO',
        targetId: 'ngo-42',
        summary: 'Verified NGO registration after review',
      },
    });
    expect(Object.keys(payload.data).sort()).toEqual([
      'action',
      'adminAddress',
      'summary',
      'targetId',
    ]);
  });

  it('propagates persistence errors from the audit writer', async () => {
    const create = vi.fn().mockRejectedValue(new Error('db write failed'));
    const writer = { adminAuditLog: { create } };

    await expect(
      recordAdminAction(
        writer as unknown as Parameters<typeof recordAdminAction>[0],
        'GADMINADDRESS123',
        'REPLAY_DEAD_LETTER',
        'dl-1',
        'Replayed dead letter',
      ),
    ).rejects.toThrow('db write failed');
  });
});
