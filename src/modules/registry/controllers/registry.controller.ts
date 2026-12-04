import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ClientAuthGuard } from '../../clients/client-auth.guard.js';
import { RequireScopes } from '../../clients/require-scopes.decorator.js';
import { CurrentClient } from '../../../common/auth/current-client.decorator.js';
import type { AuthenticatedClient } from '../../../common/auth/types/authenticated-client.type.js';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe.js';
import { SecretsService } from '../../secrets/secrets.service.js';
import { RegistryService } from '../services/registry.service.js';
import { AgentsService } from '../../agents/services/agents.service.js';
import { agentBody, agentKeyParam } from '../../agents/dto/agent.dto.js';
import type { AgentBody } from '../../agents/dto/agent.dto.js';
import { ManifestService } from '../services/manifest.service.js';
import { GraphService } from '../services/graph.service.js';
import {
  graphFocusParam,
  manifestBody,
  providerBody,
  providerKeyParam,
  secretBody,
  secretNameParam,
  toolBody,
  toolKeyParam,
} from '../dto/registry.dto.js';
import type { Manifest, ProviderBody, ToolBody } from '../dto/registry.dto.js';
import type { Actor, ApplyReport, ProviderView, ToolView } from '../types/registry.types.js';

const actorOf = (c: AuthenticatedClient): Actor => ({ kind: 'client', clientId: c.id, clientKey: c.key });

// Self-service registry for apps (manage scope). Everything is confined to the
// caller's own namespace; other clients' resources look like they don't exist.
@Controller('registry')
@UseGuards(ClientAuthGuard)
@RequireScopes('manage')
export class RegistryController {
  constructor(
    private readonly registry: RegistryService,
    private readonly manifests: ManifestService,
    private readonly secrets: SecretsService,
    private readonly agents: AgentsService,
    private readonly graphs: GraphService,
  ) {}

  @Put('agents/:key')
  upsertAgent(
    @CurrentClient() client: AuthenticatedClient,
    @Param('key', new ZodValidationPipe(agentKeyParam)) key: string,
    @Body(new ZodValidationPipe(agentBody)) body: AgentBody,
  ) {
    return this.agents.save(actorOf(client), key, body);
  }

  /** Every save-time rule, nothing written: `{ valid, problems, outcome, document }` (200 even when invalid). */
  @Post('agents/:key/validate')
  @HttpCode(200)
  validateAgent(
    @CurrentClient() client: AuthenticatedClient,
    @Param('key', new ZodValidationPipe(agentKeyParam)) key: string,
    @Body(new ZodValidationPipe(agentBody)) body: AgentBody,
  ) {
    return this.agents.check(actorOf(client), key, body);
  }

  /** Definition graph of this app (`?agent=` or `?tool=` focuses on one node: what it uses and what uses it). */
  @Get('graph')
  graph(
    @CurrentClient() client: AuthenticatedClient,
    @Query('agent', new ZodValidationPipe(graphFocusParam)) agent?: string,
    @Query('tool', new ZodValidationPipe(graphFocusParam)) tool?: string,
  ) {
    return this.graphs.graph(actorOf(client), { agent, tool });
  }

  @Get('agents')
  listAgents(@CurrentClient() client: AuthenticatedClient) {
    return this.agents.list(actorOf(client));
  }

  @Get('agents/:key')
  getAgent(@CurrentClient() client: AuthenticatedClient, @Param('key', new ZodValidationPipe(agentKeyParam)) key: string) {
    return this.agents.get(actorOf(client), key);
  }

  @Put('providers/:key')
  upsertProvider(
    @CurrentClient() client: AuthenticatedClient,
    @Param('key', new ZodValidationPipe(providerKeyParam)) key: string,
    @Body(new ZodValidationPipe(providerBody)) body: ProviderBody,
  ): Promise<ProviderView> {
    return this.registry.upsertProvider(actorOf(client), key, body);
  }

  @Get('providers')
  listProviders(@CurrentClient() client: AuthenticatedClient): Promise<ProviderView[]> {
    return this.registry.listProviders(actorOf(client));
  }

  @Get('providers/:key')
  getProvider(@CurrentClient() client: AuthenticatedClient, @Param('key', new ZodValidationPipe(providerKeyParam)) key: string): Promise<ProviderView> {
    return this.registry.getProvider(actorOf(client), key);
  }

  @Put('tools/:key')
  upsertTool(
    @CurrentClient() client: AuthenticatedClient,
    @Param('key', new ZodValidationPipe(toolKeyParam)) key: string,
    @Body(new ZodValidationPipe(toolBody)) body: ToolBody,
  ): Promise<ToolView> {
    return this.registry.upsertTool(actorOf(client), key, body);
  }

  @Get('tools')
  listTools(@CurrentClient() client: AuthenticatedClient, @Query('provider') provider?: string): Promise<ToolView[]> {
    return this.registry.listTools(actorOf(client), provider);
  }

  @Get('tools/:key')
  getTool(@CurrentClient() client: AuthenticatedClient, @Param('key', new ZodValidationPipe(toolKeyParam)) key: string): Promise<ToolView> {
    return this.registry.getTool(actorOf(client), key);
  }

  /** Set (create or replace) a secret. Write-only: no route ever returns a value. */
  @Put('secrets/:name')
  putSecret(
    @CurrentClient() client: AuthenticatedClient,
    @Param('name', new ZodValidationPipe(secretNameParam)) name: string,
    @Body(new ZodValidationPipe(secretBody)) body: { value: string },
  ): Promise<{ name: string; updatedAt: Date }> {
    return this.secrets.put(client.id, name, body.value);
  }

  @Get('secrets')
  listSecrets(@CurrentClient() client: AuthenticatedClient): Promise<{ name: string; updatedAt: Date }[]> {
    return this.secrets.listNames(client.id);
  }

  /** Apply a vortex.manifest.json. `?plan=1` shows the diff without writing. */
  @Put('apply')
  apply(
    @CurrentClient() client: AuthenticatedClient,
    @Body(new ZodValidationPipe(manifestBody)) manifest: Manifest,
    @Query('plan') plan?: string,
  ): Promise<ApplyReport> {
    return this.manifests.apply(actorOf(client), manifest, plan === '1' || plan === 'true');
  }
}
