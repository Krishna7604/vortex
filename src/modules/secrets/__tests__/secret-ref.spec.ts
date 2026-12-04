import { SecretsService } from '../secrets.service.js';

describe('SecretsService.parseRef', () => {
  it.each([
    ['env:TOOLS_SECRET_X', { kind: 'env', name: 'TOOLS_SECRET_X' }],
    ['db:tool-signing', { kind: 'db', name: 'tool-signing' }],
  ])('parses %s', (ref, expected) => expect(SecretsService.parseRef(ref)).toEqual(expected));

  it.each(['TOOLS_SECRET_X', 'env:lowercase', 'db:Upper', 'db:', 'vault:x', 'env:'])('rejects %s', (ref) => {
    expect(SecretsService.parseRef(ref)).toBeNull();
  });
});
