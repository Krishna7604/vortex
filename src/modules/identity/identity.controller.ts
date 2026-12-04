import { Controller, Get, UseGuards } from '@nestjs/common';
import { ClientAuthGuard } from '../clients/client-auth.guard.js';
import { AdminAuthGuard } from '../../common/auth/admin-auth.guard.js';
import { CurrentClient } from '../../common/auth/current-client.decorator.js';
import type { AuthenticatedClient } from '../../common/auth/types/authenticated-client.type.js';

// Lets an app (or the admin) verify its credentials without side effects.
@Controller()
export class IdentityController {
  @Get('whoami')
  @UseGuards(ClientAuthGuard)
  whoami(@CurrentClient() client: AuthenticatedClient): { client: string; scopes: string[]; keyPrefix: string } {
    return { client: client.key, scopes: client.scopes, keyPrefix: client.keyPrefix };
  }

  @Get('admin/whoami')
  @UseGuards(AdminAuthGuard)
  adminWhoami(): { role: 'admin' } {
    return { role: 'admin' };
  }
}
