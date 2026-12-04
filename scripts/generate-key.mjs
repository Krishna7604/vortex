#!/usr/bin/env node
// Generates the platform ADMIN key and the hash for .env (ADMIN_KEY_HASH).
// App (client) keys are issued by the admin API: POST /v1/admin/clients/:key/keys
//   npm run keys:generate
import { createHash, randomBytes } from 'node:crypto';

const key = `vx_admin_${randomBytes(32).toString('base64url')}`;
const hash = createHash('sha256').update(key, 'utf8').digest('hex');
console.log(`admin key (shown once, keep it safe):\n  ${key}\n\n.env:\n  ADMIN_KEY_HASH=${hash}`);
