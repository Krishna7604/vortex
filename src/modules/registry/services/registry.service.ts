import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ToolsRepository } from '../../tools/tools.repository.js';
import { SchemaValidatorService } from '../../tools/services/schema-validator.service.js';
import { ToolExecutorService } from '../../tools/services/tool-executor.service.js';
import { ClientsService } from '../../clients/services/clients.service.js';
import { SecretsService } from '../../secrets/secrets.service.js';
import { FORBIDDEN_ARG_NAME, TOOL_PATH_PATTERN } from '../../tools/constants/tools.constants.js';
import type { ProviderWithOwner, ToolWithProvider } from '../../tools/types/tool-records.types.js';
import type { Client } from '../../clients/types/clients.types.js';
import type { ProviderBody, ToolBody } from '../dto/registry.dto.js';
import type { Actor, PreparedProvider, PreparedTool, ProviderView, ToolView } from '../types/registry.types.js';

const invalid = (problems: string[]) => new UnprocessableEntityException({ code: 'DEFINITION_INVALID', message: problems });

/** Owner client key of a provider key: the part before the first '-' (client keys never contain '-'). */
export const ownerOfProviderKey = (providerKey: string): string => providerKey.split('-')[0];

// The registry: every rule for providers and tools, shared by the platform admin
// routes and the clients' own (manage-scope) routes. Clients can only touch their
// own namespace; the admin can act for any client but follows the same rules.
@Injectable()
export class RegistryService {
  constructor(
    private readonly repo: ToolsRepository,
    private readonly schemas: SchemaValidatorService,
    private readonly executor: ToolExecutorService,
    private readonly clients: ClientsService,
    private readonly secrets: SecretsService,
  ) {}

  // ------------------------------------------------------------ owner resolution

  /** The client a provider key belongs to, checked against the actor. */
  async ownerFor(actor: Actor, providerKey: string, declaredOwner?: string): Promise<Client> {
    const ownerKey = ownerOfProviderKey(providerKey);
    if (actor.kind === 'client') {
      if (ownerKey !== actor.clientKey) {
        throw new ForbiddenException({ code: 'NAMESPACE_FORBIDDEN', message: `"${providerKey}" is outside your namespace "${actor.clientKey}"` });
      }
      return this.clients.require(actor.clientKey);
    }
    if (declaredOwner !== undefined && declaredOwner !== ownerKey) {
      throw invalid([`owner: provider "${providerKey}" belongs to namespace "${ownerKey}", not "${declaredOwner}"`]);
    }
    const owner = await this.clients.find(ownerKey);
    if (!owner) throw invalid([`owner: no client "${ownerKey}" (create it first)`]);
    return owner;
  }

  // ------------------------------------------------------------ validation (pure-ish, reused by manifest apply)

  async prepareProvider(actor: Actor, owner: Client, key: string, body: ProviderBody, pathPrefix = ''): Promise<{ problems: string[]; value: PreparedProvider }> {
    const p = (m: string) => `${pathPrefix}${m}`;
    const problems: string[] = [];
    if (!this.executor.supportedKinds().includes(body.kind)) {
      problems.push(p(`kind: "${body.kind}" has no adapter yet (supported: ${this.executor.supportedKinds().join(', ')})`));
    }
    const baseUrl = normalizeBaseUrl(body.baseUrl, (m) => problems.push(p(m)));
    problems.push(...(await this.secretRefProblems(actor, owner, body.secretRef)).map(p));
    return {
      problems,
      value: { key, ownerClientId: owner.id, kind: 'http', baseUrl: baseUrl ?? '', secretRef: body.secretRef, timeoutMs: body.timeoutMs, enabled: body.enabled },
    };
  }

  prepareTool(providerKey: string, key: string, body: Omit<ToolBody, 'provider'>, pathPrefix = ''): { problems: string[]; value: PreparedTool } {
    const p = (m: string) => `${pathPrefix}${m}`;
    const problems: string[] = [];
    if (!key.startsWith(`${providerKey}.`)) problems.push(p(`key: must start with "${providerKey}."`));
    if (!TOOL_PATH_PATTERN.test(body.path)) problems.push(p('path: must start with "/" and contain only URL-safe characters'));
    problems.push(...this.schemas.checkSchema(body.argsSchema).map((m) => p(`argsSchema: ${m}`)));
    if (body.argsSchema.type !== 'object') problems.push(p('argsSchema: top-level "type" must be "object" (LLM tool parameters are objects)'));
    const props = body.argsSchema.properties;
    if (props && typeof props === 'object') {
      for (const name of Object.keys(props)) {
        if (FORBIDDEN_ARG_NAME.test(name)) {
          problems.push(p(`argsSchema: property "${name}" looks like a user identity; tools get the user from X-Vortex-Subject`));
        }
      }
    }
    problems.push(...this.schemas.checkSchema(body.resultSchema).map((m) => p(`resultSchema: ${m}`)));
    return {
      problems,
      value: {
        key,
        path: body.path,
        description: body.description,
        scope: body.scope,
        argsSchema: body.argsSchema,
        resultSchema: body.resultSchema,
        maxResultChars: body.maxResultChars,
        enabled: body.enabled,
      },
    };
  }

  // secret_ref rules: clients may only reference their own stored secrets ('db:');
  // 'env:' reads Vortex's process env, so only the platform admin may use it.
  private async secretRefProblems(actor: Actor, owner: Client, ref: string): Promise<string[]> {
    const parsed = SecretsService.parseRef(ref);
    if (!parsed) return ['secretRef: must be "db:<secret name>" or (admin only) "env:<ENV_VAR>"'];
    if (parsed.kind === 'env') {
      if (actor.kind !== 'admin') return ['secretRef: "env:" references are reserved for the platform admin; store a secret and use "db:<name>"'];
      const value = this.secrets.envValue(parsed.name);
      if (!value) return [`secretRef: env var ${parsed.name} is not set in Vortex's environment`];
      if (Buffer.byteLength(value) < 32) return [`secretRef: env var ${parsed.name} must hold at least 32 bytes`];
      return [];
    }
    if (!this.secrets.dbSecretsEnabled) return ['secretRef: database secrets are disabled (SECRETS_ENCRYPTION_KEY unset)'];
    if (!(await this.secrets.exists(owner.id, parsed.name))) return [`secretRef: client "${owner.key}" has no secret "${parsed.name}"`];
    return [];
  }

  // ------------------------------------------------------------ single upserts

  async upsertProvider(actor: Actor, key: string, body: ProviderBody, declaredOwner?: string): Promise<ProviderView> {
    const owner = await this.ownerFor(actor, key, declaredOwner);
    const existing = await this.repo.findProvider(key);
    if (existing && existing.ownerClientId !== owner.id) {
      throw new ConflictException({ code: 'OWNER_IMMUTABLE', message: `Provider "${key}" belongs to "${existing.owner.key}"` });
    }
    const { problems, value } = await this.prepareProvider(actor, owner, key, body);
    if (problems.length) throw invalid(problems);
    await this.repo.upsertProvider(value);
    return this.getProvider(actor, key);
  }

  async upsertTool(actor: Actor, key: string, body: ToolBody): Promise<ToolView> {
    const provider = await this.repo.findProvider(body.provider);
    if (!provider) throw invalid([`provider: no provider "${body.provider}"`]);
    this.assertCanManage(actor, provider);
    const existing = await this.repo.findTool(key);
    if (existing && existing.providerId !== provider.id) {
      throw new ConflictException({ code: 'TOOL_PROVIDER_IMMUTABLE', message: `Tool "${key}" belongs to provider "${existing.provider.key}"` });
    }
    const { provider: _p, ...fields } = body;
    const { problems, value } = this.prepareTool(provider.key, key, fields);
    if (problems.length) throw invalid(problems);
    await this.repo.upsertTool({ ...value, providerId: provider.id });
    return this.getTool(actor, key);
  }

  // ------------------------------------------------------------ reads (scoped)

  async listProviders(actor: Actor): Promise<ProviderView[]> {
    const rows = await this.repo.listProviders(actor.kind === 'client' ? actor.clientId : undefined);
    return Promise.all(rows.map((r) => this.providerView(r)));
  }

  async getProvider(actor: Actor, key: string): Promise<ProviderView> {
    const row = await this.repo.findProvider(key);
    // Another client's provider looks exactly like a missing one.
    if (!row || (actor.kind === 'client' && row.ownerClientId !== actor.clientId)) {
      throw new NotFoundException({ code: 'PROVIDER_NOT_FOUND', message: `No provider "${key}"` });
    }
    return this.providerView(row);
  }

  async listTools(actor: Actor, providerKey?: string): Promise<ToolView[]> {
    const providers = await this.repo.listProviders(actor.kind === 'client' ? actor.clientId : undefined);
    const ids = providers.filter((p) => providerKey === undefined || p.key === providerKey).map((p) => p.id);
    return (await this.repo.listTools({ providerIds: ids })).map(toolView);
  }

  async getTool(actor: Actor, key: string): Promise<ToolView> {
    const row = await this.repo.findTool(key);
    if (!row || (actor.kind === 'client' && row.provider.ownerClientId !== actor.clientId)) {
      throw new NotFoundException({ code: 'TOOL_NOT_FOUND', message: `No tool "${key}"` });
    }
    return toolView(row);
  }

  private assertCanManage(actor: Actor, provider: ProviderWithOwner): void {
    if (actor.kind === 'client' && provider.ownerClientId !== actor.clientId) {
      // Same answer as a missing provider: don't reveal other clients' resources.
      throw invalid([`provider: no provider "${provider.key}"`]);
    }
  }

  private async providerView(p: ProviderWithOwner): Promise<ProviderView> {
    return {
      key: p.key,
      owner: p.owner.key,
      kind: p.kind,
      baseUrl: p.baseUrl,
      secretRef: p.secretRef,
      secretAvailable: (await this.secrets.resolve(p.secretRef, p.ownerClientId)) !== null,
      timeoutMs: p.timeoutMs,
      enabled: p.enabled,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    };
  }
}

export function toolView(t: ToolWithProvider): ToolView {
  return {
    key: t.key,
    provider: t.provider.key,
    owner: t.provider.owner.key,
    path: t.path,
    description: t.description,
    scope: t.scope,
    argsSchema: t.argsSchema,
    resultSchema: t.resultSchema,
    maxResultChars: t.maxResultChars,
    enabled: t.enabled,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

/** http(s) only, no credentials/query/fragment, no trailing slash. */
function normalizeBaseUrl(raw: string, problem: (m: string) => void): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    problem('baseUrl: not a valid URL');
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') problem('baseUrl: must be http or https');
  if (url.username || url.password) problem('baseUrl: must not contain credentials');
  if (url.search || url.hash) problem('baseUrl: must not contain a query or fragment');
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}
