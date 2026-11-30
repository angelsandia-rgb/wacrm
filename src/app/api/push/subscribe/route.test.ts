import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getCurrentAccount: vi.fn(),
  upsert: vi.fn(),
  del: vi.fn(),
  eq: vi.fn(),
  neq: vi.fn(),
}));

vi.mock('@/lib/auth/account', () => ({
  getCurrentAccount: mocks.getCurrentAccount,
  toErrorResponse: vi.fn(() => Response.json({ error: 'auth' }, { status: 401 })),
}));

vi.mock('@/lib/platform/admin-client', () => ({
  platformAdminClient: () => ({ from: () => ({ delete: mocks.del }) }),
}));

import { POST } from './route';

const sub = { endpoint: 'https://fcm.example/abc', keys: { p256dh: 'p', auth: 'a' } };

function post(body: unknown) {
  return new Request('http://localhost/api/push/subscribe', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.del.mockReturnValue({ eq: mocks.eq });
  mocks.eq.mockReturnValue({ neq: mocks.neq });
  mocks.neq.mockResolvedValue({ error: null });
  mocks.upsert.mockResolvedValue({ error: null });
  mocks.getCurrentAccount.mockResolvedValue({
    supabase: { from: () => ({ upsert: mocks.upsert }) },
    accountId: 'acc-1',
    userId: 'user-1',
  });
});

describe('POST /api/push/subscribe', () => {
  it('frees an endpoint another user registered on this device, then upserts it', async () => {
    const res = await POST(post(sub));

    expect(res.status).toBe(200);
    expect(mocks.eq).toHaveBeenCalledWith('endpoint', sub.endpoint);
    expect(mocks.neq).toHaveBeenCalledWith('user_id', 'user-1');
    expect(mocks.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: sub.endpoint, user_id: 'user-1', account_id: 'acc-1' }),
      { onConflict: 'endpoint' },
    );
  });

  it('touches nothing on an invalid body', async () => {
    const res = await POST(post({ endpoint: 'x' }));

    expect(res.status).toBe(400);
    expect(mocks.del).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('touches nothing when not signed in', async () => {
    mocks.getCurrentAccount.mockRejectedValue(new Error('no session'));

    const res = await POST(post(sub));

    expect(res.status).toBe(401);
    expect(mocks.del).not.toHaveBeenCalled();
  });
});
