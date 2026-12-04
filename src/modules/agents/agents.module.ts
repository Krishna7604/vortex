import { Module } from '@nestjs/common';
import { ToolsModule } from '../tools/tools.module.js';
import { GatewayModule } from '../gateway/gateway.module.js';
import { AgentsRepository } from './agents.repository.js';
import { AgentValidatorService } from './services/agent-validator.service.js';
import { AgentsService } from './services/agents.service.js';
import { DefinitionSchemaService } from './services/definition-schema.service.js';

// Agent definitions (validation, revisions). Routes live in RegistryModule/AdminModule;
// execution lives in RuntimeModule.
@Module({
  imports: [ToolsModule, GatewayModule],
  providers: [AgentsRepository, AgentValidatorService, AgentsService, DefinitionSchemaService],
  exports: [AgentsRepository, AgentsService, DefinitionSchemaService],
})
export class AgentsModule {}
