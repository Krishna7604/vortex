import { ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { AgentsRepository } from '../agents.repository.js';
import { AgentValidatorService } from './agent-validator.service.js';
import { ToolsRepository } from '../../tools/tools.repository.js';
import { ClientsService } from '../../clients/services/clients.service.js';
import { stableJson } from '../../../common/utils/stable-json.js';
import type { DbExecutor } from '../../database/types/db-executor.types.js';
import type { Client } from '../../clients/types/clients.types.js';
import type { Actor } from '../../registry/types/registry.types.js';
import type { AgentBody } from '../dto/agent.dto.js';
import type { AgentDocument, AgentInfo, AgentRow, AgentView, DefinitionLookup, ToolInfo } from '../types/agents.types.js';
import { agentCallDescription, agentCallParameters } from '../definition/capability.js';

export const ownerOfAgentKey = (key: string): string => key.split('.')[0];

/** Validator view of a definition that isn't saved yet (manifests: agents calling agents in the same file). */
export const agentInfoFromBody = (key: string, ownerClientId: number, body: AgentBody): AgentInfo => ({
  key,
  kind: body.kind,
  ownerClientId,
  enabled: body.enabled,
  description: body.description,
  inputs: body.inputs.map((i) => ({ name: i.name, source: i.source, schema: i.schema, required: i.required, description: i.description ?? null })),
  outputMode: body.outputMode,
  outputSchema: body.outputSchema ?? null,
  calls: body.agents.map((c) => c.agent),
});

export interface PreparedAgent {
  key: string;
  owner: Client;
  document: AgentDocument;
  outcome: 'created' | 'updated' | 'unchanged';
}

// Agent definitions: same namespace rules as providers/tools, validated by
// AgentValidatorService, saved as immutable revisions.
@Injectable()
export class AgentsService {
  constructor(
    private readonly repo: AgentsRepository,
    private readonly validator: AgentValidatorService,
    private readonly tools: ToolsRepository,
    private readonly clients: ClientsService,
  ) {}

  async ownerFor(actor: Actor, key: string): Promise<Client> {
    const ownerKey = ownerOfAgentKey(key);
    if (actor.kind === 'client') {
      if (ownerKey !== actor.clientKey) {
        throw new ForbiddenException({ code: 'NAMESPACE_FORBIDDEN', message: `"${key}" is outside your namespace "${actor.clientKey}"` });
      }
      return this.clients.require(actor.clientKey);
    }
    const owner = await this.clients.find(ownerKey);
    if (!owner) throw new UnprocessableEntityException({ code: 'DEFINITION_INVALID', message: [`key: no client "${ownerKey}"`] });
    return owner;
  }

  readonly dbToolLookup = async (key: string): Promise<ToolInfo | undefined> => {
    const t = await this.tools.findTool(key);
    return t && { key: t.key, argsSchema: t.argsSchema as Record<string, unknown>, resultSchema: t.resultSchema as Record<string, unknown>, enabled: t.enabled, providerEnabled: t.provider.enabled, ownerClientId: t.provider.ownerClientId };
  };

  readonly dbLookup: DefinitionLookup = {
    tool: this.dbToolLookup,
    agent: (key) => this.repo.info(key),
    callers: (key) => this.repo.callersOf(key),
  };

  /** Validates and diffs without writing (single saves and manifests). */
  async prepare(owner: Client, key: string, body: AgentBody, lookup: DefinitionLookup = this.dbLookup, at = ''): Promise<{ problems: string[]; prepared: PreparedAgent }> {
    const { problems, document } = await this.validator.validate(body, owner.id, lookup, at, key);
    const existing = await this.repo.find(key);
    let outcome: PreparedAgent['outcome'] = 'created';
    if (existing) {
      const current = await this.repo.snapshot(existing.id, existing.revision);
      outcome = current && stableJson(current) === stableJson(document) ? 'unchanged' : 'updated';
    }
    return { problems, prepared: { key, owner, document, outcome } };
  }

  async write(exec: DbExecutor, prepared: PreparedAgent, actor: Actor): Promise<void> {
    if (prepared.outcome === 'unchanged') return;
    await this.repo.saveRevision(exec, {
      key: prepared.key,
      ownerClientId: prepared.owner.id,
      document: prepared.document,
      createdBy: actor.kind === 'admin' ? 'admin' : `client:${actor.clientKey}`,
    });
  }

  async save(actor: Actor, key: string, body: AgentBody): Promise<AgentView & { outcome: PreparedAgent['outcome'] }> {
    const owner = await this.ownerFor(actor, key);
    const { problems, prepared } = await this.prepare(owner, key, body);
    if (problems.length) throw new UnprocessableEntityException({ code: 'DEFINITION_INVALID', message: problems });
    if (prepared.outcome !== 'unchanged') await this.repo.transaction((tx) => this.write(tx, prepared, actor));
    return { ...(await this.get(actor, key)), outcome: prepared.outcome };
  }

  /**
   * Runs every save-time rule without writing (editors check a draft as it's typed). Always 200:
   * `problems` lists everything wrong; `document` is what would be saved (defaults filled in);
   * `outcome` is what a save would do.
   */
  async check(actor: Actor, key: string, body: AgentBody): Promise<{ key: string; valid: boolean; problems: string[]; outcome: PreparedAgent['outcome']; document: AgentDocument }> {
    const owner = await this.ownerFor(actor, key);
    const { problems, prepared } = await this.prepare(owner, key, body);
    return { key, valid: problems.length === 0, problems, outcome: prepared.outcome, document: prepared.document };
  }

  async get(actor: Actor, key: string): Promise<AgentView> {
    const row = await this.repo.find(key);
    if (!row || (actor.kind === 'client' && row.ownerClientId !== actor.clientId)) {
      throw new NotFoundException({ code: 'AGENT_NOT_FOUND', message: `No agent "${key}"` });
    }
    const doc = (await this.repo.snapshot(row.id, row.revision))!;
    const asCallable = { description: agentCallDescription(doc), parameters: agentCallParameters(doc) };
    return { ...doc, key: row.key, owner: ownerOfAgentKey(row.key), revision: row.revision, asCallable, createdAt: row.createdAt, updatedAt: row.updatedAt };
  }

  async list(actor: Actor): Promise<Pick<AgentView, 'key' | 'owner' | 'kind' | 'description' | 'outputMode' | 'enabled' | 'revision' | 'updatedAt'>[]> {
    const rows = await this.repo.listByOwner(actor.kind === 'client' ? actor.clientId : undefined);
    return rows.map((r: AgentRow) => ({
      key: r.key,
      owner: ownerOfAgentKey(r.key),
      kind: r.kind,
      description: r.description,
      outputMode: r.outputMode,
      enabled: r.enabled,
      revision: r.revision,
      updatedAt: r.updatedAt,
    }));
  }

  /** Agent keys owned by a client (manifest notInManifest). */
  async keysOf(ownerClientId: number): Promise<string[]> {
    return (await this.repo.listByOwner(ownerClientId)).map((r) => r.key);
  }
}
