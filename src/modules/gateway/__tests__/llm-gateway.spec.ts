import { LlmGatewayService } from '../services/llm-gateway.service.js';
import { LlmUnavailableError } from '../llm.errors.js';

function gateway(env: Record<string, string>) {
  const config = { get: (k: string) => env[k] };
  return new LlmGatewayService(config as never);
}

describe('LlmGatewayService.chain', () => {
  it('uses LLM_PROVIDER then fallbacks, skipping unknown, duplicate and unconfigured providers', () => {
    const g = gateway({ LLM_PROVIDER: 'openai', LLM_FALLBACK_PROVIDERS: 'nope, openai, bedrock, zen', OPENAI_API_KEY: 'k', BEDROCK_API_KEY: 'k' });
    expect(g.chain().map((p) => p.name)).toEqual(['openai', 'bedrock']);
  });

  it('tool requests only use tool-capable providers (zen is not)', () => {
    const g = gateway({ LLM_PROVIDER: 'zen', LLM_FALLBACK_PROVIDERS: 'openai', ZEN_API_KEY: 'k', OPENAI_API_KEY: 'k' });
    expect(g.chain().map((p) => p.name)).toEqual(['zen', 'openai']);
    expect(g.chain(undefined, true).map((p) => p.name)).toEqual(['openai']);
    expect(g.chain('zen', true)).toEqual([]);
  });

  it('a pinned provider replaces the chain', () => {
    const g = gateway({ LLM_PROVIDER: 'openai', OPENAI_API_KEY: 'k', BEDROCK_API_KEY: 'k' });
    expect(g.chain('bedrock').map((p) => p.name)).toEqual(['bedrock']);
  });

  it('production allows only retention "none" providers', () => {
    const env = { LLM_PROVIDER: 'zen', LLM_FALLBACK_PROVIDERS: 'openrouter,bedrock', ZEN_API_KEY: 'k', OPENROUTER_API_KEY: 'k', BEDROCK_API_KEY: 'k' };
    expect(gateway(env).chain().map((p) => p.name)).toEqual(['zen', 'openrouter', 'bedrock']);
    expect(gateway({ ...env, NODE_ENV: 'production' }).chain().map((p) => p.name)).toEqual(['bedrock']);
    expect(gateway({ ...env, NODE_ENV: 'production' }).isAllowed('zen')).toBe(false);
  });
});

describe('LlmGatewayService.complete', () => {
  it('falls back to the next provider and reports every failed attempt when all fail', async () => {
    const g = gateway({ LLM_PROVIDER: 'openai', LLM_FALLBACK_PROVIDERS: 'zen', OPENAI_API_KEY: 'k', ZEN_API_KEY: 'k' });
    const [first, second] = g.chain();
    vi.spyOn(first, 'complete').mockRejectedValue(new Error('HTTP 500'));
    vi.spyOn(second, 'complete').mockResolvedValue({ text: 'ok', toolCalls: [], model: 'm', promptTokens: 1, completionTokens: 2 });
    const res = await g.complete({ messages: [], json: false, deadline: Date.now() + 5000 });
    expect(res).toMatchObject({ text: 'ok', provider: 'zen' });

    vi.spyOn(second, 'complete').mockRejectedValue(new Error('timeout'));
    const err = await g.complete({ messages: [], json: false, deadline: Date.now() + 5000 }).catch((e) => e);
    expect(err).toBeInstanceOf(LlmUnavailableError);
    expect(err.attempts.map((a: { provider: string }) => a.provider)).toEqual(['openai', 'zen']);
  });

  it('fails fast with no usable provider', async () => {
    await expect(gateway({}).complete({ messages: [], json: false, deadline: Date.now() + 1000 })).rejects.toBeInstanceOf(LlmUnavailableError);
  });
});
