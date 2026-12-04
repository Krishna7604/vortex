import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { AdminAuthGuard } from '../../../common/auth/admin-auth.guard.js';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe.js';
import { RegistryService } from '../../registry/services/registry.service.js';
import { ToolTestService } from '../../registry/services/tool-test.service.js';
import { AgentsService, ownerOfAgentKey } from '../../agents/services/agents.service.js';
import { agentBody, agentKeyParam } from '../../agents/dto/agent.dto.js';
import type { AgentBody } from '../../agents/dto/agent.dto.js';
import { RuntimeService } from '../../runtime/services/runtime.service.js';
import { GraphService } from '../../registry/services/graph.service.js';
import { DefinitionSchemaService } from '../../agents/services/definition-schema.service.js';
import { ClientsService } from '../../clients/services/clients.service.js';
import { ConfigService } from '@nestjs/config';
import { ForbiddenException } from '@nestjs/common';
import { dryRunBody } from '../dto/admin.dto.js';
import type { DryRunBody } from '../dto/admin.dto.js';
import { adminProviderBody, graphClientParam, graphFocusParam, providerKeyParam, testCallBody, toolBody, toolKeyParam } from '../../registry/dto/registry.dto.js';
import type { TestCallBody, ToolBody } from '../../registry/dto/registry.dto.js';
import type { ProviderView, ToolView } from '../../registry/types/registry.types.js';
import type { ToolCallResult } from '../../tools/types/tool-call.types.js';
import type { z } from 'zod';

const ADMIN = { kind: 'admin' } as const;

// Platform admin view of the registry: every client's providers/tools, same rules
// as /v1/registry, plus `env:` secret refs and test calls.
@Controller('admin')
@UseGuards(AdminAuthGuard)
export class RegistryAdminController {
  constructor(
    private readonly registry: RegistryService,
    private readonly tester: ToolTestService,
    private readonly agents: AgentsService,
    private readonly runtime: RuntimeService,
    private readonly clients: ClientsService,
    private readonly config: ConfigService,
    private readonly graphs: GraphService,
    private readonly schemas: DefinitionSchemaService,
  ) {}

  @Put('agents/:key')
  upsertAgent(@Param('key', new ZodValidationPipe(agentKeyParam)) key: string, @Body(new ZodValidationPipe(agentBody)) body: AgentBody) {
    return this.agents.save(ADMIN, key, body);
  }

  @Post('agents/:key/validate')
  @HttpCode(200)
  validateAgent(@Param('key', new ZodValidationPipe(agentKeyParam)) key: string, @Body(new ZodValidationPipe(agentBody)) body: AgentBody) {
    return this.agents.check(ADMIN, key, body);
  }

  @Get('schema/agent-definition')
  agentDefinitionSchema() {
    return this.schemas.describe();
  }

  /** Every client's definitions (`?client=` for one), optionally focused with `?agent=` / `?tool=`. */
  @Get('graph')
  graph(
    @Query('client', new ZodValidationPipe(graphClientParam)) client?: string,
    @Query('agent', new ZodValidationPipe(graphFocusParam)) agent?: string,
    @Query('tool', new ZodValidationPipe(graphFocusParam)) tool?: string,
  ) {
    return this.graphs.graph(ADMIN, { client, agent, tool });
  }

  @Get('agents')
  listAgents() {
    return this.agents.list(ADMIN);
  }

  @Get('agents/:key')
  getAgent(@Param('key', new ZodValidationPipe(agentKeyParam)) key: string) {
    return this.agents.get(ADMIN, key);
  }

  /**
   * Runs the agent as its owner without persisting anything and returns the full
   * trace INCLUDING content (resolved inputs, prompt, raw answers). The admin key
   * can pick any subject, so this is disabled in production.
   */
  @Post('agents/:key/dry-run')
  @HttpCode(200)
  async dryRun(@Param('key', new ZodValidationPipe(agentKeyParam)) key: string, @Body(new ZodValidationPipe(dryRunBody)) body: DryRunBody) {
    if (this.config.get<string>('NODE_ENV') === 'production') {
      throw new ForbiddenException({ code: 'DRY_RUN_DISABLED', message: 'Dry runs are disabled in production' });
    }
    const owner = await this.clients.require(ownerOfAgentKey(key));
    return this.runtime.dryRun({ id: owner.id, key: owner.key }, { agent: key, ...body });
  }

  @Put('providers/:key')
  upsertProvider(
    @Param('key', new ZodValidationPipe(providerKeyParam)) key: string,
    @Body(new ZodValidationPipe(adminProviderBody)) body: z.output<typeof adminProviderBody>,
  ): Promise<ProviderView> {
    const { owner, ...rest } = body;
    return this.registry.upsertProvider(ADMIN, key, rest, owner);
  }

  @Get('providers')
  listProviders(): Promise<ProviderView[]> {
    return this.registry.listProviders(ADMIN);
  }

  @Get('providers/:key')
  getProvider(@Param('key', new ZodValidationPipe(providerKeyParam)) key: string): Promise<ProviderView> {
    return this.registry.getProvider(ADMIN, key);
  }

  @Put('tools/:key')
  upsertTool(@Param('key', new ZodValidationPipe(toolKeyParam)) key: string, @Body(new ZodValidationPipe(toolBody)) body: ToolBody): Promise<ToolView> {
    return this.registry.upsertTool(ADMIN, key, body);
  }

  @Get('tools')
  listTools(@Query('provider') provider?: string): Promise<ToolView[]> {
    return this.registry.listTools(ADMIN, provider);
  }

  @Get('tools/:key')
  getTool(@Param('key', new ZodValidationPipe(toolKeyParam)) key: string): Promise<ToolView> {
    return this.registry.getTool(ADMIN, key);
  }

  /** Always 200: the tool's own outcome is in the body (`ok`, `code`). Not in production. */
  @Post('tools/:key/test-call')
  @HttpCode(200)
  testCall(@Param('key', new ZodValidationPipe(toolKeyParam)) key: string, @Body(new ZodValidationPipe(testCallBody)) body: TestCallBody): Promise<ToolCallResult> {
    return this.tester.testCall(key, body);
  }
}
