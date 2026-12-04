import { ownerOfProviderKey, RegistryService } from '../services/registry.service.js';
import { SchemaValidatorService } from '../../tools/services/schema-validator.service.js';
import { PROVIDER_KEY_PATTERN, TOOL_KEY_PATTERN } from '../../tools/constants/tools.constants.js';

describe('namespaces', () => {
  it('the owner of a provider key is the part before the first "-"', () => {
    expect(ownerOfProviderKey('mailmole')).toBe('mailmole');
    expect(ownerOfProviderKey('mailmole-crm')).toBe('mailmole');
    expect(ownerOfProviderKey('mailmole-crm-eu')).toBe('mailmole');
  });

  it('key patterns', () => {
    expect(PROVIDER_KEY_PATTERN.test('mailmole-crm')).toBe(true);
    expect(PROVIDER_KEY_PATTERN.test('Mailmole')).toBe(false);
    expect(PROVIDER_KEY_PATTERN.test('mailmole.x')).toBe(false);
    expect(TOOL_KEY_PATTERN.test('mailmole.threads.get')).toBe(true);
    expect(TOOL_KEY_PATTERN.test('mailmole-crm.contacts.find')).toBe(true);
    expect(TOOL_KEY_PATTERN.test('mailmole')).toBe(false);
  });
});

describe('RegistryService.prepareTool', () => {
  const svc = new RegistryService({} as never, new SchemaValidatorService(), {} as never, {} as never, {} as never);
  const base = {
    path: '/x',
    description: 'A tool for the rules test.',
    scope: 'user' as const,
    argsSchema: { type: 'object' },
    resultSchema: { type: 'object' },
    maxResultChars: 1000,
    enabled: true,
  };

  it('accepts a valid tool', () => expect(svc.prepareTool('acme', 'acme.x', base).problems).toEqual([]));

  it.each(['userId', 'user_id', 'subject', 'tenantId', 'clientKey', 'accountId'])('rejects identity-like arg "%s"', (name) => {
    const { problems } = svc.prepareTool('acme', 'acme.x', { ...base, argsSchema: { type: 'object', properties: { [name]: {} } } });
    expect(problems.join()).toMatch(/looks like a user identity/);
  });

  it('prefixes problems with their manifest path', () => {
    const { problems } = svc.prepareTool('acme', 'other.x', { ...base, argsSchema: { type: 'string' } }, 'providers[0].tools[2].');
    expect(problems).toEqual([
      'providers[0].tools[2].key: must start with "acme."',
      'providers[0].tools[2].argsSchema: top-level "type" must be "object" (LLM tool parameters are objects)',
    ]);
  });
});
