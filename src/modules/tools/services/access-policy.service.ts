import { Injectable } from '@nestjs/common';
import type { ToolWithProvider } from '../types/tool-records.types.js';

// THE place that decides whether a client may use a tool. Used by the executor
// on every call; from Phase 2 also by the agent save validator and the catalog.
//
// Today: owner only. Sharing (grants, platform providers) will be added here,
// and only together with subject links, so a user id from one app is never
// sent to another app's user-scoped tool (plans/platform-generalization.md G3+G6).
@Injectable()
export class AccessPolicy {
  canUseTool(clientId: number, tool: ToolWithProvider): boolean {
    return this.canUseOwnedBy(clientId, tool.provider.ownerClientId);
  }

  /** Same decision from the owner id alone (agent save validation, manifests). */
  canUseOwnedBy(clientId: number, ownerClientId: number): boolean {
    return ownerClientId === clientId;
  }
}
