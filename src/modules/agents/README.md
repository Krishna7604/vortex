# agents

Agent definitions (no execution: see `../runtime`).

- `services/agent-validator.service.ts`: save-time rules (plan § 7 checks 1–8, plus agent calls and kinds: CHAT needs TEXT + the encryption key, only TASK agents are callable, `memory` defaults; `surface` kind/idPath, surfaced agents must be JSON), all problems at once, normalized document. Lookups (`DefinitionLookup`: tools, agents, callers) come from the DB or a manifest overlaid on it.
- `services/agents.service.ts`: namespace/owner, prepare (validate + diff vs current revision), write, get/list, `check` (validate without saving).
- `services/definition-schema.service.ts`: the editor schema response (JSON Schema + rules + defaults + this Vortex's providers).
- `definition/definition-schema.ts`: JSON Schema generated from `dto/agent.dto.ts` (whose `.meta()` holds field docs and pattern hints) + `DEFINITION_RULES`.
- `definition/definition-graph.ts`: pure graph builder (nodes, typed edges, warnings) and `focusGraph` (what a node uses / what uses it, `affectedAgents`); types in `types/graph.types.ts`.
- `agents.repository.ts`: agent + inputs + revision snapshot in one transaction; runtime loader with inputs. `snapshot()` fills fields added after a revision was saved (`constants/` `SNAPSHOT_FIELD_DEFAULTS`).
- `definition/capability.ts`: what a calling model sees for an agent (description + generated Takes/Returns line, USER inputs as parameters).
- `definition/call-graph.ts`: save-time agent-call checks (no cycles, depth ≤ 3 counting callers above).
- `definition/id-path.ts`: artifact `idPath` (`$`, `.field`, `[*]`): parse, check against a result schema at save time, collect ids at run time.
- `definition/template.ts` (`{{input.x}}`, never evaluated), `definition/args-mapping.ts` (`$from` refs, typed), `definition/dependency-graph.ts` (layers / cycles).
- `dto/`, `types/`, `constants/`, `__tests__/`.
