import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ClientAuthGuard } from '../../clients/client-auth.guard.js';
import { RequireScopes } from '../../clients/require-scopes.decorator.js';
import { CurrentClient } from '../../../common/auth/current-client.decorator.js';
import type { AuthenticatedClient } from '../../../common/auth/types/authenticated-client.type.js';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe.js';
import { SseEmitter } from '../../runtime/services/sse-emitter.js';
import { SessionsService } from '../services/sessions.service.js';
import { createSessionBody, listSessionsQuery, sendMessageBody, sessionIdParam, subjectParam, transcriptQuery } from '../dto/session.dto.js';
import type { CreateSessionBody, ListSessionsQuery, SendMessageBody, TranscriptQuery } from '../dto/session.dto.js';
import type { TurnEvent } from '../types/sessions.types.js';

const idPipe = new ZodValidationPipe(sessionIdParam);

// Sessions with CHAT agents (run scope). Only product backends call these (decision D4).
@Controller()
@UseGuards(ClientAuthGuard)
@RequireScopes('run')
export class SessionsController {
  constructor(private readonly sessions: SessionsService) {}

  @Post('sessions')
  create(@CurrentClient() client: AuthenticatedClient, @Body(new ZodValidationPipe(createSessionBody)) body: CreateSessionBody) {
    return this.sessions.create(client, body);
  }

  @Get('sessions')
  list(@CurrentClient() client: AuthenticatedClient, @Query(new ZodValidationPipe(listSessionsQuery)) q: ListSessionsQuery) {
    return this.sessions.list(client, q);
  }

  @Get('sessions/:id')
  get(@CurrentClient() client: AuthenticatedClient, @Param('id', idPipe) id: string) {
    return this.sessions.get(client, id);
  }

  @Get('sessions/:id/events')
  events(@CurrentClient() client: AuthenticatedClient, @Param('id', idPipe) id: string, @Query(new ZodValidationPipe(transcriptQuery)) q: TranscriptQuery) {
    return this.sessions.events(client, id, q);
  }

  @Get('sessions/:id/messages')
  messages(@CurrentClient() client: AuthenticatedClient, @Param('id', idPipe) id: string, @Query(new ZodValidationPipe(transcriptQuery)) q: TranscriptQuery) {
    return this.sessions.messages(client, id, q);
  }

  /**
   * Sends a message: one turn. JSON by default (200 once the turn starts; outcome in `status`);
   * with `Accept: text/event-stream` (delivery 'stream' agents) the turn is streamed.
   * Closing the connection cancels the turn either way. 409 TURN_IN_PROGRESS while one runs.
   */
  @Post('sessions/:id/messages')
  async send(
    @CurrentClient() client: AuthenticatedClient,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(sendMessageBody)) body: SendMessageBody,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abort.abort();
    });
    if (!String(req.headers.accept ?? '').includes('text/event-stream')) {
      const result = await this.sessions.send(client, id, body, { signal: abort.signal });
      if (!res.writableEnded && !abort.signal.aborted) res.status(200).json(result);
      return;
    }
    const emitter = new SseEmitter<TurnEvent>(res);
    try {
      await this.sessions.send(client, id, body, { emitter, signal: abort.signal });
    } catch (e) {
      // Before the stream started (404/406/409/400): the exception filter sends the normal JSON error.
      if (!emitter.started) throw e;
      emitter.emit({ type: 'error', code: 'INTERNAL', message: 'Internal error' });
    } finally {
      if (emitter.started) emitter.end();
    }
  }

  @Delete('sessions/:id')
  @HttpCode(204)
  async remove(@CurrentClient() client: AuthenticatedClient, @Param('id', idPipe) id: string): Promise<void> {
    await this.sessions.delete(client, id);
  }

  @Delete('subjects/:subject/sessions')
  removeSubject(@CurrentClient() client: AuthenticatedClient, @Param('subject', new ZodValidationPipe(subjectParam)) subject: string) {
    return this.sessions.deleteSubject(client, subject);
  }
}
