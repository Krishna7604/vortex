import { Module } from '@nestjs/common';
import { ToolsModule } from '../tools/tools.module.js';
import { SecretsModule } from '../secrets/secrets.module.js';
import { AgentsModule } from '../agents/agents.module.js';
import { RegistryService } from './services/registry.service.js';
import { ManifestService } from './services/manifest.service.js';
import { CatalogService } from './services/catalog.service.js';
import { ToolTestService } from './services/tool-test.service.js';
import { GraphService } from './services/graph.service.js';
import { RegistryController } from './controllers/registry.controller.js';
import { CatalogController } from './controllers/catalog.controller.js';
import { SchemaController } from './controllers/schema.controller.js';

// Providers/tools/secrets/manifests, the definition schema and graph, for apps (/v1/registry, manage scope) and,
// via AdminModule, for the platform admin. One set of rules for both.
@Module({
  imports: [ToolsModule, SecretsModule, AgentsModule],
  controllers: [RegistryController, CatalogController, SchemaController],
  providers: [RegistryService, ManifestService, CatalogService, ToolTestService, GraphService],
  exports: [RegistryService, ManifestService, ToolTestService, GraphService, SecretsModule, AgentsModule],
})
export class RegistryModule {}
