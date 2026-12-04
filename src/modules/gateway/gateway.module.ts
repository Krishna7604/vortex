import { Module } from '@nestjs/common';
import { LlmGatewayService } from './services/llm-gateway.service.js';

@Module({
  providers: [LlmGatewayService],
  exports: [LlmGatewayService],
})
export class GatewayModule {}
