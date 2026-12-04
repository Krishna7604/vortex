import { ApiKeysService } from '../services/api-keys.service.js';
import { hashKey } from '../../../common/auth/key-hash.js';

function setup() {
  const rows = new Map<string, unknown>();
  const repo = {
    insertKey: vi.fn(async (v: { hash: string; prefix: string; scopes: string[]; expiresAt: Date | null }) => {
      const row = { id: rows.size + 1, ...v, revokedAt: null, lastUsedAt: null, client: { id: 7, key: 'acme', status: 'ACTIVE' } };
      rows.set(v.hash, row);
      return row;
    }),
    findKeyByHash: vi.fn(async (h: string) => rows.get(h)),
    findKeyByPrefix: vi.fn(async (p: string) => [...rows.values()].find((r) => (r as { prefix: string }).prefix === p)),
    revokeKey: vi.fn(async () => undefined),
    touchKey: vi.fn(async () => undefined),
  };
  return { svc: new ApiKeysService(repo as never), repo };
}

describe('ApiKeysService', () => {
  it('issues vx_<prefix>_<secret> keys and stores only the hash', async () => {
    const { svc, repo } = setup();
    const issued = await svc.issue(7, ['run', 'run', 'manage']);
    expect(issued.key).toMatch(/^vx_[0-9a-f]{10}_[A-Za-z0-9_-]{43}$/);
    expect(issued.key.split('_')[1]).toBe(issued.prefix);
    expect(issued.scopes).toEqual(['run', 'manage']);
    const stored = repo.insertKey.mock.calls[0][0];
    expect(stored.hash).toBe(hashKey(issued.key));
    expect(JSON.stringify(stored)).not.toContain(issued.key);
  });

  it('caches resolutions (hits and misses)', async () => {
    const { svc, repo } = setup();
    const { key } = await svc.issue(7, ['run']);
    await svc.resolve(key);
    await svc.resolve(key);
    await svc.resolve('vx_unknown');
    await svc.resolve('vx_unknown');
    expect(repo.findKeyByHash).toHaveBeenCalledTimes(2);
  });

  it('revoke evicts the cached key immediately', async () => {
    const { svc, repo } = setup();
    const issued = await svc.issue(7, ['run']);
    await svc.resolve(issued.key);
    await svc.revoke(issued.prefix);
    await svc.resolve(issued.key);
    expect(repo.findKeyByHash).toHaveBeenCalledTimes(2);
  });

  it('throttles last_used_at writes', async () => {
    const { svc, repo } = setup();
    const { key } = await svc.issue(7, ['run']);
    const resolved = (await svc.resolve(key))!;
    svc.touch(resolved);
    svc.touch(resolved);
    expect(repo.touchKey).toHaveBeenCalledTimes(1);
  });
});
