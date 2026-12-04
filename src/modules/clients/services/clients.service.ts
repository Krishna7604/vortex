import { Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { ClientsRepository } from '../clients.repository.js';
import { ApiKeysService } from './api-keys.service.js';
import { CLIENT_KEY_PATTERN, RESERVED_CLIENT_KEYS } from '../constants/clients.constants.js';
import type { Client, IssuedKey, KeyScope } from '../types/clients.types.js';

export interface ClientView {
  key: string;
  name: string;
  status: 'ACTIVE' | 'SUSPENDED';
  createdAt: Date;
  updatedAt: Date;
  keys?: { prefix: string; scopes: KeyScope[]; label: string | null; createdAt: Date; lastUsedAt: Date | null; expiresAt: Date | null; revokedAt: Date | null }[];
}

@Injectable()
export class ClientsService {
  constructor(
    private readonly repo: ClientsRepository,
    private readonly keys: ApiKeysService,
  ) {}

  async upsert(key: string, body: { name: string; status: 'ACTIVE' | 'SUSPENDED' }): Promise<ClientView> {
    const problems: string[] = [];
    if (!CLIENT_KEY_PATTERN.test(key)) problems.push('key: 2-32 lowercase letters/digits, starting with a letter, no "-"');
    if (RESERVED_CLIENT_KEYS.includes(key)) problems.push(`key: "${key}" is reserved`);
    if (problems.length) throw new UnprocessableEntityException({ code: 'DEFINITION_INVALID', message: problems });
    const row = await this.repo.upsert({ key, ...body });
    // A suspension must take effect on the next request, not after the cache TTL.
    this.keys.forgetClient(row.id);
    return view(row);
  }

  async list(): Promise<ClientView[]> {
    return (await this.repo.list()).map(view);
  }

  async get(key: string): Promise<ClientView> {
    const row = await this.require(key);
    const keys = await this.repo.listKeys(row.id);
    return {
      ...view(row),
      keys: keys.map((k) => ({
        prefix: k.prefix,
        scopes: k.scopes,
        label: k.label,
        createdAt: k.createdAt,
        lastUsedAt: k.lastUsedAt,
        expiresAt: k.expiresAt,
        revokedAt: k.revokedAt,
      })),
    };
  }

  async issueKey(clientKey: string, scopes: KeyScope[], opts: { label?: string; expiresAt?: Date }): Promise<IssuedKey> {
    const row = await this.require(clientKey);
    return this.keys.issue(row.id, scopes, opts);
  }

  async require(key: string): Promise<Client> {
    const row = await this.repo.findByKey(key);
    if (!row) throw new NotFoundException({ code: 'CLIENT_NOT_FOUND', message: `No client "${key}"` });
    return row;
  }

  find(key: string): Promise<Client | undefined> {
    return this.repo.findByKey(key);
  }
}

function view(c: Client): ClientView {
  return { key: c.key, name: c.name, status: c.status, createdAt: c.createdAt, updatedAt: c.updatedAt };
}
