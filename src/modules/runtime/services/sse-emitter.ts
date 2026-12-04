import type { Response } from 'express';
import type { RunEvent } from '../types/run-events.types.js';

const PING_MS = 15_000;

// Writes run events as server-sent events. Headers are sent lazily on the first event, so
// errors before the run starts (400/403/404) still go out as normal JSON responses.
// Generic over the event union: runs send RunEvent, sessions send their turn events.
export class SseEmitter<E extends { type: string } = RunEvent> {
  private ping?: NodeJS.Timeout;

  constructor(private readonly res: Response) {}

  get started(): boolean {
    return this.res.headersSent;
  }

  emit(event: E): void {
    if (this.res.writableEnded) return;
    if (!this.res.headersSent) {
      this.res.status(200);
      this.res.setHeader('content-type', 'text/event-stream; charset=utf-8');
      this.res.setHeader('cache-control', 'no-cache, no-transform');
      this.res.setHeader('connection', 'keep-alive');
      this.res.setHeader('x-accel-buffering', 'no'); // nginx: don't buffer
      this.res.flushHeaders();
      // Comment lines keep proxies from closing an idle stream during slow tool calls.
      this.ping = setInterval(() => this.res.write(': ping\n\n'), PING_MS);
    }
    this.res.write(`data: ${JSON.stringify(event)}\n\n`);
  }

  end(): void {
    if (this.ping) clearInterval(this.ping);
    if (!this.res.writableEnded) this.res.end();
  }
}
