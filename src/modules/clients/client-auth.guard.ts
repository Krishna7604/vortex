import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { bearerToken } from '../../common/auth/key-hash.js';
import { REQUEST_CLIENT_PROPERTY } from '../../common/auth/constants/auth.constants.js';
import type { RequestWithClient } from '../../common/auth/types/authenticated-client.type.js';
import { ApiKeysService } from './services/api-keys.service.js';
import { REQUIRED_SCOPES_METADATA } from './require-scopes.decorator.js';
import type { KeyScope } from './types/clients.types.js';

// Authenticates an app by its API key (database-backed) and enforces route scopes.
// 401: missing/unknown/revoked/expired key. 403: valid key but suspended client or missing scope.
@Injectable()
export class ClientAuthGuard implements CanActivate {
  constructor(
    private readonly keys: ApiKeysService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<RequestWithClient>();
    const token = bearerToken(req.headers.authorization);
    if (!token) throw new UnauthorizedException({ code: 'UNAUTHORIZED', message: 'Missing Bearer API key' });

    const key = await this.keys.resolve(token);
    const now = Date.now();
    if (!key || key.revokedAt || (key.expiresAt && key.expiresAt.getTime() <= now)) {
      throw new UnauthorizedException({ code: 'UNAUTHORIZED', message: 'Invalid API key' });
    }
    if (key.client.status !== 'ACTIVE') {
      throw new ForbiddenException({ code: 'CLIENT_SUSPENDED', message: `Client "${key.client.key}" is suspended` });
    }
    const required = this.reflector.getAllAndOverride<KeyScope[] | undefined>(REQUIRED_SCOPES_METADATA, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (required?.length && !required.some((s) => key.scopes.includes(s))) {
      throw new ForbiddenException({ code: 'SCOPE_REQUIRED', message: `This route needs a key with scope: ${required.join(' or ')}` });
    }

    this.keys.touch(key);
    req[REQUEST_CLIENT_PROPERTY] = { id: key.client.id, key: key.client.key, scopes: key.scopes, keyPrefix: key.prefix };
    return true;
  }
}
