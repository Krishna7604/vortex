import type { clients, toolProviders, tools } from '../../database/schema.js';

export type Provider = typeof toolProviders.$inferSelect;
export type NewProvider = typeof toolProviders.$inferInsert;
export type Tool = typeof tools.$inferSelect;
export type NewTool = typeof tools.$inferInsert;
type ClientRow = typeof clients.$inferSelect;
export type ProviderWithOwner = Provider & { owner: ClientRow };
export type ToolWithProvider = Tool & { provider: ProviderWithOwner };
