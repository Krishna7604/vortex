// Vortex Learn: the chapter list. One entry per chapter, in reading order.
// Adding a chapter = copy ../_template.html, then add an entry here (docs/learn/README.md).
// status: 'done' (built + explained) | 'plan' (a design/decision chapter) | 'next' (not built yet, no page)
window.VORTEX_CHAPTERS = [
  { group: 'Start here' },
  { id: 'index', file: 'index.html', num: '··', title: 'The map', status: 'plan', date: '', summary: 'The whole system on one page, the timeline and the vocabulary.' },

  { group: 'Why and what' },
  { id: '00-origin', file: '00-origin.html', num: '00', title: 'Why Vortex exists', status: 'plan', date: '2026-11-18 → 20',
    summary: 'MailMole needed AI in many places. From one in-app plan to a separate, generic agent platform: definitions as data, tools from apps.' },

  { group: 'v1: agents with tools' },
  { id: '01-phase0', file: '01-phase0.html', num: '01', title: 'Phase 0: scaffold + tables', status: 'done', date: '2026-11-20',
    summary: 'NestJS + Drizzle + Postgres skeleton, keys, the first 8 tables and how a run will use them.' },
  { id: '02-phase1-tools', file: '02-phase1-tools.html', num: '02', title: 'Phase 1: tools', status: 'done', date: '2026-11-20',
    summary: 'Apps register tools; Vortex calls them with HMAC-signed requests. Admin module. No raw SQL.' },
  { id: '03-phase1_5', file: '03-phase1_5-generalization.html', num: '03', title: 'Phase 1.5: any app', status: 'done', date: '2026-11-21',
    summary: 'From "two known apps" to N clients: namespaces, scoped keys, manifests, one access policy, secrets per client.' },
  { id: '04-phase2', file: '04-phase2-agents.html', num: '04', title: 'Phase 2: agents with inputs', status: 'done', date: '2026-11-21',
    summary: 'LLM gateway, agent definitions as data, input resolution, injection guard, output validation, runs.' },
  { id: '05-phase3', file: '05-phase3-ondemand.html', num: '05', title: 'Phase 3: on-demand tools', status: 'done', date: '2026-11-21',
    summary: 'The model decides which tools to call. The full end-to-end flow of a run.' },
  { id: '06-migration', file: '06-mailmole-migration.html', num: '06', title: 'MailMole moves its AI to Vortex', status: 'done', date: '2026-11-21',
    summary: 'Five MailMole AI features became Vortex agents; how mailbox chat and Mole fit.' },

  { group: 'Stream agents' },
  { id: '07-stream-plan', file: '07-stream-plan.html', num: '07', title: 'The stream-agents plan', status: 'plan', date: '2026-11-21',
    summary: 'One chat, agents calling agents, sessions, artifacts. The decisions behind S1 to S5.' },
  { id: '08-s1', file: '08-s1-streaming.html', num: '08', title: 'S1: streaming', status: 'done', date: '2026-11-21',
    summary: 'Server-Sent Events from model to app: run events, the emitter, MailMole proxying the stream.' },
  { id: '09-s2', file: '09-s2-agent-calls.html', num: '09', title: 'S2: agents call agents', status: 'done', date: '2026-11-21',
    summary: 'Sub-runs exposed like tools: cycles, depth, shared budget, deadline, cancellation, recording.' },
  { id: '10-s3', file: '10-s3-sessions.html', num: '10', title: 'S3: sessions + CHAT', status: 'done', date: '2026-11-22 → 23',
    summary: 'Conversations: turns, memory window, encrypted transcript, retention, locking, cancellation.' },
  { id: '11-s4', file: '11-s4-artifacts.html', num: '11', title: 'S4: artifacts', status: 'done', date: '2026-11-24',
    summary: 'One call result, two audiences: the model gets text, the app gets typed data to render as cards.' },

  { id: '12-s5', file: '12-s5-definition-schema.html', num: '12', title: 'S5: definition schema + graph', status: 'done', date: '2026-11-25',
    summary: 'For editors: JSON Schema generated from zod, validate without saving, the definition graph and impact focus.' },

  { group: 'Next' },
  { id: '13-mailbox-chat', file: null, num: '13', title: 'MailMole mailbox chat', status: 'next', date: '',
    summary: 'messages.search tool, SSE proxy, chat UI with cards, mailmole.mailbox-assistant.' },
];
