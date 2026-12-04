import { Body, Controller, Get, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { SseEmitter } from '../services/sse-emitter.js';
import { ClientAuthGuard } from '../../clients/client-auth.guard.js';
import { RequireScopes } from '../../clients/require-scopes.decorator.js';
import { CurrentClient } from '../../../common/auth/current-client.decorator.js';
import type { AuthenticatedClient } from '../../../common/auth/types/authenticated-client.type.js';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe.js';
import { RuntimeService } from '../services/runtime.service.js';
import { RunsQueryService } from '../services/runs-query.service.js';
import { runBody, runIdParam } from '../dto/run.dto.js';
import type { RunBody } from '../dto/run.dto.js';

@Controller('runs')
@UseGuards(ClientAuthGuard)
@RequireScopes('run')
export class RunsController {
  constructor(
    private readonly runtime: RuntimeService,
    private readonly runs: RunsQueryService,
  ) {}

  /**
   * Runs an agent. Always 200 once the run starts: the outcome is in `status`.
   * With `Accept: text/event-stream` (agents with delivery 'stream'), the run is delivered as
   * server-sent events. Closing the connection cancels the run in both modes.
   */
  @Post()
  async run(
    @CurrentClient() client: AuthenticatedClient,
    @Body(new ZodValidationPipe(runBody)) body: RunBody,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    // Either way, the caller going away cancels the run (stops model and tool calls, status CANCELLED).
    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abort.abort();
    });
    if (!String(req.headers.accept ?? '').includes('text/event-stream')) {
      const result = await this.runtime.run(client, body, abort.signal);
      if (!res.writableEnded && !abort.signal.aborted) res.status(200).json(result);
      return;
    }
    const emitter = new SseEmitter(res);
    try {
      await this.runtime.runStream(client, body, emitter, abort.signal);
    } catch (e) {
      // Before the stream started: let the exception filter send the normal JSON error.
      if (!emitter.started) throw e;
      emitter.emit({ type: 'error', code: 'INTERNAL', message: 'Internal error' });
    } finally {
      if (emitter.started) emitter.end();
    }
  }

  @Get(':id')
  get(@CurrentClient() client: AuthenticatedClient, @Param('id', new ZodValidationPipe(runIdParam)) id: number) {
    return this.runs.get(client.id, id);
  }
}
