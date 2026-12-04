import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LlmGatewayService } from '../../gateway/services/llm-gateway.service.js';
import { agentDefinitionJsonSchema, DEFINITION_RULES, DEFINITION_SCHEMA_VERSION, definitionFacts } from '../definition/definition-schema.js';

// GET /v1/schema/agent-definition: what a visual editor needs to build forms for an agent
// definition and check them before saving. The schema is static; `providers` and `chatAvailable`
// describe this Vortex right now. Secrets are never included.
@Injectable()
export class DefinitionSchemaService {
  constructor(
    private readonly gateway: LlmGatewayService,
    private readonly config: ConfigService,
  ) {}

  describe() {
    const defaultChain = this.gateway.chain().map((p) => p.name);
    return {
      version: DEFINITION_SCHEMA_VERSION,
      schema: agentDefinitionJsonSchema(),
      rules: DEFINITION_RULES,
      ...definitionFacts(),
      /** Providers an agent may pin here (configured and allowed), in no particular order; `defaultChain` is the order used when none is pinned. */
      providers: this.gateway
        .describe()
        .filter((p) => p.allowed)
        .map((p) => ({ name: p.name, defaultModel: p.defaultModel, tools: p.capabilities.tools, stream: p.capabilities.stream, jsonMode: p.capabilities.jsonMode })),
      defaultChain,
      /** Whether CHAT agents can be saved here (transcripts need the encryption key). */
      chatAvailable: Boolean(this.config.get<string>('SECRETS_ENCRYPTION_KEY')),
    };
  }
}
