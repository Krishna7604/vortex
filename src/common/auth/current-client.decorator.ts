import { createParamDecorator, ExecutionContext, InternalServerErrorException } from '@nestjs/common';
import { REQUEST_CLIENT_PROPERTY } from './constants/auth.constants.js';
import type { AuthenticatedClient, RequestWithClient } from './types/authenticated-client.type.js';

/** The authenticated client. Only valid on routes guarded by ClientAuthGuard. */
export const CurrentClient = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthenticatedClient => {
  const client = ctx.switchToHttp().getRequest<RequestWithClient>()[REQUEST_CLIENT_PROPERTY];
  if (!client) {
    // Programmer error: decorator used without the guard.
    throw new InternalServerErrorException('CurrentClient used on a route without ClientAuthGuard');
  }
  return client;
});
