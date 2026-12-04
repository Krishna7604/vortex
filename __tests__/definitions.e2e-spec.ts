// S5 e2e: what a visual editor reads. The definition schema (any key), validate-without-saving,
// and the definition graph (own namespace; focus; admin view). Real app + local Postgres; no LLM
// or tool calls happen (a stub OpenAI key only makes a provider "configured" for save rules).
// Requires: docker compose up -d postgres && npm run db:migrate
import { randomBytes } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { bootApp } from './support/boot.js';

let t: Awaited<ReturnType<typeof bootApp>>;
type C = Awaited<ReturnType<typeof t.makeClient>>;
let app: C;
let other: C;

const labeler = (k: string) => ({
  description: 'Labels one mail thread with a single category.',
  instructions: 'Pick one label.',
  outputMode: 'JSON',
  outputSchema: { type: 'object', required: ['label'], properties: { label: { type: 'string' } } },
  fallbackOutput: { label: 'none' },
  inputs: [
    { name: 'threadId', source: 'USER', schema: { type: 'integer' } },
    { name: 'thread', source: 'TOOL', schema: { type: 'object' }, tool: `${k}.threads.get`, argsMapping: { threadId: { $from: 'input.threadId' } } },
  ],
});

beforeAll(async () => {
  process.env.LLM_PROVIDER = 'openai';
  process.env.LLM_FALLBACK_PROVIDERS = 'openai';
  process.env.OPENAI_API_KEY = 'stub-key';
  process.env.OPENAI_BASE_URL = 'http://127.0.0.1:9/v1';
  t = await bootApp();
  app = await t.makeClient('e2edef', [['run', 'manage'], ['run']]);
  other = await t.makeClient('e2edefother');
  const reg = (c: C, path: string, body: object) => t.http().put(`/v1/registry/${path}`).set(c.auth()).send(body).expect(200);
  for (const c of [app, other]) {
    await reg(c, 'secrets/signing', { value: randomBytes(40).toString('base64url') });
    await reg(c, `providers/${c.key}`, { baseUrl: 'http://127.0.0.1:9', secretRef: 'db:signing' });
    await reg(c, `tools/${c.key}.threads.get`, { provider: c.key, path: '/thread', description: 'Gets one mail thread.', argsSchema: { type: 'object', required: ['threadId'], properties: { threadId: { type: 'integer' } } }, resultSchema: { type: 'object' } });
    await reg(c, `agents/${c.key}.labeler`, labeler(c.key));
  }
  await reg(app, `tools/${app.key}.search`, {
    provider: app.key,
    path: '/search',
    description: 'Finds mail messages.',
    argsSchema: { type: 'object' },
    resultSchema: { type: 'object', properties: { messages: { type: 'array', items: { type: 'object', properties: { threadId: { type: 'integer' } } } } } },
  });
  await reg(app, `agents/${app.key}.chat`, {
    kind: 'CHAT',
    description: 'Chats with the user about their mailbox.',
    instructions: 'Help.',
    outputMode: 'TEXT',
    fallbackOutput: 'Sorry.',
    tools: [{ tool: `${app.key}.search`, exposeAs: 'search_mail', surface: { kind: 'mail.messages', idPath: '$.messages[*].threadId' } }],
    agents: [{ agent: `${app.key}.labeler`, exposeAs: 'label_thread' }],
  });
  await reg(app, `agents/${app.key}.unrelated`, { description: 'Says hello; uses nothing else at all.', instructions: 'Hi.', outputMode: 'TEXT', fallbackOutput: 'Hi.' });
});

afterAll(async () => {
  if (t) {
    const owners = await t.db.query.clients.findMany({ where: inArray(t.schema.clients.key, [app.key, other.key]) });
    const ids = owners.map((c) => c.id);
    if (ids.length) {
      const rows = await t.db.query.agents.findMany({ where: inArray(t.schema.agents.ownerClientId, ids) });
      if (rows.length) {
        await t.db.delete(t.schema.agentCalls).where(inArray(t.schema.agentCalls.agentId, rows.map((a) => a.id)));
        await t.db.delete(t.schema.agents).where(inArray(t.schema.agents.id, rows.map((a) => a.id)));
      }
    }
    await t.cleanup();
  }
});

describe('GET /v1/schema/agent-definition', () => {
  it('any key (run-only too) gets the schema, rules, defaults and what this Vortex offers', async () => {
    const res = await t.http().get('/v1/schema/agent-definition').set(app.auth(1)).expect(200);
    expect(res.body.version).toBe(1);
    expect(res.body.schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(res.body.schema.properties.kind.enum).toEqual(['TASK', 'CHAT']);
    expect(res.body.schema.properties.description.description).toMatch(/Calling agents read it/);
    expect(res.body.defaults.memory).toEqual({ maxTurns: 20, maxTokens: 12000, retentionDays: 30 });
    expect(res.body.maxAgentCallDepth).toBe(3);
    expect(res.body.providers.map((p: { name: string }) => p.name)).toContain('openai');
    expect(res.body.defaultChain[0]).toBe('openai');
    expect(res.body.chatAvailable).toBe(true);
    expect(JSON.stringify(res.body)).not.toContain('stub-key');
    await t.http().get('/v1/schema/agent-definition').expect(401);
    const admin = await t.http().get('/v1/admin/schema/agent-definition').set(t.asAdmin).expect(200);
    expect(admin.body.schema).toEqual(res.body.schema);
  });
});

describe('POST /v1/registry/agents/:key/validate', () => {
  it('a valid draft: the normalized document and what a save would do; nothing is written', async () => {
    const res = await t.http().post(`/v1/registry/agents/${app.key}.draft/validate`).set(app.auth()).send(labeler(app.key)).expect(200);
    expect(res.body).toMatchObject({ key: `${app.key}.draft`, valid: true, problems: [], outcome: 'created' });
    expect(res.body.document.limits.maxSteps).toBe(4);
    expect(res.body.document.inputs[1].trust).toBe('UNTRUSTED');
    await t.http().get(`/v1/registry/agents/${app.key}.draft`).set(app.auth()).expect(404);
    const same = await t.http().post(`/v1/registry/agents/${app.key}.labeler/validate`).set(app.auth()).send(labeler(app.key)).expect(200);
    expect(same.body.outcome).toBe('unchanged');
  });

  it('an invalid draft: 200 with every problem (the same ones a save reports)', async () => {
    const bad = { ...labeler(app.key), outputMode: 'TEXT', delivery: 'stream', instructions: 'Use {{input.thread}}.', agents: [{ agent: `${app.key}.chat`, exposeAs: 'chat' }] };
    const res = await t.http().post(`/v1/registry/agents/${app.key}.draft/validate`).set(app.auth()).send(bad).expect(200);
    expect(res.body.valid).toBe(false);
    const save = await t.http().put(`/v1/registry/agents/${app.key}.draft`).set(app.auth()).send(bad).expect(422);
    expect(res.body.problems).toEqual(save.body.message);
    expect(res.body.problems.join('\n')).toMatch(/outputSchema: not allowed when outputMode is TEXT[\s\S]*only TASK agents can be called[\s\S]*UNTRUSTED/);
  });

  it('shape errors are 400s; other namespaces 403; run-only keys 403', async () => {
    await t.http().post(`/v1/registry/agents/${app.key}.draft/validate`).set(app.auth()).send({ ...labeler(app.key), colour: 1 }).expect(400);
    await t.http().post(`/v1/registry/agents/${other.key}.draft/validate`).set(app.auth()).send(labeler(other.key)).expect(403);
    await t.http().post(`/v1/registry/agents/${app.key}.draft/validate`).set(app.auth(1)).send(labeler(app.key)).expect(403);
    const admin = await t.http().post(`/v1/admin/agents/${other.key}.draft/validate`).set(t.asAdmin).send(labeler(other.key)).expect(200);
    expect(admin.body.valid).toBe(true);
  });
});

describe('GET /v1/registry/graph', () => {
  it('the whole namespace: agents, inputs, tools, providers and typed edges; nothing of other clients', async () => {
    const res = await t.http().get('/v1/registry/graph').set(app.auth()).expect(200);
    const k = app.key;
    const ids = res.body.nodes.map((n: { id: string }) => n.id);
    expect(ids).toEqual(
      expect.arrayContaining([`agent:${k}.chat`, `agent:${k}.labeler`, `input:${k}.labeler#thread`, `tool:${k}.search`, `tool:${k}.threads.get`, `provider:${k}`]),
    );
    expect(ids.some((id: string) => id.includes(other.key))).toBe(false);
    const edge = (from: string, to: string) => res.body.edges.find((e: { from: string; to: string }) => e.from === from && e.to === to);
    expect(edge(`agent:${k}.chat`, `tool:${k}.search`)).toEqual({
      from: `agent:${k}.chat`,
      to: `tool:${k}.search`,
      type: 'uses_tool',
      exposeAs: 'search_mail',
      maxCalls: 3,
      surface: { kind: 'mail.messages', idPath: '$.messages[*].threadId' },
    });
    expect(edge(`agent:${k}.chat`, `agent:${k}.labeler`).type).toBe('calls_agent');
    expect(edge(`input:${k}.labeler#thread`, `tool:${k}.threads.get`).type).toBe('fetches');
    expect(edge(`input:${k}.labeler#thread`, `input:${k}.labeler#threadId`).type).toBe('depends_on');
    expect(res.body.warnings).toEqual([]);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain('signing'); // no secret refs
    expect(text).not.toContain('127.0.0.1'); // no URLs
    expect(text).not.toContain('Pick one label'); // no instructions
  });

  it('focus on a tool: the agents that break if it changes; a disabled tool shows up as a warning', async () => {
    const k = app.key;
    const res = await t.http().get(`/v1/registry/graph?tool=${k}.threads.get`).set(app.auth()).expect(200);
    expect(res.body.focus).toEqual({ node: `tool:${k}.threads.get`, affectedAgents: [`${k}.chat`, `${k}.labeler`] });
    expect(res.body.nodes.map((n: { id: string }) => n.id)).not.toContain(`agent:${k}.unrelated`);

    const tool = await t.http().get(`/v1/registry/tools/${k}.threads.get`).set(app.auth()).expect(200);
    const { key: _k, owner: _o, createdAt: _c, updatedAt: _u, ...body } = tool.body;
    await t.http().put(`/v1/registry/tools/${k}.threads.get`).set(app.auth()).send({ ...body, enabled: false }).expect(200);
    const broken = await t.http().get(`/v1/registry/graph?agent=${k}.labeler`).set(app.auth()).expect(200);
    expect(broken.body.focus.affectedAgents).toEqual([`${k}.chat`]);
    expect(broken.body.warnings).toEqual([{ node: `input:${k}.labeler#thread`, message: `fetches tool "${k}.threads.get" is disabled` }]);
    await t.http().put(`/v1/registry/tools/${k}.threads.get`).set(app.auth()).send({ ...body, enabled: true }).expect(200);
  });

  it('unknown or other clients’ focus → 404; run-only key → 403; admin sees every client or one', async () => {
    await t.http().get(`/v1/registry/graph?agent=${app.key}.nope`).set(app.auth()).expect(404);
    await t.http().get(`/v1/registry/graph?agent=${other.key}.labeler`).set(app.auth()).expect(404);
    await t.http().get('/v1/registry/graph').set(app.auth(1)).expect(403);
    const one = await t.http().get(`/v1/admin/graph?client=${other.key}`).set(t.asAdmin).expect(200);
    expect(one.body.nodes.every((n: { id: string }) => n.id.includes(other.key))).toBe(true);
    const all = await t.http().get('/v1/admin/graph').set(t.asAdmin).expect(200);
    const ids = all.body.nodes.map((n: { id: string }) => n.id);
    expect(ids).toEqual(expect.arrayContaining([`agent:${app.key}.chat`, `agent:${other.key}.labeler`]));
    await t.http().get('/v1/admin/graph?client=nosuchclient').set(t.asAdmin).expect(404);
  });
});
