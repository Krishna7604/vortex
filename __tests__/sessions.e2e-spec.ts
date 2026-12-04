// S3 e2e: CHAT agents and sessions. Real app + local Postgres, a stub OpenAI-compatible LLM
// (behavior from "SCENARIO=<name>" in the system prompt; records what it was sent) and a stub
// tool provider. Covers: kinds, session APIs, the encrypted transcript (tool calls, agent calls
// and each called agent's response), memory replay, the turn lock, cancellation, failures,
// retention purge and deletion; S4 artifacts (surfaced tool/agent results). Also: plain JSON runs
// cancel when the caller disconnects.
// Requires: docker compose up -d postgres && npm run db:migrate
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { and, eq, inArray } from 'drizzle-orm';
import { bootApp } from './support/boot.js';
import { SessionPurgeService } from '../src/modules/sessions/services/session-purge.service.js';

// ---------------------------------------------------------------- stub servers

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((r) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => r(Buffer.concat(chunks)));
  });
}
function json(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
}

const tools: Server = createServer(async (req, res) => {
  const args = JSON.parse((await readBody(req)).toString() || '{}');
  if (req.url?.endsWith('/search')) {
    return json(res, 200, { result: { messages: [{ threadId: 211, subject: 'Contract' }, { threadId: 218, subject: 'Q3 invoice' }, { threadId: 211, subject: 'Contract (2)' }] } });
  }
  return json(res, 200, { result: { found: [`thread about ${args.q ?? '?'}`] } });
});

type Msg = { role: string; content: string | null; tool_calls?: unknown[] };
const llmCalls: { scenario: string; messages: Msg[] }[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const llm: Server = createServer(async (req, res) => {
  const body = JSON.parse((await readBody(req)).toString()) as { messages: Msg[]; stream?: boolean };
  const scenario = /SCENARIO=(\w+)/.exec(body.messages[0]?.content ?? '')?.[1] ?? 'chat';
  llmCalls.push({ scenario, messages: body.messages });
  const lastUser = body.messages.map((m) => m.role).lastIndexOf('user');
  const question = body.messages[lastUser]?.content ?? '';
  const users = body.messages.filter((m) => m.role === 'user').length;
  const resultsNow = body.messages.slice(lastUser + 1).filter((m) => m.role === 'tool');
  const earlierResults = body.messages.slice(0, lastUser).filter((m) => m.role === 'tool').length;
  const calls = [
    { id: `call_${users}_0`, name: 'summarize', arguments: '{"threadId":7}' },
    { id: `call_${users}_1`, name: 'echo_it', arguments: '{"q":"ravi"}' },
  ];
  const toolsAnswer = () => `Found: ${resultsNow.map((m) => m.content).join(' | ')}; earlier results: ${earlierResults}`;
  // chatcards: one round calling a surfaced tool and a surfaced JSON agent, then a one-line answer.
  const cardCalls = [
    { id: `cards_${users}_0`, name: 'find_messages', arguments: '{"from":"ravi"}' },
    { id: `cards_${users}_1`, name: 'draft_reply', arguments: '{"threadId":218}' },
  ];
  const cardsAnswer = () => `Here they are (${resultsNow.length} results; earlier results: ${earlierResults}).`;

  if (body.stream) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (o: object) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    const text = (t: string) => send({ model: 'stub-model', choices: [{ delta: { content: t } }] });
    const end = () => {
      send({ model: 'stub-model', choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } });
      res.write('data: [DONE]\n\n');
      res.end();
    };
    if (scenario === 'chattools' && resultsNow.length === 0) {
      text('Let me look. ');
      calls.forEach((c, index) => send({ model: 'stub-model', choices: [{ delta: { tool_calls: [{ index, id: c.id, function: { name: c.name, arguments: c.arguments } }] } }] }));
      return end();
    }
    if (scenario === 'chattools') {
      text(toolsAnswer());
      return end();
    }
    if (scenario === 'chatcards' && resultsNow.length === 0) {
      cardCalls.forEach((c, index) => send({ model: 'stub-model', choices: [{ delta: { tool_calls: [{ index, id: c.id, function: { name: c.name, arguments: c.arguments } }] } }] }));
      return end();
    }
    if (scenario === 'chatcards') {
      text(cardsAnswer());
      return end();
    }
    if (scenario === 'chatslow') {
      text('Thinking ');
      await sleep(1500);
      text('done.');
      return end();
    }
    text('You said: ');
    text(`"${question}" (user messages: ${users})`);
    return end();
  }

  const answer = (content: string) =>
    json(res, 200, { model: 'stub-model', choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
  switch (scenario) {
    case 'text':
      return answer('  A short summary.  ');
    case 'draftjson':
      return answer('{"draftId":"d-1","body":"Thanks, Ravi!"}');
    case 'chatcards':
      if (resultsNow.length) return answer(cardsAnswer());
      return json(res, 200, {
        model: 'stub-model',
        choices: [{ message: { content: null, tool_calls: cardCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } })) } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      });
    case 'chatfail':
      return json(res, 500, { error: 'boom' });
    case 'chatslow':
    case 'slowjson':
      await sleep(1500);
      if (res.socket?.destroyed) return; // the caller (Vortex) gave up: cancelled
      return answer('late');
    default:
      return answer(`You said: "${question}" (user messages: ${users})`);
  }
});

// ---------------------------------------------------------------- setup

let t: Awaited<ReturnType<typeof bootApp>>;
type C = Awaited<ReturnType<typeof t.makeClient>>;
let app: C;
let other: C;
let base: string;

beforeAll(async () => {
  await new Promise<void>((r) => tools.listen(0, '127.0.0.1', r));
  await new Promise<void>((r) => llm.listen(0, '127.0.0.1', r));
  process.env.LLM_PROVIDER = 'openai';
  process.env.LLM_FALLBACK_PROVIDERS = 'openai';
  process.env.OPENAI_API_KEY = 'stub-key';
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${(llm.address() as AddressInfo).port}/v1`;
  t = await bootApp();
  app = await t.makeClient('e2esess');
  other = await t.makeClient('e2esessother');

  const server = t.app.getHttpServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const reg = (path: string, body: object) => t.http().put(`/v1/registry/${path}`).set(app.auth()).send(body).expect(200);
  await reg('secrets/signing', { value: randomBytes(40).toString('base64url') });
  await reg(`providers/${app.key}`, { baseUrl: `http://127.0.0.1:${(tools.address() as AddressInfo).port}`, secretRef: 'db:signing', timeoutMs: 2000 });
  await reg(`tools/${app.key}.echo`, { provider: app.key, path: '/echo', description: 'Finds mail threads about a topic.', argsSchema: { type: 'object' }, resultSchema: { type: 'object' } });
  await reg(`tools/${app.key}.search`, {
    provider: app.key,
    path: '/search',
    description: 'Finds mail messages from a sender.',
    argsSchema: { type: 'object' },
    resultSchema: {
      type: 'object',
      required: ['messages'],
      properties: { messages: { type: 'array', items: { type: 'object', properties: { threadId: { type: 'integer' }, subject: { type: 'string' } } } } },
    },
  });
  await reg(`agents/${app.key}.drafter`, {
    description: 'Drafts a reply to one mail thread.',
    instructions: 'SCENARIO=draftjson. Draft.',
    outputMode: 'JSON',
    outputSchema: { type: 'object', required: ['draftId', 'body'], properties: { draftId: { type: 'string' }, body: { type: 'string' } } },
    fallbackOutput: { draftId: '', body: '' },
    inputs: [{ name: 'threadId', source: 'USER', schema: { type: 'integer' } }],
  });

  await reg(`agents/${app.key}.sum`, {
    description: 'Summarizes one mail thread in a sentence.',
    instructions: 'SCENARIO=text. Summarize.',
    outputMode: 'TEXT',
    fallbackOutput: 'No summary.',
    inputs: [{ name: 'threadId', source: 'USER', schema: { type: 'integer' } }],
  });
  const chat = (name: string, scenario: string, over: Record<string, unknown> = {}) =>
    reg(`agents/${app.key}.${name}`, {
      kind: 'CHAT',
      description: 'Chats with the user about their mail (e2e).',
      instructions: `SCENARIO=${scenario}. Help the user.`,
      outputMode: 'TEXT',
      delivery: 'stream',
      fallbackOutput: 'Sorry, no answer right now.',
      limits: { timeoutMs: 10000 },
      ...over,
    });
  await chat('chat', 'chat');
  await chat('jsonchat', 'chat', { delivery: 'response' });
  await chat('tools', 'chattools', { tools: [{ tool: `${app.key}.echo`, exposeAs: 'echo_it' }], agents: [{ agent: `${app.key}.sum`, exposeAs: 'summarize' }] });
  const cards = {
    tools: [{ tool: `${app.key}.search`, exposeAs: 'find_messages', surface: { kind: 'mail.messages', idPath: '$.messages[*].threadId' } }],
    agents: [{ agent: `${app.key}.drafter`, exposeAs: 'draft_reply', surface: { kind: 'mail.draft', idPath: '$.draftId' } }],
  };
  await chat('cards', 'chatcards', cards);
  await chat('cardsjson', 'chatcards', { ...cards, delivery: 'response' });
  await chat('slow', 'chatslow');
  await chat('fail', 'chatfail', { delivery: 'response' });
  await chat('short', 'chat', { delivery: 'response', memory: { maxTurns: 2 } });
  await chat('withinput', 'chat', { delivery: 'response', inputs: [{ name: 'mailbox', source: 'USER', schema: { type: 'string' } }] });
  await reg(`agents/${app.key}.slowtask`, {
    description: 'A slow task agent used to test cancellation.',
    instructions: 'SCENARIO=slowjson. Answer.',
    outputMode: 'TEXT',
    fallbackOutput: 'No answer.',
    limits: { timeoutMs: 10000 },
  });
});

afterAll(async () => {
  if (t) {
    const owners = await t.db.query.clients.findMany({ where: inArray(t.schema.clients.key, [app.key, other.key]) });
    const ids = owners.map((c) => c.id);
    if (ids.length) {
      const agentRows = await t.db.query.agents.findMany({ where: inArray(t.schema.agents.ownerClientId, ids) });
      const agentIds = agentRows.map((a) => a.id);
      if (agentIds.length) {
        await t.db.delete(t.schema.sessions).where(inArray(t.schema.sessions.agentId, agentIds)); // cascades turns + events
        await t.db.delete(t.schema.agentRuns).where(inArray(t.schema.agentRuns.agentId, agentIds));
        await t.db.delete(t.schema.agentCalls).where(inArray(t.schema.agentCalls.agentId, agentIds));
        await t.db.delete(t.schema.agents).where(inArray(t.schema.agents.id, agentIds));
      }
    }
    await t.cleanup();
  }
  await new Promise<void>((r) => tools.close(() => r()));
  await new Promise<void>((r) => llm.close(() => r()));
});

// ---------------------------------------------------------------- helpers

const open = async (agent: string, c: C = app, subject = 'user:42') =>
  (await t.http().post('/v1/sessions').set(c.auth()).send({ agent: `${c.key}.${agent}`, subject }).expect(201)).body as { id: string };
const say = (id: string, content: string, extra: object = {}, c: C = app) => t.http().post(`/v1/sessions/${id}/messages`).set(c.auth()).send({ content, ...extra });
const transcript = async (id: string) => (await t.http().get(`/v1/sessions/${id}/events`).set(app.auth()).expect(200)).body;

/** Streams one message; returns the parsed events. */
async function stream(id: string, content: string, opts: { abortAfterFirstDelta?: boolean } = {}) {
  const ctrl = new AbortController();
  const res = await fetch(`${base}/v1/sessions/${id}/messages`, {
    method: 'POST',
    headers: { ...app.auth(), 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ content }),
    signal: ctrl.signal,
  });
  const events: { type: string; [k: string]: unknown }[] = [];
  if (!res.headers.get('content-type')?.includes('text/event-stream')) return { res, events, json: await res.json() };
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (line.startsWith('data: ')) events.push(JSON.parse(line.slice(6)));
      }
      if (opts.abortAfterFirstDelta && events.some((e) => e.type === 'text.delta')) {
        ctrl.abort();
        break;
      }
    }
  } catch {
    /* aborted */
  }
  return { res, events };
}

async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (ok(v) || Date.now() > end) return v;
    await sleep(100);
  }
}

// ---------------------------------------------------------------- tests

describe('CHAT agents', () => {
  it('saves kind and default memory; the agent list shows the kind', async () => {
    const res = await t.http().get(`/v1/registry/agents/${app.key}.chat`).set(app.auth()).expect(200);
    expect(res.body).toMatchObject({ kind: 'CHAT', memory: { maxTurns: 20, maxTokens: 12000, retentionDays: 30 } });
    const sum = await t.http().get(`/v1/registry/agents/${app.key}.sum`).set(app.auth()).expect(200);
    expect(sum.body).toMatchObject({ kind: 'TASK', memory: null });
  });

  it('kinds are not interchangeable: CHAT is not run with /v1/runs, TASK has no sessions', async () => {
    const run = await t.http().post('/v1/runs').set(app.auth()).send({ agent: `${app.key}.chat`, subject: 'user:42', inputs: {} }).expect(400);
    expect(run.body.error).toBe('AGENT_KIND_MISMATCH');
    const s = await t.http().post('/v1/sessions').set(app.auth()).send({ agent: `${app.key}.sum`, subject: 'user:42' }).expect(400);
    expect(s.body.error).toBe('AGENT_KIND_MISMATCH');
  });
});

describe('sessions', () => {
  it('create, get, list by subject; other clients see nothing', async () => {
    const s = await open('jsonchat', app, 'user:list');
    const got = await t.http().get(`/v1/sessions/${s.id}`).set(app.auth()).expect(200);
    expect(got.body).toMatchObject({ id: s.id, agent: `${app.key}.jsonchat`, subject: 'user:list', answering: false });
    const list = await t.http().get('/v1/sessions').query({ subject: 'user:list' }).set(app.auth()).expect(200);
    expect(list.body.sessions.map((x: { id: string }) => x.id)).toEqual([s.id]);
    expect((await t.http().get(`/v1/sessions/${s.id}`).set(other.auth()).expect(404)).body.error).toBe('SESSION_NOT_FOUND');
    await say(s.id, 'hi', {}, other).expect(404);
    expect((await t.http().post('/v1/sessions').set(other.auth()).send({ agent: `${app.key}.jsonchat`, subject: 'u' }).expect(404)).body.error).toBe('AGENT_NOT_FOUND');
  });

  it('a JSON turn answers, records the transcript encrypted, and the next turn remembers it', async () => {
    const s = await open('jsonchat');
    const r1 = await say(s.id, 'hello there').expect(200);
    expect(r1.body).toMatchObject({ sessionId: s.id, turn: 1, status: 'SUCCEEDED', output: 'You said: "hello there" (user messages: 1)' });
    const r2 = await say(s.id, 'and again').expect(200);
    expect(r2.body).toMatchObject({ turn: 2, output: 'You said: "and again" (user messages: 2)' });
    // The model saw turn 1 as real chat turns before the new message.
    const sent = llmCalls.at(-1)!.messages.map((m) => [m.role, m.content]);
    expect(sent.slice(1)).toEqual([
      ['user', 'hello there'],
      ['assistant', 'You said: "hello there" (user messages: 1)'],
      ['user', 'and again'],
    ]);

    const msgs = await t.http().get(`/v1/sessions/${s.id}/messages`).set(app.auth()).expect(200);
    expect(msgs.body.messages.map((m: { role: string; content: string }) => [m.role, m.content])).toEqual([
      ['user', 'hello there'],
      ['assistant', 'You said: "hello there" (user messages: 1)'],
      ['user', 'and again'],
      ['assistant', 'You said: "and again" (user messages: 2)'],
    ]);
    // At rest: no plaintext anywhere in the event rows.
    const rows = await t.db.query.sessionEvents.findMany({ where: eq(t.schema.sessionEvents.sessionId, s.id) });
    expect(rows.map((r) => r.type)).toEqual(['user_message', 'assistant_message', 'user_message', 'assistant_message']);
    expect(JSON.stringify(rows)).not.toContain('hello there');
    // The turn links to its run.
    const turn = await t.db.query.sessionTurns.findFirst({ where: eq(t.schema.sessionTurns.sessionId, s.id) });
    expect(turn).toMatchObject({ seq: 1, status: 'SUCCEEDED', runId: r1.body.runId });
  });

  it('streams a turn with tool and agent calls, and records every call and each result (incl. the called agent’s response)', async () => {
    const s = await open('tools');
    const { events } = await stream(s.id, 'What did Ravi send?');
    const types = events.map((e) => e.type);
    expect(types[0]).toBe('turn.started');
    expect(types).toEqual(expect.arrayContaining(['text.reset', 'agent.started', 'agent.finished', 'tool.started', 'tool.finished', 'text.delta']));
    expect(types.at(-1)).toBe('turn.completed');
    expect(types).not.toContain('run.started');
    expect(types).not.toContain('run.completed');
    const done = events.at(-1)!;
    expect(done).toMatchObject({ sessionId: s.id, turn: 1, status: 'SUCCEEDED' });
    expect(done.output).toContain('A short summary.');

    const tr = await transcript(s.id);
    const ev = tr.turns[0].events as { type: string; name: string; callId: string; status: string; subRunId: number | null; data: Record<string, unknown> }[];
    expect(ev.map((e) => e.type)).toEqual(['user_message', 'agent_call', 'tool_call', expect.stringMatching(/_result$/), expect.stringMatching(/_result$/), 'assistant_message']);
    const agentCall = ev.find((e) => e.type === 'agent_call')!;
    expect(agentCall).toMatchObject({ name: 'summarize', callId: 'call_1_0', data: { agent: `${app.key}.sum`, arguments: { threadId: 7 } } });
    const agentResult = ev.find((e) => e.type === 'agent_result')!;
    expect(agentResult).toMatchObject({ callId: 'call_1_0', status: 'SUCCEEDED', data: { output: 'A short summary.', content: 'A short summary.' } });
    expect(agentResult.subRunId).toEqual(expect.any(Number));
    const sub = await t.http().get(`/v1/runs/${agentResult.subRunId}`).set(app.auth()).expect(200);
    expect(sub.body).toMatchObject({ agent: `${app.key}.sum`, depth: 1, parentRunId: tr.turns[0].runId });
    expect(ev.find((e) => e.type === 'tool_call')).toMatchObject({ name: 'echo_it', data: { tool: `${app.key}.echo`, arguments: { q: 'ravi' } } });
    expect(ev.find((e) => e.type === 'tool_result')).toMatchObject({ status: 'ok', data: { content: '{"found":["thread about ravi"]}' } });

    // Next turn: the model gets turn 1 back including the calls and both results.
    const second = await stream(s.id, 'and the second one?');
    expect(second.events.at(-1)!.output).toMatch(/earlier results: 2$/);
    const roles = llmCalls.at(-1)!.messages.map((m) => m.role);
    expect(roles.slice(0, 6)).toEqual(['system', 'user', 'assistant', 'tool', 'tool', 'assistant']);
  });

  it('one turn at a time: a second message while one runs gets 409', async () => {
    const s = await open('slow');
    const first = say(s.id, 'one').then((r) => r);
    await until(() => t.http().get(`/v1/sessions/${s.id}`).set(app.auth()).then((r) => r.body.answering), (v) => v === true);
    const second = await say(s.id, 'two').expect(409);
    expect(second.body.error).toBe('TURN_IN_PROGRESS');
    expect((await first).body).toMatchObject({ status: 'SUCCEEDED', output: 'late' });
    expect((await t.http().get(`/v1/sessions/${s.id}`).set(app.auth())).body.answering).toBe(false);
  });

  it('closing the stream cancels the turn; the session is free again', async () => {
    const s = await open('slow');
    await stream(s.id, 'start then leave', { abortAfterFirstDelta: true });
    const turn = await until(
      () => t.db.query.sessionTurns.findFirst({ where: eq(t.schema.sessionTurns.sessionId, s.id) }),
      (row) => row?.status !== 'RUNNING',
    );
    expect(turn).toMatchObject({ status: 'CANCELLED' });
    const tr = await transcript(s.id);
    expect(tr.turns[0].events.map((e: { type: string }) => e.type)).toEqual(['user_message', 'cancelled']);
    await until(() => t.http().get(`/v1/sessions/${s.id}`).set(app.auth()).then((r) => r.body.answering), (v) => v === false);
    const msgs = await t.http().get(`/v1/sessions/${s.id}/messages`).set(app.auth()).expect(200);
    expect(msgs.body.messages.at(-1)).toMatchObject({ role: 'assistant', content: null, status: 'CANCELLED' });
  });

  it('a failed turn is recorded but not replayed to the model', async () => {
    const s = await open('fail');
    const r = await say(s.id, 'will fail').expect(200);
    expect(r.body).toMatchObject({ status: 'FAILED', output: 'Sorry, no answer right now.', failReason: 'llm_unavailable' });
    const tr = await transcript(s.id);
    expect(tr.turns[0]).toMatchObject({ status: 'FAILED', failReason: 'llm_unavailable' });
    expect(tr.turns[0].events.map((e: { type: string; data: unknown }) => [e.type, e.data])).toEqual([
      ['user_message', { content: 'will fail' }],
      ['error', { status: 'FAILED', reason: 'llm_unavailable' }],
    ]);
    // Point the session at an agent that answers: the failed turn is not in its memory window.
    await t.db.update(t.schema.sessions).set({ agentId: (await t.db.query.agents.findFirst({ where: eq(t.schema.agents.key, `${app.key}.jsonchat`) }))!.id }).where(eq(t.schema.sessions.id, s.id));
    await say(s.id, 'now?').expect(200);
    expect(llmCalls.at(-1)!.messages.map((m) => m.role)).toEqual(['system', 'user']);
  });

  it('invalid inputs: 400 and nothing is recorded', async () => {
    const s = await open('withinput');
    const bad = await say(s.id, 'hello', { inputs: { mailbox: 5 } }).expect(400);
    expect(bad.body.error).toBe('INPUT_INVALID');
    expect((await transcript(s.id)).turns).toEqual([]);
    const ok = await say(s.id, 'hello', { inputs: { mailbox: 'work' } }).expect(200);
    expect(ok.body).toMatchObject({ turn: 1, status: 'SUCCEEDED' });
    // Exposed inputs reach the model in a <data> block at the start of the new message.
    expect(llmCalls.at(-1)!.messages.at(-1)!.content).toBe('<data>\n{\n  "mailbox": "work"\n}\n</data>\n\nhello');
  });

  it('memory.maxTurns limits how many earlier turns the model sees', async () => {
    const s = await open('short');
    for (const q of ['q1', 'q2', 'q3']) await say(s.id, q).expect(200);
    await say(s.id, 'q4').expect(200);
    const users = llmCalls.at(-1)!.messages.filter((m) => m.role === 'user').map((m) => m.content);
    expect(users).toEqual(['q2', 'q3', 'q4']);
  });

  it('transcript paging: newest turns first, returned oldest first', async () => {
    const s = await open('jsonchat');
    for (const q of ['a', 'b', 'c']) await say(s.id, q).expect(200);
    const page = await t.http().get(`/v1/sessions/${s.id}/events`).query({ turns: 2 }).set(app.auth()).expect(200);
    expect(page.body.turns.map((x: { turn: number }) => x.turn)).toEqual([2, 3]);
    expect(page.body.hasMore).toBe(true);
    const older = await t.http().get(`/v1/sessions/${s.id}/events`).query({ turns: 2, beforeTurn: 2 }).set(app.auth()).expect(200);
    expect(older.body.turns.map((x: { turn: number }) => x.turn)).toEqual([1]);
    expect(older.body.hasMore).toBe(false);
  });

  it('a payload moved to another position does not decrypt (AAD) and is flagged unreadable', async () => {
    const s = await open('jsonchat');
    await say(s.id, 'secret words').expect(200);
    const [u, a] = await t.db.query.sessionEvents.findMany({ where: eq(t.schema.sessionEvents.sessionId, s.id), orderBy: t.schema.sessionEvents.seq });
    await t.db.update(t.schema.sessionEvents).set({ ciphertext: u.ciphertext, iv: u.iv, tag: u.tag }).where(eq(t.schema.sessionEvents.id, a.id));
    const tr = await transcript(s.id);
    expect(tr.turns[0].events[1]).toMatchObject({ type: 'assistant_message', unreadable: true, data: null });
  });
});

describe('artifacts (surfaced results)', () => {
  const MESSAGES = { messages: [{ threadId: 211, subject: 'Contract' }, { threadId: 218, subject: 'Q3 invoice' }, { threadId: 211, subject: 'Contract (2)' }] };
  const DRAFT = { draftId: 'd-1', body: 'Thanks, Ravi!' };

  it('the definition keeps surface on its tool and agent mappings', async () => {
    const res = await t.http().get(`/v1/registry/agents/${app.key}.cards`).set(app.auth()).expect(200);
    expect(res.body.tools[0].surface).toEqual({ kind: 'mail.messages', idPath: '$.messages[*].threadId' });
    expect(res.body.agents[0].surface).toEqual({ kind: 'mail.draft', idPath: '$.draftId' });
  });

  it('streams an artifact per surfaced result (after its finished event); the transcript keeps kind + ids', async () => {
    const s = await open('cards');
    const { events } = await stream(s.id, 'Last emails from Ravi, and draft a reply to the invoice');
    const arts = events.filter((e) => e.type === 'artifact');
    expect(arts).toHaveLength(2);
    expect(arts).toEqual(
      expect.arrayContaining([
        { type: 'artifact', kind: 'mail.messages', callId: 'cards_1_0', name: 'find_messages', data: MESSAGES, ids: [211, 218] },
        { type: 'artifact', kind: 'mail.draft', callId: 'cards_1_1', name: 'draft_reply', data: DRAFT, ids: ['d-1'] },
      ]),
    );
    const idx = (pred: (e: { type: string; [k: string]: unknown }) => boolean) => events.findIndex(pred);
    expect(idx((e) => e.type === 'artifact' && e.callId === 'cards_1_0')).toBeGreaterThan(idx((e) => e.type === 'tool.finished'));
    expect(idx((e) => e.type === 'artifact' && e.callId === 'cards_1_1')).toBeGreaterThan(idx((e) => e.type === 'agent.finished'));
    const done = events.at(-1)!;
    expect(done).toMatchObject({ type: 'turn.completed', status: 'SUCCEEDED', output: 'Here they are (2 results; earlier results: 0).' });
    expect(done).not.toHaveProperty('artifacts');

    // Transcript: the full results stay in *_result; each artifact event right after its result holds refs only.
    const ev = (await transcript(s.id)).turns[0].events as { type: string; name: string; callId: string; data: Record<string, unknown> }[];
    const refs = ev.filter((e) => e.type === 'artifact');
    expect(refs.map((e) => [e.name, e.callId, e.data])).toEqual(
      expect.arrayContaining([
        ['find_messages', 'cards_1_0', { kind: 'mail.messages', ids: [211, 218] }],
        ['draft_reply', 'cards_1_1', { kind: 'mail.draft', ids: ['d-1'] }],
      ]),
    );
    for (const r of refs) expect(ev[ev.indexOf(r) - 1]).toMatchObject({ type: expect.stringMatching(/_result$/), callId: r.callId });
    expect(ev.find((e) => e.type === 'tool_result')!.data.content).toBe(JSON.stringify(MESSAGES));

    // Chat view: the assistant message carries the refs, so a client can render the cards again.
    const msgs = (await t.http().get(`/v1/sessions/${s.id}/messages`).set(app.auth()).expect(200)).body.messages;
    expect(msgs[1].artifacts).toEqual(
      expect.arrayContaining([
        { kind: 'mail.messages', name: 'find_messages', ids: [211, 218] },
        { kind: 'mail.draft', name: 'draft_reply', ids: ['d-1'] },
      ]),
    );
    expect(msgs[0]).not.toHaveProperty('artifacts');

    // Memory: artifact events are not replayed; the results are (as tool messages).
    const second = await stream(s.id, 'thanks');
    expect(second.events.at(-1)!.output).toMatch(/earlier results: 2\)\.$/);
    expect(llmCalls.at(-1)!.messages.map((m) => m.role).slice(0, 6)).toEqual(['system', 'user', 'assistant', 'tool', 'tool', 'assistant']);
  });

  it('JSON turns return the artifacts with the result', async () => {
    const s = await open('cardsjson');
    const r = await say(s.id, 'Last emails from Ravi').expect(200);
    expect(r.body).toMatchObject({ status: 'SUCCEEDED', turn: 1 });
    expect(r.body.artifacts).toEqual(
      expect.arrayContaining([
        { kind: 'mail.messages', callId: 'cards_1_0', name: 'find_messages', data: MESSAGES, ids: [211, 218] },
        { kind: 'mail.draft', callId: 'cards_1_1', name: 'draft_reply', data: DRAFT, ids: ['d-1'] },
      ]),
    );
    const plain = await say((await open('jsonchat')).id, 'hi').expect(200);
    expect(plain.body).not.toHaveProperty('artifacts');
  });

  it('save-time: idPath must exist in the result schema; TEXT agents cannot be surfaced', async () => {
    const res = await t.http().put(`/v1/registry/agents/${app.key}.badcards`).set(app.auth()).send({
      kind: 'CHAT',
      description: 'Chats with the user about their mail (e2e).',
      instructions: 'SCENARIO=chat. Help.',
      outputMode: 'TEXT',
      fallbackOutput: 'Sorry.',
      tools: [{ tool: `${app.key}.search`, exposeAs: 'find_messages', surface: { kind: 'mail.messages', idPath: '$.messages[*].id' } }],
      agents: [{ agent: `${app.key}.sum`, exposeAs: 'summarize', surface: { kind: 'mail.summary' } }],
    });
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).toContain('surface.idPath: $.messages[*] has no property \\"id\\"');
    expect(JSON.stringify(res.body)).toContain('only JSON agents');
  });
});

describe('retention and deletion', () => {
  it('expired sessions and turns disappear from reads, and the purge deletes them', async () => {
    const gone = await open('jsonchat');
    const kept = await open('jsonchat');
    await say(kept.id, 'old').expect(200);
    await say(kept.id, 'new').expect(200);
    const past = new Date(Date.now() - 1000);
    await t.db.update(t.schema.sessions).set({ expiresAt: past }).where(eq(t.schema.sessions.id, gone.id));
    await t.db.update(t.schema.sessionTurns).set({ expiresAt: past }).where(and(eq(t.schema.sessionTurns.sessionId, kept.id), eq(t.schema.sessionTurns.seq, 1)));

    await t.http().get(`/v1/sessions/${gone.id}`).set(app.auth()).expect(404);
    expect((await transcript(kept.id)).turns.map((x: { turn: number }) => x.turn)).toEqual([2]);

    const n = await t.app.get(SessionPurgeService).purge();
    expect(n.sessions).toBeGreaterThanOrEqual(1);
    expect(n.turns).toBeGreaterThanOrEqual(1);
    expect(await t.db.query.sessions.findFirst({ where: eq(t.schema.sessions.id, gone.id) })).toBeUndefined();
    expect(await t.db.$count(t.schema.sessionTurns, eq(t.schema.sessionTurns.sessionId, kept.id))).toBe(1);
  });

  it('DELETE a session; DELETE all sessions of a subject', async () => {
    const one = await open('jsonchat', app, 'user:bye');
    await say(one.id, 'remember me').expect(200);
    await t.http().delete(`/v1/sessions/${one.id}`).set(app.auth()).expect(204);
    await t.http().get(`/v1/sessions/${one.id}`).set(app.auth()).expect(404);
    expect(await t.db.$count(t.schema.sessionEvents, eq(t.schema.sessionEvents.sessionId, one.id))).toBe(0);
    await t.http().delete(`/v1/sessions/${one.id}`).set(app.auth()).expect(404);

    await open('jsonchat', app, 'user:gdpr');
    await open('chat', app, 'user:gdpr');
    await open('jsonchat', app, 'user:keep');
    const res = await t.http().delete(`/v1/subjects/${encodeURIComponent('user:gdpr')}/sessions`).set(app.auth()).expect(200);
    expect(res.body).toEqual({ deleted: 2 });
    const left = await t.http().get('/v1/sessions').query({ subject: 'user:keep' }).set(app.auth()).expect(200);
    expect(left.body.sessions).toHaveLength(1);
  });
});

describe('plain JSON runs', () => {
  it('cancel when the caller disconnects', async () => {
    const ctrl = new AbortController();
    const req = fetch(`${base}/v1/runs`, {
      method: 'POST',
      headers: { ...app.auth(), 'content-type': 'application/json' },
      body: JSON.stringify({ agent: `${app.key}.slowtask`, subject: 'user:42', inputs: {} }),
      signal: ctrl.signal,
    }).catch(() => null);
    const agent = (await t.db.query.agents.findFirst({ where: eq(t.schema.agents.key, `${app.key}.slowtask`) }))!;
    const started = await until(() => t.db.query.agentRuns.findFirst({ where: eq(t.schema.agentRuns.agentId, agent.id) }), (r) => r !== undefined);
    ctrl.abort();
    await req;
    const run = await until(() => t.db.query.agentRuns.findFirst({ where: eq(t.schema.agentRuns.id, started!.id) }), (r) => r?.status !== 'RUNNING');
    expect(run).toMatchObject({ status: 'CANCELLED', failReason: 'cancelled' });
  });
});
