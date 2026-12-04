import { ForbiddenException, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { ToolsRepository } from '../../tools/tools.repository.js';
import { ClientsService } from '../../clients/services/clients.service.js';
import { AgentsService, agentInfoFromBody, ownerOfAgentKey } from '../../agents/services/agents.service.js';
import type { PreparedAgent } from '../../agents/services/agents.service.js';
import { AGENT_KEY_PATTERN } from '../../agents/constants/agents.constants.js';
import type { AgentInfo, DefinitionLookup, ToolInfo } from '../../agents/types/agents.types.js';
import { PROVIDER_KEY_PATTERN, TOOL_KEY_PATTERN } from '../../tools/constants/tools.constants.js';
import { ownerOfProviderKey, RegistryService } from './registry.service.js';
import type { Manifest } from '../dto/registry.dto.js';
import type { Actor, ApplyReport, PreparedProvider, PreparedTool } from '../types/registry.types.js';
import { stableJson } from '../../../common/utils/stable-json.js';

// Registry as code: an app's vortex.manifest.json declares its providers,
// tools and agents; apply validates EVERYTHING first (same rules as single upserts), then
// writes in one transaction. `plan` returns the diff without writing.
// Apply never deletes: resources missing from the manifest are only reported.
@Injectable()
export class ManifestService {
  constructor(
    private readonly registry: RegistryService,
    private readonly repo: ToolsRepository,
    private readonly clients: ClientsService,
    private readonly agents: AgentsService,
  ) {}

  async apply(actor: Actor, manifest: Manifest, plan: boolean): Promise<ApplyReport> {
    if (actor.kind === 'client' && manifest.client !== actor.clientKey) {
      throw new ForbiddenException({ code: 'NAMESPACE_FORBIDDEN', message: `Manifest is for "${manifest.client}", your key is for "${actor.clientKey}"` });
    }
    const owner = await this.clients.find(manifest.client);
    if (!owner) throw invalid([`client: no client "${manifest.client}"`]);

    const problems: string[] = [];
    const providers: { value: PreparedProvider; tools: PreparedTool[] }[] = [];
    const seen = new Set<string>();

    for (const [i, p] of manifest.providers.entries()) {
      const at = `providers[${i}].`;
      if (!PROVIDER_KEY_PATTERN.test(p.key)) problems.push(`${at}key: must be "<client>" or "<client>-<name>"`);
      else if (ownerOfProviderKey(p.key) !== owner.key) problems.push(`${at}key: "${p.key}" is outside namespace "${owner.key}"`);
      if (seen.has(p.key)) problems.push(`${at}key: "${p.key}" appears twice`);
      seen.add(p.key);

      const existing = await this.repo.findProvider(p.key);
      if (existing && existing.ownerClientId !== owner.id) problems.push(`${at}key: "${p.key}" belongs to another client`);

      const { tools, key, ...body } = p;
      const prepared = await this.registry.prepareProvider(actor, owner, key, body, at);
      problems.push(...prepared.problems);

      const preparedTools: PreparedTool[] = [];
      for (const [j, t] of tools.entries()) {
        const tat = `${at}tools[${j}].`;
        const toolKey = `${p.key}.${t.name}`;
        if (!TOOL_KEY_PATTERN.test(toolKey)) problems.push(`${tat}name: "${t.name}" doesn't form a valid tool key`);
        if (seen.has(toolKey)) problems.push(`${tat}name: "${toolKey}" appears twice`);
        seen.add(toolKey);
        const existingTool = await this.repo.findTool(toolKey);
        if (existingTool && existingTool.provider.key !== p.key) problems.push(`${tat}name: "${toolKey}" belongs to provider "${existingTool.provider.key}"`);
        const { name: _n, ...toolBody } = t;
        const pt = this.registry.prepareTool(p.key, toolKey, toolBody, tat);
        problems.push(...pt.problems);
        preparedTools.push(pt.value);
      }
      providers.push({ value: prepared.value, tools: preparedTools });
    }
    // Agents: validated against tools from this manifest first, then the database.
    const manifestTools = new Map<string, ToolInfo>();
    for (const { value, tools } of providers) {
      for (const t of tools) {
        manifestTools.set(t.key, { key: t.key, argsSchema: t.argsSchema, resultSchema: t.resultSchema, enabled: t.enabled, providerEnabled: value.enabled, ownerClientId: owner.id });
      }
    }
    // Agents may call agents defined in this same manifest (saved or not): the manifest's version wins.
    const manifestAgents = new Map<string, AgentInfo>();
    for (const a of manifest.agents) if (!manifestAgents.has(a.key)) manifestAgents.set(a.key, agentInfoFromBody(a.key, owner.id, a));
    const db = this.agents.dbLookup;
    const lookup: DefinitionLookup = {
      tool: async (key) => manifestTools.get(key) ?? (await db.tool(key)),
      agent: async (key) => manifestAgents.get(key) ?? (await db.agent(key)),
      callers: async (key) => [
        ...(await db.callers(key)).filter((k) => !manifestAgents.has(k)), // their calls are being replaced
        ...[...manifestAgents.values()].filter((a) => a.calls.includes(key)).map((a) => a.key),
      ],
    };
    const agents: PreparedAgent[] = [];
    for (const [i, a] of manifest.agents.entries()) {
      const at = `agents[${i}].`;
      const { key, ...body } = a;
      if (!AGENT_KEY_PATTERN.test(key)) problems.push(`${at}key: must be "<client>.<name>"`);
      else if (ownerOfAgentKey(key) !== owner.key) problems.push(`${at}key: "${key}" is outside namespace "${owner.key}"`);
      if (seen.has(key)) problems.push(`${at}key: "${key}" appears twice`);
      seen.add(key);
      const { problems: ap, prepared } = await this.agents.prepare(owner, key, body, lookup, at);
      problems.push(...ap);
      agents.push(prepared);
    }

    if (problems.length) throw invalid(problems);

    // Diff against what exists.
    const report: ApplyReport = { plan, created: [], updated: [], unchanged: [], notInManifest: [] };
    for (const { value, tools } of providers) {
      const existing = await this.repo.findProvider(value.key);
      classify(report, `provider ${value.key}`, existing && {
        kind: existing.kind, baseUrl: existing.baseUrl, secretRef: existing.secretRef, timeoutMs: existing.timeoutMs, enabled: existing.enabled,
      }, { kind: value.kind, baseUrl: value.baseUrl, secretRef: value.secretRef, timeoutMs: value.timeoutMs, enabled: value.enabled });
      for (const t of tools) {
        const et = await this.repo.findTool(t.key);
        classify(report, `tool ${t.key}`, et && {
          path: et.path, description: et.description, scope: et.scope, argsSchema: et.argsSchema,
          resultSchema: et.resultSchema, maxResultChars: et.maxResultChars, enabled: et.enabled,
        }, { path: t.path, description: t.description, scope: t.scope, argsSchema: t.argsSchema, resultSchema: t.resultSchema, maxResultChars: t.maxResultChars, enabled: t.enabled });
      }
    }
    for (const a of agents) report[a.outcome === 'created' ? 'created' : a.outcome === 'updated' ? 'updated' : 'unchanged'].push(`agent ${a.key}`);
    const ownedProviders = await this.repo.listProviders(owner.id);
    for (const p of ownedProviders) if (!seen.has(p.key)) report.notInManifest.push(`provider ${p.key}`);
    for (const t of await this.repo.listTools({ providerIds: ownedProviders.map((p) => p.id) })) {
      if (!seen.has(t.key)) report.notInManifest.push(`tool ${t.key}`);
    }
    for (const k of await this.agents.keysOf(owner.id)) if (!seen.has(k)) report.notInManifest.push(`agent ${k}`);

    if (!plan && report.created.length + report.updated.length > 0) {
      await this.repo.transaction(async (tx) => {
        for (const { value, tools } of providers) {
          const row = await this.repo.upsertProvider(value, tx);
          for (const t of tools) await this.repo.upsertTool({ ...t, providerId: row.id }, tx);
        }
        // After tools: agents resolve TOOL inputs by key inside the same transaction; called
        // agents are written before their callers (agent_calls references the child's row).
        for (const a of callOrder(agents)) await this.agents.write(tx, a, actor);
      });
    }
    return report;
  }
}

/** Children before parents (validation already rejected cycles). */
function callOrder(agents: PreparedAgent[]): PreparedAgent[] {
  const byKey = new Map(agents.map((a) => [a.key, a]));
  const out: PreparedAgent[] = [];
  const done = new Set<string>();
  const visit = (a: PreparedAgent) => {
    if (done.has(a.key)) return;
    done.add(a.key);
    for (const c of a.document.agents) {
      const child = byKey.get(c.agent);
      if (child) visit(child);
    }
    out.push(a);
  };
  agents.forEach(visit);
  return out;
}

function invalid(problems: string[]) {
  return new UnprocessableEntityException({ code: 'DEFINITION_INVALID', message: problems });
}

function classify(report: ApplyReport, label: string, before: Record<string, unknown> | undefined, after: Record<string, unknown>): void {
  if (!before) report.created.push(label);
  else if (stableJson(before) !== stableJson(after)) report.updated.push(label);
  else report.unchanged.push(label);
}
