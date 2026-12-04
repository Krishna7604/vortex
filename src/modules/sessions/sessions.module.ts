import { Module } from '@nestjs/common';
import { AgentsModule } from '../agents/agents.module.js';
import { RuntimeModule } from '../runtime/runtime.module.js';
import { SessionsController } from './controllers/sessions.controller.js';
import { SessionsRepository } from './sessions.repository.js';
import { SessionsService } from './services/sessions.service.js';
import { SessionPurgeService } from './services/session-purge.service.js';
import { TranscriptCipher } from './services/transcript-cipher.js';

// CHAT agents: sessions with the full, encrypted transcript (plans/stream-agents.md § S3).
@Module({
  imports: [AgentsModule, RuntimeModule],
  controllers: [SessionsController],
  providers: [SessionsRepository, SessionsService, SessionPurgeService, TranscriptCipher],
})
export class SessionsModule {}
