import { canonicalString, signToolRequest } from '../tool-signature.js';

// Published test vector (docs/tool-contract.md). MailMole's verifier tests use
// the same values: if either side changes the algorithm, both suites fail.
export const TEST_VECTOR = {
  secret: 'vortex-test-vector-secret-0123456789abcdef',
  timestamp: 1763600000,
  callId: '00000000-0000-4000-8000-000000000001',
  client: 'mailmole',
  subject: 'user:42',
  toolKey: 'mailmole.threads.get',
  body: Buffer.from('{"threadId":881,"maxMessages":5}', 'utf8'),
  bodySha256: '6b206ee60ee2af2629ac26f454a47c21d7f5f7abacd587b6a9071b5ce46a99ea',
  signature: 'v1=a802c02898900fef1a614f4527e577d70f87413ea57517693288362b9f46885c',
};

describe('tool signature', () => {
  const { bodySha256, signature, ...input } = TEST_VECTOR;

  it('matches the published test vector', () => {
    expect(signToolRequest(input)).toBe(signature);
  });

  it('uses the documented canonical string', () => {
    const { secret: _secret, ...rest } = input;
    expect(canonicalString(rest)).toBe(
      ['v1', '1763600000', input.callId, 'mailmole', 'user:42', 'mailmole.threads.get', bodySha256].join('\n'),
    );
  });

  it.each([
    ['timestamp', { timestamp: 1763600001 }],
    ['callId', { callId: '00000000-0000-4000-8000-000000000002' }],
    ['client', { client: 'exprof' }],
    ['subject', { subject: 'user:43' }],
    ['toolKey', { toolKey: 'mailmole.threads.search' }],
    ['body (one byte)', { body: Buffer.from('{"threadId":882,"maxMessages":5}', 'utf8') }],
    ['secret', { secret: 'another-secret-another-secret-another-secret' }],
  ])('changes when %s changes', (_, change) => {
    expect(signToolRequest({ ...input, ...change })).not.toBe(signature);
  });
});
