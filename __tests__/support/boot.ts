// Shared e2e boot: the real app (same configureApp as main.ts) against local
// Postgres, with a throwaway admin key. Call before anything imports AppModule.
import { randomBytes } from 'node:crypto';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { inArray } from 'drizzle-orm';
import { hashKey } from '../../src/common/auth/key-hash.js';

export async function bootApp() {
  const adminKey = `vx_admin_${randomBytes(16).toString('hex')}`;
  // dotenv never overrides existing variables, so these win over .env.
  process.env.ADMIN_KEY_HASH = hashKey(adminKey);
  process.env.SECRETS_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');

  const { AppModule } = await import('../../src/app.module.js');
  const { configureApp } = await import('../../src/bootstrap.js');
  const { DRIZZLE } = await import('../../src/modules/database/constants/database.constants.js');
  const schema = await import('../../src/modules/database/schema.js');
  type Database = import('../../src/modules/database/types/database.types.js').Database;

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.init();
  const db = app.get<Database>(DRIZZLE);
  const http = () => request(app.getHttpServer());
  const asAdmin = { Authorization: `Bearer ${adminKey}` };
  const created: string[] = [];

  /** Creates a client and returns keys for the requested scopes. Removed by cleanup(). */
  async function makeClient(prefix: string, scopes: ('run' | 'manage')[][] = [['run', 'manage']]) {
    const key = `${prefix}${randomBytes(3).toString('hex')}`;
    await http().put(`/v1/admin/clients/${key}`).set(asAdmin).send({ name: `e2e ${key}` }).expect(200);
    created.push(key);
    const keys: string[] = [];
    for (const s of scopes) {
      const res = await http().post(`/v1/admin/clients/${key}/keys`).set(asAdmin).send({ scopes: s }).expect(201);
      keys.push(res.body.key);
    }
    return { key, keys, auth: (i = 0) => ({ Authorization: `Bearer ${keys[i]}` }) };
  }

  /** Deletes everything owned by clients created in this run (query builder only). */
  async function cleanup() {
    if (created.length) {
      const clients = await db.query.clients.findMany({ where: inArray(schema.clients.key, created) });
      const ids = clients.map((c) => c.id);
      if (ids.length) {
        const providers = await db.query.toolProviders.findMany({ where: inArray(schema.toolProviders.ownerClientId, ids) });
        const pids = providers.map((p) => p.id);
        if (pids.length) {
          await db.delete(schema.tools).where(inArray(schema.tools.providerId, pids));
          await db.delete(schema.toolProviders).where(inArray(schema.toolProviders.id, pids));
        }
        await db.delete(schema.clients).where(inArray(schema.clients.id, ids)); // cascades keys + secrets
      }
    }
    await app.close();
  }

  return { app, db, schema, http, asAdmin, makeClient, cleanup };
}
