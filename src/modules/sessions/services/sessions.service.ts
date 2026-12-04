import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotAcceptableException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AgentsRepository } from '../../agents/agents.repository.js';
import { DEFAULT_MEMORY } from '../../agents/constants/agents.constants.js';
import type { AgentMemory } from '../../agents/types/agents.types.js';
import { RuntimeService } from '../../runtime/services/runtime.service.js';
import type { SseEmitter } from '../../runtime/services/sse-emitter.js';
import type { RunResult } from '../../runtime/types/runtime.types.js';
import type { AuthenticatedClient } from '../../../common/auth/types/authenticated-client.type.js';
import { SessionsRepository } from '../sessions.repository.js';
import { TranscriptCipher } from './transcript-cipher.js';
import { TurnEmitter, TurnTranscript } from './turn-transcript.js';
import { buildMemory } from './session-memory.js';
import { DAY_MS } from '../constants/sessions.constants.js';
import type { CreateSessionBody, ListSessionsQuery, SendMessageBody, TranscriptQuery } from '../dto/session.dto.js';
import type { DecodedEvent, TurnEvent, TurnResult } from '../types/sessions.types.js';

type SessionRow = NonNullable<Awaited<ReturnType<SessionsRepository['find']>>>;
type TurnRow = Awaited<ReturnType<SessionsRepository['turns']>>[number];

const notFound = (id: string) => new NotFoundException({ code: 'SESSION_NOT_FOUND', message: `No session ${id}` });
const addDays = (at: Date, days: number) => new Date(at.getTime() + days * DAY_MS);

// CHAT agents (plans/stream-agents.md § Sessions): a session belongs to (client, subject, agent).
// Each message is a turn: lock → record the user message → memory window → run (every tool/agent
// call and result recorded as it happens) → record the answer or the failure → unlock.
@Injectable()
export class SessionsService {
  private readonly logger = new Logger('Sessions');

  constructor(
    private readonly repo: SessionsRepository,
    private readonly agents: AgentsRepository,
    private readonly runtime: RuntimeService,
    private readonly cipher: TranscriptCipher,
  ) {}

  private requireEnabled(): void {
    if (!this.cipher.enabled) {
      throw new ServiceUnavailableException({ code: 'SESSIONS_UNAVAILABLE', message: 'Sessions need SECRETS_ENCRYPTION_KEY on this Vortex (transcripts are stored encrypted)' });
    }
  }

  async create(client: AuthenticatedClient, body: CreateSessionBody) {
    this.requireEnabled();
    const agent = await this.agents.find(body.agent);
    if (!agent || agent.ownerClientId !== client.id) throw new NotFoundException({ code: 'AGENT_NOT_FOUND', message: `No agent "${body.agent}"` });
    if (agent.kind !== 'CHAT') throw new BadRequestException({ code: 'AGENT_KIND_MISMATCH', message: `"${body.agent}" is a TASK agent: run it with POST /v1/runs` });
    if (!agent.enabled) throw new ForbiddenException({ code: 'AGENT_DISABLED', message: `Agent "${body.agent}" is disabled` });
    const memory = (agent.memory as AgentMemory | null) ?? DEFAULT_MEMORY;
    const row = await this.repo.create({ clientId: client.id, agentId: agent.id, subject: body.subject, title: body.title ?? null, expiresAt: addDays(new Date(), memory.retentionDays) });
    return this.view({ ...row, agent: { key: agent.key } });
  }

  async list(client: AuthenticatedClient, q: ListSessionsQuery) {
    let agentId: number | undefined;
    if (q.agent !== undefined) {
      const agent = await this.agents.find(q.agent);
      if (!agent || agent.ownerClientId !== client.id) return { sessions: [] };
      agentId = agent.id;
    }
    const rows = await this.repo.list(client.id, { subject: q.subject, agentId, before: q.before, limit: q.limit });
    return { sessions: rows.map((r) => this.view(r)) };
  }

  async get(client: AuthenticatedClient, id: string) {
    const s = await this.repo.find(client.id, id);
    if (!s) throw notFound(id);
    return this.view(s);
  }

  /** The full transcript (decrypted), grouped by turn, oldest first. */
  async events(client: AuthenticatedClient, id: string, q: TranscriptQuery) {
    const s = await this.repo.find(client.id, id);
    if (!s) throw notFound(id);
    const { turns, hasMore } = await this.page(s.id, q);
    return {
      session: this.view(s),
      hasMore,
      turns: turns.map((t) => ({
        turn: t.seq,
        status: t.status,
        ...(t.failReason ? { failReason: t.failReason } : {}),
        runId: t.runId,
        startedAt: t.startedAt,
        finishedAt: t.finishedAt,
        events: this.decode(s.id, t).map(({ data, ...e }) => ({ ...e, ...(data === null ? { unreadable: true } : {}), data })),
      })),
    };
  }

  /**
   * The chat view: user and assistant messages only (a turn without an answer shows its status).
   * The turn's artifacts ride on its assistant message as refs ({ kind, name, ids }) so a client
   * can render the cards again from its own API.
   */
  async messages(client: AuthenticatedClient, id: string, q: TranscriptQuery) {
    const s = await this.repo.find(client.id, id);
    if (!s) throw notFound(id);
    const { turns, hasMore } = await this.page(s.id, q);
    const messages: Record<string, unknown>[] = [];
    for (const t of turns) {
      const events = this.decode(s.id, t);
      const refs = events
        .filter((e) => e.type === 'artifact' && e.data !== null)
        .map((e) => ({ kind: e.data!.kind, name: e.name, ...(e.data!.ids ? { ids: e.data!.ids } : {}) }));
      const withRefs = refs.length ? { artifacts: refs } : {};
      for (const e of events) {
        if (e.type !== 'user_message' && e.type !== 'assistant_message') continue;
        const assistant = e.type === 'assistant_message';
        messages.push({ turn: t.seq, role: assistant ? 'assistant' : 'user', content: e.data?.content ?? null, ...(assistant ? withRefs : {}), at: e.createdAt });
      }
      if (t.status !== 'SUCCEEDED') {
        messages.push({ turn: t.seq, role: 'assistant', content: null, status: t.status, ...(t.failReason ? { failReason: t.failReason } : {}), ...withRefs });
      }
    }
    return { session: this.view(s), hasMore, messages };
  }

  /**
   * One user message → one turn. JSON callers get the TurnResult; with an emitter, the turn streams
   * (turn.started, text.delta…, tool/agent events, turn.completed). `signal`: caller went away.
   */
  async send(client: AuthenticatedClient, id: string, body: SendMessageBody, opts: { emitter?: SseEmitter<TurnEvent>; signal?: AbortSignal } = {}): Promise<TurnResult> {
    this.requireEnabled();
    const s = await this.repo.find(client.id, id);
    if (!s) throw notFound(id);
    // Checked before taking the lock so these stay plain 4xx answers.
    if (!s.agent.enabled) throw new ForbiddenException({ code: 'AGENT_DISABLED', message: `Agent "${s.agent.key}" is disabled` });
    if (opts.emitter && s.agent.delivery !== 'stream') {
      throw new NotAcceptableException({ code: 'STREAM_NOT_SUPPORTED', message: `Agent "${s.agent.key}" is not configured for streaming (delivery: response)` });
    }
    const memory = (s.agent.memory as AgentMemory | null) ?? DEFAULT_MEMORY;

    const lockedAt = new Date();
    if (!(await this.repo.lock(s.id, lockedAt))) {
      throw new ConflictException({ code: 'TURN_IN_PROGRESS', message: 'This session is answering another message; send the next one when it finishes' });
    }
    let result: TurnResult | undefined;
    try {
      const history = await this.memory(s.id, memory);
      const seqs = await this.repo.nextSeqs(s.id);
      const turn = await this.repo.insertTurn({ sessionId: s.id, seq: seqs.turn, expiresAt: addDays(lockedAt, memory.retentionDays) });
      const transcript = new TurnTranscript(this.repo, this.cipher, s.id, turn.id, seqs.event);
      await transcript.append('user_message', { content: body.content });

      let run: RunResult;
      try {
        const emitter = opts.emitter && new TurnEmitter(opts.emitter, s.id, turn.seq);
        run = await this.runtime.runChat(
          client,
          { agent: s.agent.key, subject: s.subject, inputs: body.inputs, context: body.context },
          { history, message: body.content, recorder: transcript },
          emitter,
          opts.signal,
        );
      } catch (e) {
        // Refused before the run started (e.g. invalid inputs): the message never happened.
        await this.repo.deleteTurn(turn.id);
        throw e;
      }
      await this.recordEnd(transcript, turn.id, run);
      result = {
        sessionId: s.id,
        turn: turn.seq,
        runId: run.runId,
        status: run.status,
        output: run.output,
        ...(run.failReason ? { failReason: run.failReason } : {}),
        agent: run.agent,
        usage: run.usage,
        ms: run.ms,
        ...(run.artifacts ? { artifacts: run.artifacts } : {}),
      };
      return result;
    } finally {
      const now = new Date();
      await this.repo.unlock(s.id, lockedAt, { lastActivityAt: now, expiresAt: addDays(now, memory.retentionDays) });
      if (result && opts.emitter) {
        const { sessionId: _s, turn: _t, agent: _a, artifacts: _r, ...rest } = result;
        opts.emitter.emit({ type: 'turn.completed', sessionId: s.id, turn: result.turn, ...rest });
      }
    }
  }

  async delete(client: AuthenticatedClient, id: string): Promise<void> {
    if (!(await this.repo.delete(client.id, id))) throw notFound(id);
  }

  /** Privacy / account deletion: every session (and transcript) of one end user of this client. */
  async deleteSubject(client: AuthenticatedClient, subject: string): Promise<{ deleted: number }> {
    return { deleted: await this.repo.deleteBySubject(client.id, subject) };
  }

  // ---------------------------------------------------------------- helpers

  /** The answer, or why there is none. Written after the run; failures here don't change the result. */
  private async recordEnd(transcript: TurnTranscript, turnId: number, run: RunResult): Promise<void> {
    try {
      if (run.status === 'SUCCEEDED') await transcript.append('assistant_message', { content: run.output });
      else if (run.status === 'CANCELLED') await transcript.append('cancelled', { reason: run.failReason ?? 'cancelled' }, { status: run.status });
      else await transcript.append('error', { status: run.status, reason: run.failReason ?? null }, { status: run.status });
      await this.repo.finishTurn(turnId, { status: run.status, failReason: run.failReason ?? null, runId: run.runId });
    } catch (e) {
      // e.g. the session was deleted while the turn ran.
      this.logger.warn(`turn ${turnId}: could not record the end: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Earlier SUCCEEDED turns (at most maxTurns, then trimmed to maxTokens) as chat messages. */
  private async memory(sessionId: string, memory: AgentMemory) {
    const turns = await this.repo.turns(sessionId, { limit: memory.maxTurns, onlySucceeded: true });
    return buildMemory(turns.reverse().map((t) => this.decode(sessionId, t)), memory.maxTokens);
  }

  private async page(sessionId: string, q: TranscriptQuery) {
    const rows = await this.repo.turns(sessionId, { limit: q.turns + 1, beforeSeq: q.beforeTurn });
    return { turns: rows.slice(0, q.turns).reverse(), hasMore: rows.length > q.turns };
  }

  private decode(sessionId: string, turn: TurnRow): DecodedEvent[] {
    return turn.events.map((e) => ({
      seq: e.seq,
      type: e.type,
      name: e.name,
      callId: e.callId,
      subRunId: e.subRunId,
      status: e.status,
      createdAt: e.createdAt,
      data: this.cipher.open(sessionId, e.seq, e),
    }));
  }

  private view(s: Pick<SessionRow, 'id' | 'subject' | 'title' | 'lockedAt' | 'createdAt' | 'lastActivityAt' | 'expiresAt'> & { agent: { key: string } }) {
    return {
      id: s.id,
      agent: s.agent.key,
      subject: s.subject,
      title: s.title,
      answering: s.lockedAt !== null,
      createdAt: s.createdAt,
      lastActivityAt: s.lastActivityAt,
      expiresAt: s.expiresAt,
    };
  }
}
