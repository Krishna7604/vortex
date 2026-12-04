import type { ToolCall } from '../../gateway/types/llm.types.js';
import type { RunEmitter, RunEvent } from '../../runtime/types/run-events.types.js';
import type { CallOutcome, TranscriptRecorder } from '../../runtime/types/runtime.types.js';
import type { SseEmitter } from '../../runtime/services/sse-emitter.js';
import type { SessionsRepository } from '../sessions.repository.js';
import type { TranscriptCipher } from './transcript-cipher.js';
import type { EventPayload, SessionEventType, TurnEvent } from '../types/sessions.types.js';

/**
 * Writes one turn's transcript as it happens: each event is encrypted and inserted before the
 * runtime moves on, so a crash mid-turn still leaves the record. Seq numbers are taken
 * synchronously, so parallel results get distinct, ordered seqs (the session lock makes this
 * the only writer).
 */
export class TurnTranscript implements TranscriptRecorder {
  private seq: number;

  constructor(
    private readonly repo: SessionsRepository,
    private readonly cipher: TranscriptCipher,
    private readonly sessionId: string,
    private readonly turnId: number,
    firstSeq: number,
  ) {
    this.seq = firstSeq;
  }

  async append(
    type: SessionEventType,
    payload: EventPayload,
    meta: { name?: string | null; callId?: string | null; subRunId?: number | null; status?: string | null } = {},
  ): Promise<void> {
    const seq = this.seq++;
    await this.repo.insertEvent({
      sessionId: this.sessionId,
      turnId: this.turnId,
      seq,
      type,
      name: meta.name ?? null,
      callId: meta.callId ?? null,
      subRunId: meta.subRunId ?? null,
      status: meta.status ?? null,
      sealed: this.cipher.seal(this.sessionId, seq, payload),
    });
  }

  async calls(calls: { call: ToolCall; kind: 'tool' | 'agent'; target: string | null }[]): Promise<void> {
    for (const { call, kind, target } of calls) {
      const payload = kind === 'agent' ? { agent: target, arguments: call.arguments } : { tool: target, arguments: call.arguments };
      await this.append(kind === 'agent' ? 'agent_call' : 'tool_call', payload, { name: call.name, callId: call.id });
    }
  }

  async result(call: ToolCall, kind: 'tool' | 'agent', outcome: CallOutcome): Promise<void> {
    const sub = outcome.subRun;
    if (kind === 'agent') {
      // The called agent's response: what it returned (output, or its fallback on failure) and its cost.
      const payload = { content: outcome.message.content, ...(sub ? { output: sub.output, ...(sub.failReason ? { failReason: sub.failReason } : {}), usage: sub.usage } : {}) };
      const status = outcome.status === 'ok' && sub ? sub.status : outcome.status;
      await this.append('agent_result', payload, { name: call.name, callId: call.id, subRunId: sub?.runId ?? null, status });
      return;
    }
    await this.append('tool_result', { content: outcome.message.content }, { name: call.name, callId: call.id, status: outcome.status });
  }

  /** A surfaced result: only its kind and ids (the full result is already in the *_result event). */
  async artifact(call: ToolCall, artifact: NonNullable<CallOutcome['artifact']>): Promise<void> {
    await this.append('artifact', { kind: artifact.kind, ...(artifact.ids ? { ids: artifact.ids } : {}) }, { name: call.name, callId: call.id });
  }
}

/**
 * Session streams speak in turns: run.started becomes turn.started; run.completed is held back
 * and replaced by turn.completed, which the session sends after the turn is recorded and the
 * session unlocked (so a client reacting to it can send the next message straight away).
 */
export class TurnEmitter implements RunEmitter {
  constructor(
    private readonly out: SseEmitter<TurnEvent>,
    private readonly sessionId: string,
    private readonly turn: number,
  ) {}

  emit(e: RunEvent): void {
    if (e.type === 'run.started') this.out.emit({ type: 'turn.started', sessionId: this.sessionId, turn: this.turn, runId: e.runId, agent: e.agent, revision: e.revision });
    else if (e.type !== 'run.completed') this.out.emit(e);
  }
}
