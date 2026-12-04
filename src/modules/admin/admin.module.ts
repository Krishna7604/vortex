import { Module } from '@nestjs/common';
import { RegistryModule } from '../registry/registry.module.js';
import { RuntimeModule } from '../runtime/runtime.module.js';
import { ClientsController } from './controllers/clients.controller.js';
import { RegistryAdminController } from './controllers/registry-admin.controller.js';

// /v1/admin/*: the platform admin (env ADMIN_KEY_HASH). Onboards clients and
// keys; reaches every client's registry through the same RegistryService.
@Module({
  imports: [RegistryModule, RuntimeModule],
  controllers: [ClientsController, RegistryAdminController],
})
export class AdminModule {}
