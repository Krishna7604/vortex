import { AgentValidatorService } from '../services/agent-validator.service.js';
import { SchemaValidatorService } from '../../tools/services/schema-validator.service.js';
import { AccessPolicy } from '../../tools/services/access-policy.service.js';
import type { AgentBody } from '../dto/agent.dto.js';
import type { AgentInfo, DefinitionLookup, ToolInfo } from '../types/agents.types.js';

let toolCapable = true;
const gateway = {
  isKnown: (n: string) => ['bedrock', 'openai', 'zen', 'openrouter'].includes(n),
  isAllowed: (n: string) => n === 'bedrock',
  chain: (_pinned?: string, needTools = false) => (needTools && !toolCapable ? [] : [{}]),
};
let encryptionKey: string | undefined = 'k'.repeat(64);
const config = { get: (name: string) => (name === 'SECRETS_ENCRYPTION_KEY' ? encryptionKey : undefined) };
const v = new AgentValidatorService(new SchemaValidatorService(), new AccessPolicy(), gateway as never, config as never);
const OWNER = 7;
const tools: Record<string, ToolInfo> = {
  'acme.threads.get': {
    key: 'acme.threads.get',
    argsSchema: { type: 'object', properties: { threadId: { type: 'integer' }, maxMessages: { type: 'integer', maximum: 10 } }, required: ['threadId'], additionalProperties: false },
    resultSchema: {
      type: 'object',
      properties: { messages: { type: 'array', items: { type: 'object', properties: { threadId: { type: 'integer' }, subject: { type: 'string' }, meta: { type: 'object' } } } } },
    },
    enabled: true,
    providerEnabled: true,
    ownerClientId: OWNER,
  },
  'other.secret.get': { key: 'other.secret.get', argsSchema: { type: 'object' }, resultSchema: { type: 'object' }, enabled: true, providerEnabled: true, ownerClientId: 99 },
};
// Other agents (for agent calls): `calls` = whom they call. Callers are derived from it.
const agentInfo = (key: string, calls: string[] = [], extra: Partial<AgentInfo> = {}): AgentInfo => ({
  key,
  kind: 'TASK',
  ownerClientId: OWNER,
  enabled: true,
  description: `${key} does a thing well.`,
  inputs: [{ name: 'threadId', source: 'USER', schema: { type: 'integer' }, required: true, description: null }],
  outputMode: 'TEXT',
  outputSchema: null,
  calls,
  ...extra,
});
let agents: Record<string, AgentInfo> = {};
const lookup: DefinitionLookup = {
  tool: async (k) => tools[k],
  agent: async (k) => agents[k],
  callers: async (k) => Object.values(agents).filter((a) => a.calls.includes(k)).map((a) => a.key),
};
beforeEach(() => {
  agents = {};
});

const labeler = (): AgentBody => ({
  description: 'Classify a thread into labels.',
  instructions: 'Pick 1-3 labels from {{input.labels}}.',
  kind: 'TASK',
  outputMode: 'JSON',
  delivery: 'response',
  outputSchema: { type: 'object', required: ['labels'], properties: { labels: { type: 'array', items: { type: 'string' } } } },
  fallbackOutput: { labels: [] },
  model: {},
  limits: {},
  enabled: true,
  tools: [],
  agents: [],
  inputs: [
    { name: 'threadId', source: 'USER', schema: { type: 'integer' }, required: true, exposeToModel: false, overridable: false },
    { name: 'labels', source: 'DEFAULT', schema: { type: 'array', items: { type: 'string' } }, defaultValue: ['Finance'], required: true, exposeToModel: true, overridable: false },
    { name: 'thread', source: 'TOOL', tool: 'acme.threads.get', argsMapping: { threadId: { $from: 'input.threadId' }, maxMessages: 5 }, schema: { type: 'object' }, required: true, exposeToModel: true, overridable: false },
    { name: 'today', source: 'SYSTEM', systemKey: 'now', schema: { type: 'string' }, required: true, exposeToModel: true, overridable: false },
  ],
});

describe('AgentValidatorService', () => {
  it('accepts the labeler and normalizes defaults (trust by source, limits)', async () => {
    const { problems, document } = await v.validate(labeler(), OWNER, lookup);
    expect(problems).toEqual([]);
    expect(document.inputs.map((i) => [i.name, i.trust])).toEqual([['threadId', 'UNTRUSTED'], ['labels', 'TRUSTED'], ['thread', 'UNTRUSTED'], ['today', 'TRUSTED']]);
    expect(document.limits).toEqual({ maxRetries: 1, timeoutMs: 30000, maxOutputChars: 8000, maxSteps: 4, maxToolCallsPerStep: 3, maxTotalTokens: null });
  });

  it('lists every problem at once', async () => {
    const d = labeler();
    d.instructions = 'Use {{input.thread}} and {{system.now}} and {{input.nope}}';
    d.fallbackOutput = { wrong: true };
    d.model = { provider: 'zen' };
    d.tools = [{ tool: 'acme.threads.get', exposeAs: 'Read Thread' }, { tool: 'acme.threads.get', exposeAs: 'read_thread' }];
    d.inputs[1] = { ...d.inputs[1], defaultValue: undefined };
    d.inputs[2] = { ...d.inputs[2], trust: 'TRUSTED', argsMapping: { maxMessages: 50, extra: 1, x: { $from: 'env.KEY' } } };
    d.inputs.push({ name: 'threadId', source: 'USER', schema: { type: 'string' }, required: true, exposeToModel: true, overridable: true });
    const { problems } = await v.validate(d, OWNER, lookup);
    expect(problems).toEqual(expect.arrayContaining([
      expect.stringMatching(/^fallbackOutput: must match outputSchema/),
      'model.provider: "zen" is not configured or not allowed in this environment',
      'tools[0].exposeAs: lowercase letters/digits/_ starting with a letter (max 64)',
      'tools[1].tool: "acme.threads.get" is mapped twice',
      'inputs[1].defaultValue: required (use required:false for "no value")',
      'inputs[2].trust: tool results are always UNTRUSTED',
      'inputs[2].argsMapping.threadId: required by acme.threads.get',
      'inputs[2].argsMapping.extra: acme.threads.get doesn\'t accept this argument',
      'inputs[2].argsMapping.maxMessages: / must be <= 10',
      'inputs[2].argsMapping.x: acme.threads.get doesn\'t accept this argument',
      'inputs[4].name: "threadId" is used twice',
      'inputs[4].overridable: USER inputs always come from the caller',
      'instructions: {{input.thread}} is UNTRUSTED; untrusted data goes in the data block, not the instructions',
      'instructions: "{{system.now}}" is not allowed; only {{input.<name>}}',
      'instructions: {{input.nope}} references an unknown input',
    ]));
  });

  it("rejects another client's tool and unknown tools", async () => {
    const d = labeler();
    d.inputs[2] = { ...d.inputs[2], tool: 'other.secret.get' };
    expect((await v.validate(d, OWNER, lookup)).problems).toContain('inputs[2].tool: "other.secret.get" can\'t be used by this agent\'s client');
    d.inputs[2] = { ...d.inputs[2], tool: 'acme.nope' };
    expect((await v.validate(d, OWNER, lookup)).problems).toContain('inputs[2].tool: no tool "acme.nope"');
  });

  it('detects dependency cycles and self references', async () => {
    const d = labeler();
    d.inputs.push(
      { name: 'a', source: 'TOOL', tool: 'acme.threads.get', argsMapping: { threadId: { $from: 'input.b' } }, schema: { type: 'object' }, required: true, exposeToModel: true, overridable: false },
      { name: 'b', source: 'TOOL', tool: 'acme.threads.get', argsMapping: { threadId: { $from: 'input.a' } }, schema: { type: 'object' }, required: true, exposeToModel: true, overridable: false },
      { name: 'c', source: 'TOOL', tool: 'acme.threads.get', argsMapping: { threadId: { $from: 'input.c' } }, schema: { type: 'object' }, required: true, exposeToModel: true, overridable: false },
    );
    const { problems } = await v.validate(d, OWNER, lookup);
    expect(problems).toContain('inputs: dependency cycle between TOOL inputs: a → b');
    expect(problems).toContain('inputs[6].argsMapping: "c" can\'t reference itself');
  });

  it('TEXT agents: no output schema, string fallback; SYSTEM schema must accept the value', async () => {
    const d = labeler();
    d.outputMode = 'TEXT';
    d.inputs[3] = { ...d.inputs[3], schema: { type: 'integer' } };
    const { problems } = await v.validate(d, OWNER, lookup);
    expect(problems).toEqual(expect.arrayContaining([
      'outputSchema: not allowed when outputMode is TEXT',
      'fallbackOutput: must be a string when outputMode is TEXT',
      'inputs[3].schema: must accept a now value (a string)',
    ]));
  });

  it('on-demand tools: access, defaults, and a tool-capable provider is required', async () => {
    const d = labeler();
    d.tools = [{ tool: 'acme.threads.get', exposeAs: 'read_thread' }, { tool: 'other.secret.get', exposeAs: 'peek' }];
    const out = await v.validate(d, OWNER, lookup);
    expect(out.problems).toEqual(['tools[1].tool: "other.secret.get" can\'t be used by this agent\'s client']);
    expect(out.document.tools[0]).toEqual({ tool: 'acme.threads.get', exposeAs: 'read_thread', descriptionOverride: null, maxCalls: 3 });
    expect(out.document.limits).toMatchObject({ maxSteps: 4, maxToolCallsPerStep: 3, maxTotalTokens: null });
    toolCapable = false;
    d.tools = [{ tool: 'acme.threads.get', exposeAs: 'read_thread' }];
    expect((await v.validate(d, OWNER, lookup)).problems).toEqual(['model: no configured LLM provider supports tool calling (needed for tools and agent calls)']);
    toolCapable = true;
  });

  it('streaming needs TEXT; tools and agent calls are allowed', async () => {
    const d = labeler();
    d.delivery = 'stream';
    d.tools = [{ tool: 'acme.threads.get', exposeAs: 'read_thread' }];
    expect((await v.validate(d, OWNER, lookup)).problems).toEqual(['delivery: "stream" needs outputMode TEXT']);
  });

  describe('agent calls', () => {
    const withCalls = (...calls: AgentBody['agents']) => ({ ...labeler(), agents: calls });

    it('accepts a call, normalizes defaults', async () => {
      agents = { 'acme.summarizer': agentInfo('acme.summarizer') };
      const out = await v.validate(withCalls({ agent: 'acme.summarizer', exposeAs: 'summarize' }), OWNER, lookup, '', 'acme.boss');
      expect(out.problems).toEqual([]);
      expect(out.document.agents).toEqual([{ agent: 'acme.summarizer', exposeAs: 'summarize', descriptionOverride: null, maxCalls: 3 }]);
    });

    it('child must exist, be usable and enabled; names unique across tools and agents; no self-calls', async () => {
      agents = { 'other.x': agentInfo('other.x', [], { ownerClientId: 99 }), 'acme.off': agentInfo('acme.off', [], { enabled: false }), 'acme.ok': agentInfo('acme.ok') };
      const d = withCalls(
        { agent: 'acme.nope', exposeAs: 'a' },
        { agent: 'other.x', exposeAs: 'b' },
        { agent: 'acme.off', exposeAs: 'c' },
        { agent: 'acme.ok', exposeAs: 'read_thread' },
        { agent: 'acme.boss', exposeAs: 'me' },
        { agent: 'acme.ok', exposeAs: 'Bad Name' },
      );
      d.tools = [{ tool: 'acme.threads.get', exposeAs: 'read_thread' }];
      expect((await v.validate(d, OWNER, lookup, '', 'acme.boss')).problems).toEqual([
        'agents[0].agent: no agent "acme.nope"',
        'agents[1].agent: "other.x" can\'t be used by this agent\'s client',
        'agents[2].agent: "acme.off" is disabled',
        'agents[3].exposeAs: "read_thread" is already used by a tool or agent',
        'agents[4].agent: an agent can\'t call itself',
        'agents[5].exposeAs: lowercase letters/digits/_ starting with a letter (max 64)',
        'agents[5].agent: "acme.ok" is mapped twice',
      ]);
    });

    it('rejects cycles', async () => {
      // acme.a → acme.boss already; saving acme.boss → acme.a would loop.
      agents = { 'acme.a': agentInfo('acme.a', ['acme.boss']), 'acme.boss': agentInfo('acme.boss') };
      expect((await v.validate(withCalls({ agent: 'acme.a', exposeAs: 'a' }), OWNER, lookup, '', 'acme.boss')).problems).toEqual([
        'agents: calling would loop: acme.boss → acme.a → acme.boss',
      ]);
    });

    it('limits call chains to 3, counting agents above and below', async () => {
      // top → boss (existing caller), boss → mid → leaf → deep: chain top → boss → mid → leaf → deep = 4.
      agents = {
        'acme.top': agentInfo('acme.top', ['acme.boss']),
        'acme.mid': agentInfo('acme.mid', ['acme.leaf']),
        'acme.leaf': agentInfo('acme.leaf', ['acme.deep']),
        'acme.deep': agentInfo('acme.deep'),
      };
      expect((await v.validate(withCalls({ agent: 'acme.mid', exposeAs: 'mid' }), OWNER, lookup, '', 'acme.boss')).problems).toEqual([
        'agents: a call chain would be 4 calls deep (max 3): acme.top → acme.boss → acme.mid → acme.leaf → acme.deep',
      ]);
      delete agents['acme.top']; // boss → mid → leaf → deep = 3: allowed
      expect((await v.validate(withCalls({ agent: 'acme.mid', exposeAs: 'mid' }), OWNER, lookup, '', 'acme.boss')).problems).toEqual([]);
    });
  });

  describe('kinds (TASK / CHAT)', () => {
    const chat = (over: Partial<AgentBody> = {}): AgentBody => ({
      ...labeler(),
      kind: 'CHAT',
      outputMode: 'TEXT',
      outputSchema: undefined,
      fallbackOutput: 'Sorry, I can not answer right now.',
      instructions: 'Help the user with their mail.',
      inputs: [],
      ...over,
    });
    afterEach(() => {
      encryptionKey = 'k'.repeat(64);
    });

    it('CHAT gets default memory; TASK has none', async () => {
      const c = await v.validate(chat(), OWNER, lookup, '', 'acme.chat');
      expect(c.problems).toEqual([]);
      expect(c.document).toMatchObject({ kind: 'CHAT', memory: { maxTurns: 20, maxTokens: 12000, retentionDays: 30 } });
      expect((await v.validate(chat({ memory: { maxTurns: 5 } }), OWNER, lookup)).document.memory).toEqual({ maxTurns: 5, maxTokens: 12000, retentionDays: 30 });
      expect((await v.validate(labeler(), OWNER, lookup)).document).toMatchObject({ kind: 'TASK', memory: null });
    });

    it('CHAT needs TEXT output and the encryption key; TASK cannot have memory', async () => {
      encryptionKey = undefined;
      expect((await v.validate(chat({ outputMode: 'JSON', outputSchema: { type: 'object' }, fallbackOutput: {} }), OWNER, lookup)).problems).toEqual([
        'outputMode: CHAT agents answer in text (outputMode TEXT)',
        'kind: CHAT needs SECRETS_ENCRYPTION_KEY on this Vortex (session transcripts are stored encrypted)',
      ]);
      expect((await v.validate({ ...labeler(), memory: { maxTurns: 3 } }, OWNER, lookup)).problems).toEqual(['memory: only CHAT agents have memory']);
    });

    it('only TASK agents can be called; an agent others call cannot become CHAT', async () => {
      agents = { 'acme.helper': agentInfo('acme.helper', [], { kind: 'CHAT' }), 'acme.boss': agentInfo('acme.boss', ['acme.sum']) };
      const d = chat({ agents: [{ agent: 'acme.helper', exposeAs: 'helper' }] });
      expect((await v.validate(d, OWNER, lookup)).problems).toEqual(['agents[0].agent: "acme.helper" is a CHAT agent; only TASK agents can be called']);
      expect((await v.validate(chat(), OWNER, lookup, '', 'acme.sum')).problems).toEqual([
        "kind: CHAT agents can't be called by other agents, and acme.boss calls this one",
      ]);
    });
  });

  describe('surface (artifacts)', () => {
    const withTool = (surface: unknown): AgentBody => ({ ...labeler(), tools: [{ tool: 'acme.threads.get', exposeAs: 'get_thread', surface } as never] });

    it('accepts a kind + idPath that leads to ids in the result schema; normalized only when set', async () => {
      const r = await v.validate(withTool({ kind: 'acme.messages', idPath: '$.messages[*].threadId' }), OWNER, lookup);
      expect(r.problems).toEqual([]);
      expect(r.document.tools[0].surface).toEqual({ kind: 'acme.messages', idPath: '$.messages[*].threadId' });
      expect((await v.validate(withTool({ kind: 'acme.messages' }), OWNER, lookup)).document.tools[0].surface).toEqual({ kind: 'acme.messages' });
      const plain = await v.validate({ ...labeler(), tools: [{ tool: 'acme.threads.get', exposeAs: 'get_thread' }] }, OWNER, lookup);
      expect('surface' in plain.document.tools[0]).toBe(false);
    });

    it('rejects a bad kind, a malformed idPath, and paths the schema does not have or that end at a non-id', async () => {
      const problems = async (surface: unknown) => (await v.validate(withTool(surface), OWNER, lookup)).problems;
      expect(await problems({ kind: 'Messages' })).toEqual(['tools[0].surface.kind: "<app>.<thing>", lowercase (e.g. "mailmole.messages")']);
      expect(await problems({ kind: 'acme.messages', idPath: 'messages.threadId' })).toEqual([
        'tools[0].surface.idPath: "$" followed by .field and [*] steps, e.g. "$.messages[*].threadId"',
      ]);
      expect(await problems({ kind: 'acme.messages', idPath: '$.messages[*].id' })).toEqual([
        `tools[0].surface.idPath: $.messages[*] has no property "id" in the schema (the tool's resultSchema)`,
      ]);
      expect(await problems({ kind: 'acme.messages', idPath: '$.messages.threadId' })).toEqual([
        `tools[0].surface.idPath: $.messages has no property "threadId" in the schema (the tool's resultSchema)`,
      ]);
      expect(await problems({ kind: 'acme.messages', idPath: '$.messages[*].meta' })).toEqual([
        `tools[0].surface.idPath: $.messages[*].meta must be a string or number in the schema (an id) (the tool's resultSchema)`,
      ]);
    });

    it('agents: only JSON agents can be surfaced; idPath is checked against their outputSchema', async () => {
      agents = {
        'acme.writer': agentInfo('acme.writer'),
        'acme.drafter': agentInfo('acme.drafter', [], {
          outputMode: 'JSON',
          outputSchema: { type: 'object', properties: { draftId: { type: 'string' }, body: { type: 'string' } } },
        }),
      };
      const call = (agent: string, surface: unknown): AgentBody => ({ ...labeler(), agents: [{ agent, exposeAs: 'draft', surface } as never] });
      expect((await v.validate(call('acme.writer', { kind: 'acme.draft' }), OWNER, lookup)).problems).toEqual([
        'agents[0].surface: "acme.writer" answers in text; only JSON agents (validated against an outputSchema) can be surfaced',
      ]);
      const ok = await v.validate(call('acme.drafter', { kind: 'acme.draft', idPath: '$.draftId' }), OWNER, lookup);
      expect(ok.problems).toEqual([]);
      expect(ok.document.agents[0].surface).toEqual({ kind: 'acme.draft', idPath: '$.draftId' });
      expect((await v.validate(call('acme.drafter', { kind: 'acme.draft', idPath: '$.missing' }), OWNER, lookup)).problems).toEqual([
        `agents[0].surface.idPath: $ has no property "missing" in the schema (the agent's outputSchema)`,
      ]);
    });
  });
});
