import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gt, isNull, lt, max, or } from 'drizzle-orm';
import { DRIZZLE } from '../database/constants/database.constants.js';
import type { Database } from '../database/types/database.types.js';
import { sessionEvents, sessionTurns, sessions } from '../database/schema.js';
import type { Sealed } from '../../common/crypto/sealed-box.js';
import type { RunStatus } from '../runtime/types/runtime.types.js';
import { SESSION_LOCK_STALE_MS } from './constants/sessions.constants.js';
import type { SessionEventType } from './types/sessions.types.js';

const withAgent = { agent: { columns: { key: true, kind: true, delivery: true, memory: true, enabled: true } } } as const;

// Session tables (query builder only). Expired rows are invisible to reads even before the purge runs.
@Injectable()
export class SessionsRepository {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  async create(values: { clientId: number; agentId: number; subject: string; title: string | null; expiresAt: Date }) {
    const [row] = await this.db.insert(sessions).values(values).returning();
    return row;
  }

  /** A live session of this client (with its agent), or undefined. */
  find(clientId: number, id: string, now = new Date()) {
    return this.db.query.sessions.findFirst({
      where: and(eq(sessions.id, id), eq(sessions.clientId, clientId), gt(sessions.expiresAt, now)),
      with: withAgent,
    });
  }

  list(clientId: number, f: { subject?: string; agentId?: number; before?: Date; limit: number }, now = new Date()) {
    return this.db.query.sessions.findMany({
      where: and(
        eq(sessions.clientId, clientId),
        gt(sessions.expiresAt, now),
        f.subject === undefined ? undefined : eq(sessions.subject, f.subject),
        f.agentId === undefined ? undefined : eq(sessions.agentId, f.agentId),
        f.before === undefined ? undefined : lt(sessions.lastActivityAt, f.before),
      ),
      orderBy: desc(sessions.lastActivityAt),
      limit: f.limit,
      with: withAgent,
    });
  }

  /**
   * Takes the session's turn lock (one turn at a time). Atomic in Postgres: of two concurrent
   * requests only one UPDATE matches. A lock older than SESSION_LOCK_STALE_MS was abandoned
   * (crash) and is taken over; that turn is marked FAILED 'interrupted'.
   */
  async lock(id: string, at: Date): Promise<boolean> {
    const stale = new Date(at.getTime() - SESSION_LOCK_STALE_MS);
    const rows = await this.db
      .update(sessions)
      .set({ lockedAt: at })
      .where(and(eq(sessions.id, id), or(isNull(sessions.lockedAt), lt(sessions.lockedAt, stale))))
      .returning({ id: sessions.id });
    if (!rows.length) return false;
    await this.db
      .update(sessionTurns)
      .set({ status: 'FAILED', failReason: 'interrupted', finishedAt: at })
      .where(and(eq(sessionTurns.sessionId, id), eq(sessionTurns.status, 'RUNNING')));
    return true;
  }

  /** Releases the lock taken at `lockedAt` (only if still ours) and records the activity. */
  async unlock(id: string, lockedAt: Date, activity: { lastActivityAt: Date; expiresAt: Date }): Promise<void> {
    await this.db
      .update(sessions)
      .set({ lockedAt: null, ...activity })
      .where(and(eq(sessions.id, id), eq(sessions.lockedAt, lockedAt)));
  }

  /** Next turn number and event seq. Only call while holding the lock (single writer). */
  async nextSeqs(sessionId: string): Promise<{ turn: number; event: number }> {
    const [t] = await this.db.select({ m: max(sessionTurns.seq) }).from(sessionTurns).where(eq(sessionTurns.sessionId, sessionId));
    const [e] = await this.db.select({ m: max(sessionEvents.seq) }).from(sessionEvents).where(eq(sessionEvents.sessionId, sessionId));
    return { turn: (t?.m ?? 0) + 1, event: (e?.m ?? 0) + 1 };
  }

  async insertTurn(values: { sessionId: string; seq: number; expiresAt: Date }) {
    const [row] = await this.db.insert(sessionTurns).values(values).returning();
    return row;
  }

  async finishTurn(id: number, values: { status: RunStatus; failReason: string | null; runId: number | null }): Promise<void> {
    await this.db
      .update(sessionTurns)
      .set({ ...values, finishedAt: new Date() })
      .where(eq(sessionTurns.id, id));
  }

  async deleteTurn(id: number): Promise<void> {
    await this.db.delete(sessionTurns).where(eq(sessionTurns.id, id)); // cascades its events
  }

  async insertEvent(values: {
    sessionId: string;
    turnId: number;
    seq: number;
    type: SessionEventType;
    name: string | null;
    callId: string | null;
    subRunId: number | null;
    status: string | null;
    sealed: Sealed;
  }): Promise<void> {
    const { sealed, ...rest } = values;
    await this.db.insert(sessionEvents).values({ ...rest, ...sealed });
  }

  /** Turns (newest first) with their events in order. */
  turns(sessionId: string, opts: { limit: number; beforeSeq?: number; onlySucceeded?: boolean }, now = new Date()) {
    return this.db.query.sessionTurns.findMany({
      where: and(
        eq(sessionTurns.sessionId, sessionId),
        gt(sessionTurns.expiresAt, now),
        opts.beforeSeq === undefined ? undefined : lt(sessionTurns.seq, opts.beforeSeq),
        opts.onlySucceeded ? eq(sessionTurns.status, 'SUCCEEDED') : undefined,
      ),
      orderBy: desc(sessionTurns.seq),
      limit: opts.limit,
      with: { events: { orderBy: asc(sessionEvents.seq) } },
    });
  }

  async delete(clientId: number, id: string): Promise<boolean> {
    const rows = await this.db
      .delete(sessions)
      .where(and(eq(sessions.id, id), eq(sessions.clientId, clientId)))
      .returning({ id: sessions.id });
    return rows.length > 0;
  }

  async deleteBySubject(clientId: number, subject: string): Promise<number> {
    const rows = await this.db
      .delete(sessions)
      .where(and(eq(sessions.clientId, clientId), eq(sessions.subject, subject)))
      .returning({ id: sessions.id });
    return rows.length;
  }

  /** Retention: whole sessions idle past their expiry, and turns older than their agent's retention. */
  async purgeExpired(now = new Date()): Promise<{ sessions: number; turns: number }> {
    const s = await this.db.delete(sessions).where(lt(sessions.expiresAt, now)).returning({ id: sessions.id });
    const t = await this.db.delete(sessionTurns).where(lt(sessionTurns.expiresAt, now)).returning({ id: sessionTurns.id });
    return { sessions: s.length, turns: t.length };
  }
}
