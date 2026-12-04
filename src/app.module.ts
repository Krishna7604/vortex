import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateEnv } from './common/config/env.schema.js';
import { LoggerMiddleware } from './common/middleware/logger.middleware.js';
import { DatabaseModule } from './modules/database/database.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { IdentityModule } from './modules/identity/identity.module.js';
import { ClientsModule } from './modules/clients/clients.module.js';
import { ToolsModule } from './modules/tools/tools.module.js';
import { RegistryModule } from './modules/registry/registry.module.js';
import { AdminModule } from './modules/admin/admin.module.js';
import { RuntimeModule } from './modules/runtime/runtime.module.js';
import { SessionsModule } from './modules/sessions/sessions.module.js';

@Module({
  imports: [
    // Loads .env (if present), then validates + transforms it once at boot.
    // Bad config fails startup instead of failing the first request.
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    DatabaseModule,
    ClientsModule,
    HealthModule,
    IdentityModule,
    ToolsModule,
    RegistryModule,
    RuntimeModule,
    SessionsModule,
    AdminModule,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(LoggerMiddleware).forRoutes('{*splat}');
  }
}
