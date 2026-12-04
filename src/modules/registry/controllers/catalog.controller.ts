import { Controller, Get, UseGuards } from '@nestjs/common';
import { ClientAuthGuard } from '../../clients/client-auth.guard.js';
import { CurrentClient } from '../../../common/auth/current-client.decorator.js';
import type { AuthenticatedClient } from '../../../common/auth/types/authenticated-client.type.js';
import { CatalogService } from '../services/catalog.service.js';
import type { Catalog } from '../services/catalog.service.js';

/** Any valid key (run or manage): what this app may use, with schemas. */
@Controller('catalog')
@UseGuards(ClientAuthGuard)
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  get(@CurrentClient() client: AuthenticatedClient): Promise<Catalog> {
    return this.catalog.forClient(client);
  }
}
