import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { SessionsRepository } from '../sessions.repository.js';
import { SESSION_PURGE_FIRST_DELAY_MS, SESSION_PURGE_INTERVAL_MS } from '../constants/sessions.constants.js';

// Retention: hourly, deletes sessions idle past their expiry and turns older than their agent's
// memory.retentionDays (events cascade). Idempotent, so several instances may run it at once.
// Reads already hide expired rows, so the purge only has to catch up, not be exact.
@Injectable()
export class SessionPurgeService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('SessionPurge');
  private timers: NodeJS.Timeout[] = [];

  constructor(private readonly repo: SessionsRepository) {}

  onModuleInit(): void {
    // unref: a pending purge never keeps the process (or a test run) alive.
    this.timers.push(setTimeout(() => void this.purge(), SESSION_PURGE_FIRST_DELAY_MS).unref());
    this.timers.push(setInterval(() => void this.purge(), SESSION_PURGE_INTERVAL_MS).unref());
  }

  onModuleDestroy(): void {
    for (const t of this.timers) clearTimeout(t);
  }

  async purge(now = new Date()): Promise<{ sessions: number; turns: number }> {
    try {
      const n = await this.repo.purgeExpired(now);
      if (n.sessions || n.turns) this.logger.log(`purged ${n.sessions} expired sessions, ${n.turns} expired turns`);
      return n;
    } catch (e) {
      this.logger.error(`purge failed: ${e instanceof Error ? e.message : String(e)}`);
      return { sessions: 0, turns: 0 };
    }
  }
}
