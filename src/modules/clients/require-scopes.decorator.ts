import { SetMetadata } from '@nestjs/common';
import type { KeyScope } from './types/clients.types.js';

export const REQUIRED_SCOPES_METADATA = 'vortex:required-scopes';

/** The route needs a key holding ANY of these scopes. Without the decorator, any valid key passes. */
export const RequireScopes = (...scopes: KeyScope[]) => SetMetadata(REQUIRED_SCOPES_METADATA, scopes);
