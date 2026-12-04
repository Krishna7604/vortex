import { Global, Module } from '@nestjs/common';
import { ClientsRepository } from './clients.repository.js';
import { ApiKeysService } from './services/api-keys.service.js';
import { ClientsService } from './services/clients.service.js';
import { ClientAuthGuard } from './client-auth.guard.js';

// Global: ClientAuthGuard (and its ApiKeysService) is used by controllers in many modules.
@Global()
@Module({
  providers: [ClientsRepository, ApiKeysService, ClientsService, ClientAuthGuard],
  exports: [ClientsRepository, ApiKeysService, ClientsService, ClientAuthGuard],
})
export class ClientsModule {}
