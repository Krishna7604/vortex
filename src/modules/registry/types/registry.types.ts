/** Who is changing the registry. Clients are confined to their own namespace. */
export type Actor = { kind: 'admin' } | { kind: 'client'; clientId: number; clientKey: string };

export interface ProviderView {
  key: string;
  owner: string;
  kind: string;
  baseUrl: string;
  secretRef: string | null;
  /** Whether secret_ref resolves right now. The secret itself is never returned. */
  secretAvailable: boolean;
  timeoutMs: number;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ToolView {
  key: string;
  provider: string;
  owner: string;
  path: string;
  description: string;
  scope: 'user' | 'service';
  argsSchema: unknown;
  resultSchema: unknown;
  maxResultChars: number;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/** Normalized, validated values ready to write. */
export interface PreparedProvider {
  key: string;
  ownerClientId: number;
  kind: 'http';
  baseUrl: string;
  secretRef: string;
  timeoutMs: number;
  enabled: boolean;
}

export interface PreparedTool {
  key: string;
  path: string;
  description: string;
  scope: 'user' | 'service';
  argsSchema: Record<string, unknown>;
  resultSchema: Record<string, unknown>;
  maxResultChars: number;
  enabled: boolean;
}

export interface ApplyReport {
  plan: boolean;
  created: string[];
  updated: string[];
  unchanged: string[];
  /** Existing resources of this client that the manifest doesn't mention (never deleted by apply). */
  notInManifest: string[];
}
