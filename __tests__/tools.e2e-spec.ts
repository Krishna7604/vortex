// Registry (clients' own namespace + admin), secrets, catalog, manifests, and
// every ToolExecutor outcome against a stub tool provider. The stub verifies
// signatures with its OWN implementation of docs/tool-contract.md.
// Requires: docker compose up -d postgres && npm run db:migrate
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { bootApp } from './support/boot.js';

const SECRET = randomBytes(40).toString('base64url');
const WRONG_SECRET = randomBytes(40).toString('base64url');
process.env.E2E_TOOL_SECRET = SECRET; // for the admin-only env: path

// ---------------------------------------------------------------- stub provider

interface Hit {
  path: string;
  callId: string;
  headers: IncomingMessage['headers'];
}
const hits: Hit[] = [];
let flakyCalls = 0;

function verify(req: IncomingMessage, body: Buffer): boolean {
  const h = req.headers;
  const canonical = ['v1', h['x-vortex-timestamp'], h['x-vortex-call-id'], h['x-vortex-client'], h['x-vortex-subject'], h['x-vortex-tool'], createHash('sha256').update(body).digest('hex')].join('\n');
  const expected = Buffer.from(`v1=${createHmac('sha256', SECRET).update(canonical).digest('hex')}`);
  const got = Buffer.from(String(h['x-vortex-signature'] ?? ''));
  const fresh = Math.abs(Date.now() / 1000 - Number(h['x-vortex-timestamp'])) <= 300;
  return fresh && got.length === expected.length && timingSafeEqual(got, expected);
}

function json(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
}

const stub: Server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    const path = (req.url ?? '').replace('/tools', '');
    hits.push({ path, callId: String(req.headers['x-vortex-call-id']), headers: req.headers });
    if (!verify(req, body)) return json(res, 401, { error: { code: 'SIGNATURE_INVALID', message: 'bad signature' } });
    const args = JSON.parse(body.toString() || '{}');
    switch (path) {
      case '/echo':
        return json(res, 200, { result: { echo: args, subject: req.headers['x-vortex-subject'] } });
      case '/flaky':
        return ++flakyCalls % 2 === 1 ? json(res, 503, { error: { code: 'BUSY', message: 'try again' } }) : json(res, 200, { result: { recovered: true } });
      case '/down':
        return json(res, 502, 'bad gateway');
      case '/slow':
        return void setTimeout(() => json(res, 200, { result: {} }), 1500);
      case '/notfound':
        return json(res, 404, { error: { code: 'NOT_FOUND', message: 'Thread not found' } });
      case '/badjson':
        return json(res, 200, 'not json');
      case '/noresult':
        return json(res, 200, { data: {} });
      case '/badresult':
        return json(res, 200, { result: { wrong: true } });
      case '/huge':
        return json(res, 200, { result: { blob: 'x'.repeat(1_200_000) } });
      default:
        return json(res, 404, { error: { code: 'NO_ROUTE', message: path } });
    }
  });
});

// ---------------------------------------------------------------- setup

let t: Awaited<ReturnType<typeof bootApp>>;
let stubUrl: string;
let owner: Awaited<ReturnType<Awaited<ReturnType<typeof bootApp>>['makeClient']>>;
let other: typeof owner;
let P: string; // owner's main provider (db: secret)
let P_WRONG: string; // same stub, wrong db: secret
let P_ENV: string; // admin-registered, env: secret

beforeAll(async () => {
  await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r));
  stubUrl = `http://127.0.0.1:${(stub.address() as AddressInfo).port}/tools`;
  t = await bootApp();
  owner = await t.makeClient('e2et');
  other = await t.makeClient('e2eo');
  P = owner.key;
  P_WRONG = `${owner.key}-wrong`;
  P_ENV = `${owner.key}-env`;
});

afterAll(async () => {
  await t?.cleanup();
  await new Promise<void>((r) => stub.close(() => r()));
});

const reg = (c: typeof owner) => ({
  put: (path: string, body: object) => t.http().put(`/v1/registry/${path}`).set(c.auth()).send(body),
  get: (path: string) => t.http().get(`/v1/registry/${path}`).set(c.auth()),
});
const testCall = (key: string, args: object, client = owner.key, subject = 'user:42') =>
  t.http().post(`/v1/admin/tools/${key}/test-call`).set(t.asAdmin).send({ client, subject, args });

const anyObject = { type: 'object' };
const tool = (provider: string, path: string, extra: object = {}) => ({
  provider,
  path,
  description: `Stub tool ${path} for e2e tests.`,
  argsSchema: anyObject,
  resultSchema: anyObject,
  ...extra,
});

// ---------------------------------------------------------------- secrets

describe('secrets (client self-service)', () => {
  it('stores secrets write-only', async () => {
    const res = await reg(owner).put('secrets/signing', { value: SECRET }).expect(200);
    expect(res.body.name).toBe('signing');
    expect(JSON.stringify(res.body)).not.toContain(SECRET);
    await reg(owner).put('secrets/wrong', { value: WRONG_SECRET }).expect(200);
    const list = await reg(owner).get('secrets').expect(200);
    expect(list.body.map((s: { name: string }) => s.name)).toEqual(['signing', 'wrong']);
    expect(JSON.stringify(list.body)).not.toContain(SECRET);
  });

  it('rejects short secrets', async () => {
    await reg(owner).put('secrets/short', { value: 'too-short' }).expect(422);
  });

  it('stores ciphertext, not the value', async () => {
    const row = await t.db.query.secrets.findFirst({ where: eq(t.schema.secrets.name, 'signing') });
    expect(row!.ciphertext).not.toContain(SECRET);
    expect(Buffer.from(row!.ciphertext, 'base64').toString('utf8')).not.toContain(SECRET);
  });
});

// ---------------------------------------------------------------- providers

describe('providers', () => {
  it('lists every problem at once (422)', async () => {
    const res = await reg(owner).put(`providers/${P}`, { kind: 'mcp', baseUrl: 'ftp://u:p@h/x?y=1', secretRef: 'env:E2E_TOOL_SECRET' }).expect(422);
    expect(res.body.message).toEqual(
      expect.arrayContaining([
        'kind: "mcp" has no adapter yet (supported: http)',
        'baseUrl: must be http or https',
        'baseUrl: must not contain credentials',
        'baseUrl: must not contain a query or fragment',
        expect.stringContaining('"env:" references are reserved for the platform admin'),
      ]),
    );
  });

  it("can't reference a secret it doesn't have", async () => {
    const res = await reg(owner).put(`providers/${P}`, { baseUrl: stubUrl, secretRef: 'db:nope' }).expect(422);
    expect(res.body.message).toContain(`secretRef: client "${owner.key}" has no secret "nope"`);
  });

  it("can't register outside its namespace", async () => {
    const res = await reg(other).put(`providers/${owner.key}-x`, { baseUrl: stubUrl, secretRef: 'db:signing' }).expect(403);
    expect(res.body.error).toBe('NAMESPACE_FORBIDDEN');
  });

  it('registers providers in its namespace; never returns secrets', async () => {
    const res = await reg(owner).put(`providers/${P}`, { baseUrl: `${stubUrl}/`, secretRef: 'db:signing', timeoutMs: 400 }).expect(200);
    expect(res.body).toMatchObject({ key: P, owner: owner.key, kind: 'http', baseUrl: stubUrl, secretRef: 'db:signing', secretAvailable: true });
    expect(JSON.stringify(res.body)).not.toContain(SECRET);
    await reg(owner).put(`providers/${P_WRONG}`, { baseUrl: stubUrl, secretRef: 'db:wrong' }).expect(200);
  });

  it('admin can register for a client, including env: secrets', async () => {
    const mismatch = await t.http().put(`/v1/admin/providers/${P_ENV}`).set(t.asAdmin).send({ owner: other.key, baseUrl: stubUrl, secretRef: 'env:E2E_TOOL_SECRET' }).expect(422);
    expect(mismatch.body.message[0]).toMatch(/belongs to namespace/);
    const res = await t.http().put(`/v1/admin/providers/${P_ENV}`).set(t.asAdmin).send({ owner: owner.key, baseUrl: stubUrl, secretRef: 'env:E2E_TOOL_SECRET' }).expect(200);
    expect(res.body).toMatchObject({ owner: owner.key, secretAvailable: true });
  });

  it("other clients can't see it", async () => {
    await reg(other).get(`providers/${P}`).expect(404);
    expect((await reg(other).get('providers').expect(200)).body).toEqual([]);
  });
});

// ---------------------------------------------------------------- tools

describe('tools', () => {
  it('registers tools through the client registry', async () => {
    await reg(owner).put(`tools/${P}.echo`, tool(P, '/echo', {
      argsSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'], additionalProperties: false },
      resultSchema: { type: 'object', required: ['echo'] },
    })).expect(200);
    for (const name of ['flaky', 'down', 'slow', 'notfound', 'badjson', 'noresult', 'huge']) {
      await reg(owner).put(`tools/${P}.${name}`, tool(P, `/${name}`)).expect(200);
    }
    const bad = await reg(owner).put(`tools/${P}.badresult`, tool(P, '/badresult', { resultSchema: { type: 'object', required: ['name'] }, scope: 'service' })).expect(200);
    expect(bad.body.scope).toBe('service');
    await reg(owner).put(`tools/${P_WRONG}.echo`, tool(P_WRONG, '/echo')).expect(200);
    await t.http().put(`/v1/admin/tools/${P_ENV}.echo`).set(t.asAdmin).send(tool(P_ENV, '/echo')).expect(200);
    expect((await reg(owner).get(`tools?provider=${P}`).expect(200)).body).toHaveLength(9);
  });

  it('enforces tool rules (422, all problems)', async () => {
    const res = await reg(owner).put(`tools/${P}.bad`, tool(P, 'no-slash', {
      argsSchema: { type: 'object', properties: { userId: { type: 'string' } } },
      resultSchema: { type: 'object', requried: [] },
    })).expect(422);
    expect(res.body.message).toEqual(expect.arrayContaining([
      'path: must start with "/" and contain only URL-safe characters',
      'argsSchema: property "userId" looks like a user identity; tools get the user from X-Vortex-Subject',
    ]));
    expect(res.body.message.join()).toMatch(/resultSchema: .*requried/);
  });

  it("another client can't add tools to it (looks missing)", async () => {
    const res = await reg(other).put(`tools/${P}.sneaky`, tool(P, '/echo')).expect(422);
    expect(res.body.message).toEqual([`provider: no provider "${P}"`]);
  });
});

describe('catalog', () => {
  it('lists exactly what the client may use, with schemas', async () => {
    const mine = await t.http().get('/v1/catalog').set(owner.auth()).expect(200);
    expect(mine.body.client).toBe(owner.key);
    expect(mine.body.tools).toHaveLength(11);
    expect(mine.body.tools.find((x: { key: string }) => x.key === `${P}.echo`).argsSchema.required).toEqual(['q']);
    expect((await t.http().get('/v1/catalog').set(other.auth()).expect(200)).body.tools).toEqual([]);
  });
});

// ---------------------------------------------------------------- executor

describe('tool calls', () => {
  it('db: secret: signs, sends client/subject/tool headers, returns the validated result', async () => {
    const res = await testCall(`${P}.echo`, { q: 'hello' }).expect(200);
    expect(res.body).toMatchObject({ ok: true, attempts: 1, result: { echo: { q: 'hello' }, subject: 'user:42' } });
    const hit = hits.at(-1)!;
    expect(hit.headers['x-vortex-client']).toBe(owner.key);
    expect(hit.headers['x-vortex-tool']).toBe(`${P}.echo`);
  });

  it('env: secret (admin-registered provider) works too', async () => {
    expect((await testCall(`${P_ENV}.echo`, {})).body).toMatchObject({ ok: true });
  });

  it('ARGS_INVALID never reaches the provider', async () => {
    const before = hits.length;
    expect((await testCall(`${P}.echo`, { q: 1 })).body).toMatchObject({ ok: false, origin: 'vortex', code: 'ARGS_INVALID', attempts: 0 });
    expect(hits.length).toBe(before);
  });

  it('retries a 5xx once with the same call id; gives up after two', async () => {
    const before = hits.length;
    expect((await testCall(`${P}.flaky`, {})).body).toMatchObject({ ok: true, attempts: 2 });
    const [a, b] = hits.slice(before);
    expect(a.callId).toBe(b.callId);
    expect((await testCall(`${P}.down`, {})).body).toMatchObject({ ok: false, code: 'UPSTREAM_ERROR', status: 502, attempts: 2 });
  });

  it('times out (and retries once)', async () => {
    expect((await testCall(`${P}.slow`, {})).body).toMatchObject({ ok: false, code: 'TIMEOUT', attempts: 2 });
  });

  it('passes provider 4xx codes through without retrying', async () => {
    expect((await testCall(`${P}.notfound`, {})).body).toMatchObject({ ok: false, origin: 'provider', code: 'NOT_FOUND', status: 404, attempts: 1 });
  });

  it.each([
    ['badjson', 'BAD_RESPONSE'],
    ['noresult', 'BAD_RESPONSE'],
    ['badresult', 'RESULT_INVALID'],
    ['huge', 'RESPONSE_TOO_LARGE'],
  ])('%s → %s', async (name, code) => {
    expect((await testCall(`${P}.${name}`, {})).body).toMatchObject({ ok: false, origin: 'vortex', code });
  });

  it('a wrong secret is rejected by the provider', async () => {
    expect((await testCall(`${P_WRONG}.echo`, {})).body).toMatchObject({ ok: false, origin: 'provider', code: 'SIGNATURE_INVALID', status: 401 });
  });

  it("refuses another client's tool (TOOL_FORBIDDEN) without calling it", async () => {
    const before = hits.length;
    expect((await testCall(`${P}.echo`, { q: 'x' }, other.key)).body).toMatchObject({ ok: false, code: 'TOOL_FORBIDDEN' });
    expect(hits.length).toBe(before);
  });

  it('TOOL_DISABLED, TOOL_NOT_FOUND, PROVIDER_DISABLED', async () => {
    await reg(owner).put(`tools/${P}.huge`, tool(P, '/huge', { enabled: false })).expect(200);
    expect((await testCall(`${P}.huge`, {})).body.code).toBe('TOOL_DISABLED');
    expect((await testCall(`${P}.missing`, {})).body.code).toBe('TOOL_NOT_FOUND');
    await reg(owner).put(`providers/${P_WRONG}`, { baseUrl: stubUrl, secretRef: 'db:wrong', enabled: false }).expect(200);
    expect((await testCall(`${P_WRONG}.echo`, {})).body.code).toBe('PROVIDER_DISABLED');
  });

  it('SECRET_MISSING when the referenced secret is gone', async () => {
    await t.db.update(t.schema.toolProviders).set({ secretRef: 'db:never-stored' }).where(eq(t.schema.toolProviders.key, P_ENV));
    expect((await testCall(`${P_ENV}.echo`, {})).body).toMatchObject({ ok: false, code: 'SECRET_MISSING' });
  });

  it("a secret row copied to another owner can't be decrypted (bound to owner + name)", async () => {
    const src = await t.db.query.secrets.findFirst({ where: eq(t.schema.secrets.name, 'signing') });
    const otherRow = await t.db.query.clients.findFirst({ where: eq(t.schema.clients.key, other.key) });
    await t.db.insert(t.schema.secrets).values({ ownerClientId: otherRow!.id, name: 'signing', ciphertext: src!.ciphertext, iv: src!.iv, tag: src!.tag });
    await t.http().put(`/v1/admin/providers/${other.key}`).set(t.asAdmin).send({ owner: other.key, baseUrl: stubUrl, secretRef: 'env:E2E_TOOL_SECRET' }).expect(200);
    await t.db.update(t.schema.toolProviders).set({ secretRef: 'db:signing' }).where(eq(t.schema.toolProviders.key, other.key));
    await t.http().put(`/v1/admin/tools/${other.key}.echo`).set(t.asAdmin).send(tool(other.key, '/echo')).expect(200);
    expect((await testCall(`${other.key}.echo`, {}, other.key)).body).toMatchObject({ ok: false, code: 'SECRET_MISSING' });
  });
});

// ---------------------------------------------------------------- manifests

describe('manifest apply', () => {
  let mf: typeof owner;
  const manifest = (description = 'Echo tool for manifest tests.', withSecond = true) => ({
    version: 1,
    client: mf.key,
    providers: [
      {
        key: mf.key,
        baseUrl: stubUrl,
        secretRef: 'db:signing',
        tools: [
          { name: 'echo', path: '/echo', description, argsSchema: anyObject, resultSchema: anyObject },
          ...(withSecond ? [{ name: 'notfound', path: '/notfound', description: 'Always not found.', argsSchema: anyObject, resultSchema: anyObject }] : []),
        ],
      },
    ],
  });
  const apply = (body: object, plan = false) => t.http().put(`/v1/registry/apply${plan ? '?plan=1' : ''}`).set(mf.auth()).send(body);

  beforeAll(async () => {
    mf = await t.makeClient('e2emf');
    await reg(mf).put('secrets/signing', { value: SECRET }).expect(200);
  });

  it('plan shows the diff and writes nothing', async () => {
    const res = await apply(manifest(), true).expect(200);
    expect(res.body).toMatchObject({ plan: true, created: [`provider ${mf.key}`, `tool ${mf.key}.echo`, `tool ${mf.key}.notfound`], updated: [], unchanged: [] });
    await reg(mf).get(`providers/${mf.key}`).expect(404);
  });

  it('applies, is idempotent, and reports updates', async () => {
    expect((await apply(manifest()).expect(200)).body.created).toHaveLength(3);
    expect((await apply(manifest()).expect(200)).body).toMatchObject({ created: [], updated: [], unchanged: expect.arrayContaining([`tool ${mf.key}.echo`]) });
    expect((await apply(manifest('Changed description here.')).expect(200)).body.updated).toEqual([`tool ${mf.key}.echo`]);
    expect((await t.http().post(`/v1/admin/tools/${mf.key}.echo/test-call`).set(t.asAdmin).send({ client: mf.key, subject: 'user:1', args: {} })).body.ok).toBe(true);
  });

  it('never deletes: missing resources are only reported', async () => {
    const res = await apply(manifest('Changed description here.', false)).expect(200);
    expect(res.body.notInManifest).toEqual([`tool ${mf.key}.notfound`]);
    await reg(mf).get(`tools/${mf.key}.notfound`).expect(200);
  });

  it('validates everything first, with paths, and writes nothing on error', async () => {
    const bad = manifest();
    bad.providers[0].tools[0].argsSchema = { type: 'string' };
    (bad.providers as unknown[]).push({ key: `${other.key}`, baseUrl: stubUrl, secretRef: 'db:signing', tools: [] });
    const res = await apply(bad).expect(422);
    expect(res.body.message).toEqual(expect.arrayContaining([
      'providers[0].tools[0].argsSchema: top-level "type" must be "object" (LLM tool parameters are objects)',
      `providers[1].key: "${other.key}" is outside namespace "${mf.key}"`,
    ]));
  });

  it("a client can't apply another client's manifest; the admin can", async () => {
    expect((await apply({ ...manifest(), client: other.key }).expect(403)).body.error).toBe('NAMESPACE_FORBIDDEN');
    const res = await t.http().put('/v1/admin/apply?plan=1').set(t.asAdmin).send(manifest('Changed description here.', false)).expect(200);
    expect(res.body.unchanged).toHaveLength(2);
  });
});
