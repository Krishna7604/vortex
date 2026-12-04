import type { Request } from 'express';
import type { REQUEST_CLIENT_PROPERTY } from '../constants/auth.constants.js';

/** The calling app, resolved from its API key by ClientAuthGuard. */
export interface AuthenticatedClient {
  id: number;
  /** Client key, e.g. 'mailmole'. Also its namespace. */
  key: string;
  scopes: ('run' | 'manage')[];
  /** Which key was used (for logs/audit), never the key itself. */
  keyPrefix: string;
}

export type RequestWithClient = Request & {
  [REQUEST_CLIENT_PROPERTY]?: AuthenticatedClient;
};
