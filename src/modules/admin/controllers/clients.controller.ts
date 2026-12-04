import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { AdminAuthGuard } from '../../../common/auth/admin-auth.guard.js';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe.js';
import { ClientsService } from '../../clients/services/clients.service.js';
import type { ClientView } from '../../clients/services/clients.service.js';
import { ApiKeysService } from '../../clients/services/api-keys.service.js';
import type { IssuedKey } from '../../clients/types/clients.types.js';
import { SecretsService } from '../../secrets/secrets.service.js';
import { ManifestService } from '../../registry/services/manifest.service.js';
import { manifestBody, secretBody, secretNameParam } from '../../registry/dto/registry.dto.js';
import type { Manifest } from '../../registry/dto/registry.dto.js';
import type { ApplyReport } from '../../registry/types/registry.types.js';
import { clientBody, clientKeyParam, issueKeyBody } from '../dto/admin.dto.js';
import type { ClientBody, IssueKeyBody } from '../dto/admin.dto.js';

// Platform admin: onboard apps, issue/revoke their keys, and act on their behalf.
@Controller('admin')
@UseGuards(AdminAuthGuard)
export class ClientsController {
  constructor(
    private readonly clients: ClientsService,
    private readonly keys: ApiKeysService,
    private readonly secrets: SecretsService,
    private readonly manifests: ManifestService,
  ) {}

  @Put('clients/:key')
  upsert(@Param('key', new ZodValidationPipe(clientKeyParam)) key: string, @Body(new ZodValidationPipe(clientBody)) body: ClientBody): Promise<ClientView> {
    return this.clients.upsert(key, body);
  }

  @Get('clients')
  list(): Promise<ClientView[]> {
    return this.clients.list();
  }

  /** Includes the client's keys (prefix, scopes, usage), never key material. */
  @Get('clients/:key')
  get(@Param('key', new ZodValidationPipe(clientKeyParam)) key: string): Promise<ClientView> {
    return this.clients.get(key);
  }

  /** The plaintext key is in this response only. */
  @Post('clients/:key/keys')
  issueKey(@Param('key', new ZodValidationPipe(clientKeyParam)) key: string, @Body(new ZodValidationPipe(issueKeyBody)) body: IssueKeyBody): Promise<IssuedKey> {
    return this.clients.issueKey(key, body.scopes, { label: body.label, expiresAt: body.expiresAt });
  }

  @Delete('keys/:prefix')
  @HttpCode(204)
  async revoke(@Param('prefix') prefix: string): Promise<void> {
    await this.keys.revoke(prefix);
  }

  @Put('clients/:key/secrets/:name')
  async putSecret(
    @Param('key', new ZodValidationPipe(clientKeyParam)) key: string,
    @Param('name', new ZodValidationPipe(secretNameParam)) name: string,
    @Body(new ZodValidationPipe(secretBody)) body: { value: string },
  ): Promise<{ name: string; updatedAt: Date }> {
    const client = await this.clients.require(key);
    return this.secrets.put(client.id, name, body.value);
  }

  @Get('clients/:key/secrets')
  async listSecrets(@Param('key', new ZodValidationPipe(clientKeyParam)) key: string): Promise<{ name: string; updatedAt: Date }[]> {
    const client = await this.clients.require(key);
    return this.secrets.listNames(client.id);
  }

  /** Apply a manifest for any client (`manifest.client` names it). `?plan=1` = diff only. */
  @Put('apply')
  apply(@Body(new ZodValidationPipe(manifestBody)) manifest: Manifest, @Query('plan') plan?: string): Promise<ApplyReport> {
    return this.manifests.apply({ kind: 'admin' }, manifest, plan === '1' || plan === 'true');
  }
}
