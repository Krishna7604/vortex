import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import type { Env } from '../config/env.schema.js';
import { bearerToken, hashKey, safeEqualHex } from './key-hash.js';

// Admin API (/v1/admin/*): a single admin key, separate from client keys.
// Client keys never pass this guard and the admin key never passes ClientAuthGuard.
// If ADMIN_KEY_HASH is unset, every admin request is rejected.
@Injectable()
export class AdminAuthGuard implements CanActivate {
  constructor(private readonly config: ConfigService<Env, true>) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const token = bearerToken(req.headers.authorization);
    const expected = this.config.get('ADMIN_KEY_HASH', { infer: true });
    if (!token || !expected || !safeEqualHex(hashKey(token), expected)) {
      throw new UnauthorizedException({ code: 'UNAUTHORIZED', message: 'Admin key required' });
    }
    return true;
  }
}
