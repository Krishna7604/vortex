import { ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../../common/config/env.schema.js';
import { ClientsService } from '../../clients/services/clients.service.js';
import { ToolExecutorService } from '../../tools/services/tool-executor.service.js';
import type { ToolCallResult } from '../../tools/types/tool-call.types.js';
import type { TestCallBody } from '../dto/registry.dto.js';

// Exercises a tool end to end without an agent, as a given client + subject.
// The admin key can pick any subject, so this can read any user's data:
// never available in production.
@Injectable()
export class ToolTestService {
  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly clients: ClientsService,
    private readonly executor: ToolExecutorService,
  ) {}

  async testCall(toolKey: string, body: TestCallBody): Promise<ToolCallResult> {
    if (this.config.get('NODE_ENV', { infer: true }) === 'production') {
      throw new ForbiddenException({ code: 'TEST_CALL_DISABLED', message: 'Test calls are disabled in production' });
    }
    const client = await this.clients.require(body.client);
    return this.executor.call(toolKey, body.args, { clientId: client.id, clientKey: client.key, subject: body.subject });
  }
}
