import { Module } from '@nestjs/common';
import { AgentsModule } from '../agents/agents.module.js';
import { ToolsModule } from '../tools/tools.module.js';
import { GatewayModule } from '../gateway/gateway.module.js';
import { RuntimeService } from './services/runtime.service.js';
import { RunsQueryService } from './services/runs-query.service.js';
import { RunsController } from './controllers/runs.controller.js';

// Agent execution: POST /v1/runs, GET /v1/runs/:id (run scope).
@Module({
  imports: [AgentsModule, ToolsModule, GatewayModule],
  controllers: [RunsController],
  providers: [RuntimeService, RunsQueryService],
  exports: [RuntimeService],
})
export class RuntimeModule {}
