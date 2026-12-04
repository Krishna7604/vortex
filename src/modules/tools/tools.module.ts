import { Module } from '@nestjs/common';
import { SecretsModule } from '../secrets/secrets.module.js';
import { ToolsRepository } from './tools.repository.js';
import { SchemaValidatorService } from './services/schema-validator.service.js';
import { AccessPolicy } from './services/access-policy.service.js';
import { ToolExecutorService } from './services/tool-executor.service.js';
import { HttpToolAdapter } from './adapters/http-tool.adapter.js';

// Tool registry access, access policy, adapters and the single tool-calling path.
@Module({
  imports: [SecretsModule],
  providers: [ToolsRepository, SchemaValidatorService, AccessPolicy, ToolExecutorService, HttpToolAdapter],
  exports: [ToolsRepository, SchemaValidatorService, AccessPolicy, ToolExecutorService],
})
export class ToolsModule {}
