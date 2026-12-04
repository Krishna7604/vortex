import { Controller, Get, UseGuards } from '@nestjs/common';
import { ClientAuthGuard } from '../../clients/client-auth.guard.js';
import { DefinitionSchemaService } from '../../agents/services/definition-schema.service.js';

/** Any valid key (run or manage): the agent definition schema for editors. Also at /v1/admin/schema/agent-definition. */
@Controller('schema')
@UseGuards(ClientAuthGuard)
export class SchemaController {
  constructor(private readonly schemas: DefinitionSchemaService) {}

  @Get('agent-definition')
  agentDefinition() {
    return this.schemas.describe();
  }
}
