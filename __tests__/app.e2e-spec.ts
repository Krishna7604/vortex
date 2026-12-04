// Health, client API keys (database-backed, scoped), admin auth, errors.
// Requires: docker compose up -d postgres && npm run db:migrate
import { bootApp } from './support/boot.js';

let t: Awaited<ReturnType<typeof bootApp>>;
beforeAll(async () => {
  t = await bootApp();
});
afterAll(async () => {
  await t?.cleanup();
});

describe('GET /v1/health', () => {
  it('is public and reports the database up', async () => {
    const res = await t.http().get('/v1/health').expect(200);
    expect(res.body).toMatchObject({ status: 'ok', db: 'up', version: '0.0.1' });
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});

describe('client keys', () => {
  it('401 without or with an unknown key', async () => {
    const res = await t.http().get('/v1/whoami').expect(401);
    expect(res.body).toEqual({ statusCode: 401, error: 'UNAUTHORIZED', message: 'Missing Bearer API key' });
    await t.http().get('/v1/whoami').set('Authorization', 'Bearer vx_nope_nope').expect(401);
  });

  it('issued keys identify the client, its scopes and the key prefix (never the key)', async () => {
    const c = await t.makeClient('e2eapp', [['run'], ['run', 'manage']]);
    expect(c.keys[0]).toMatch(/^vx_[0-9a-f]{10}_[A-Za-z0-9_-]{43}$/);
    const run = await t.http().get('/v1/whoami').set(c.auth(0)).expect(200);
    expect(run.body).toMatchObject({ client: c.key, scopes: ['run'] });
    expect(c.keys[0]).toContain(run.body.keyPrefix);
    const both = await t.http().get('/v1/whoami').set(c.auth(1)).expect(200);
    expect(both.body.scopes).toEqual(['run', 'manage']);
    const view = await t.http().get(`/v1/admin/clients/${c.key}`).set(t.asAdmin).expect(200);
    expect(view.body.keys).toHaveLength(2);
    expect(JSON.stringify(view.body)).not.toContain(c.keys[0]);
  });

  it('scopes are enforced (run-only key cannot manage the registry)', async () => {
    const c = await t.makeClient('e2escope', [['run']]);
    const res = await t.http().get('/v1/registry/providers').set(c.auth()).expect(403);
    expect(res.body.error).toBe('SCOPE_REQUIRED');
  });

  it('a revoked key stops working immediately', async () => {
    const c = await t.makeClient('e2erevoke');
    await t.http().get('/v1/whoami').set(c.auth()).expect(200); // now cached
    const prefix = c.keys[0].split('_')[1];
    await t.http().delete(`/v1/admin/keys/${prefix}`).set(t.asAdmin).expect(204);
    await t.http().get('/v1/whoami').set(c.auth()).expect(401);
  });

  it('a suspended client gets 403 immediately, and works again when reactivated', async () => {
    const c = await t.makeClient('e2esusp');
    await t.http().get('/v1/whoami').set(c.auth()).expect(200);
    await t.http().put(`/v1/admin/clients/${c.key}`).set(t.asAdmin).send({ name: 'x', status: 'SUSPENDED' }).expect(200);
    expect((await t.http().get('/v1/whoami').set(c.auth()).expect(403)).body.error).toBe('CLIENT_SUSPENDED');
    await t.http().put(`/v1/admin/clients/${c.key}`).set(t.asAdmin).send({ name: 'x', status: 'ACTIVE' }).expect(200);
    await t.http().get('/v1/whoami').set(c.auth()).expect(200);
  });

  it('client key rules: no "-", not reserved', async () => {
    const bad = await t.http().put('/v1/admin/clients/has-dash').set(t.asAdmin).send({ name: 'x' }).expect(422);
    expect(bad.body.message.join()).toMatch(/no "-"/);
    await t.http().put('/v1/admin/clients/platform').set(t.asAdmin).send({ name: 'x' }).expect(422);
  });

  it('client keys never pass the admin guard, and the admin key is not a client key', async () => {
    const c = await t.makeClient('e2esep');
    await t.http().get('/v1/admin/whoami').set(c.auth()).expect(401);
    await t.http().get('/v1/whoami').set(t.asAdmin).expect(401);
    expect((await t.http().get('/v1/admin/whoami').set(t.asAdmin).expect(200)).body).toEqual({ role: 'admin' });
  });
});

describe('errors and routing', () => {
  it('unknown routes return the standard error shape', async () => {
    const res = await t.http().get('/v1/nope').expect(404);
    expect(res.body).toMatchObject({ statusCode: 404, error: 'NOT_FOUND' });
  });

  it('routes live under /v1 only', async () => {
    await t.http().get('/health').expect(404);
  });
});

describe('database schema', () => {
  it('every table is reachable through the query builder', async () => {
    const s = t.schema;
    for (const table of [s.clients, s.clientApiKeys, s.secrets, s.toolProviders, s.tools, s.agents, s.agentInputs, s.agentTools, s.agentRevisions, s.agentRuns, s.agentRunSteps]) {
      await expect(t.db.$count(table)).resolves.toBeGreaterThanOrEqual(0);
    }
  });
});
