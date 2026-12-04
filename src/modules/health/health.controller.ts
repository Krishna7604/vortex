import { Controller, Get } from '@nestjs/common';
import { HealthService } from './health.service.js';
import type { HealthReport } from './types/health.types.js';

// Unauthenticated on purpose: used by Docker/orchestrator health checks.
// Reveals only up/down, never config.
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get()
  check(): Promise<HealthReport> {
    return this.health.check();
  }
}
