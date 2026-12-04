import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BedrockProvider } from '../providers/bedrock.provider.js';
import { OpenAiCompatibleProvider } from '../providers/openai-compatible.provider.js';
import {
  KNOWN_LLM_PROVIDERS,
  LLM_CALL_TIMEOUT_MS,
  LLM_DEFAULT_MAX_TOKENS,
  LLM_DEFAULT_TEMPERATURE,
  OPENAI_DEFAULT_BASE_URL,
  OPENAI_DEFAULT_MODEL,
  OPENROUTER_BASE_URL,
  OPENROUTER_DEFAULT_MODEL,
  ZEN_BASE_URL,
  ZEN_DEFAULT_MODEL,
} from '../constants/llm.constants.js';
import { LlmAbortedError, LlmStreamBrokenError, LlmUnavailableError } from '../llm.errors.js';
import type { CompleteRequest, CompleteResult, LlmProvider, LlmProviderName, ProviderInfo } from '../types/llm.types.js';

// Single entry point to LLMs for the whole platform. Chain = agent-pinned
// provider, or LLM_PROVIDER + LLM_FALLBACK_PROVIDERS from env. Skips providers
// that aren't configured, and in production any provider whose retention isn't
// 'none'. Never logs prompts or outputs.
@Injectable()
export class LlmGatewayService {
  private readonly logger = new Logger('LlmGateway');
  private readonly providers: Map<LlmProviderName, LlmProvider>;

  constructor(private readonly config: ConfigService) {
    const list: LlmProvider[] = [
      new BedrockProvider(config),
      new OpenAiCompatibleProvider(
        { name: 'openai', capabilities: { jsonMode: true, tools: true, stream: true, retention: 'none' }, apiKeyEnv: 'OPENAI_API_KEY', modelEnv: 'OPENAI_MODEL', baseUrlEnv: 'OPENAI_BASE_URL', defaultBaseUrl: OPENAI_DEFAULT_BASE_URL, defaultModel: OPENAI_DEFAULT_MODEL },
        config,
      ),
      new OpenAiCompatibleProvider(
        { name: 'openrouter', capabilities: { jsonMode: true, tools: true, stream: true, retention: 'varies' }, apiKeyEnv: 'OPENROUTER_API_KEY', modelEnv: 'OPENROUTER_MODEL', defaultBaseUrl: OPENROUTER_BASE_URL, defaultModel: OPENROUTER_DEFAULT_MODEL, extraHeaders: { 'x-title': 'Vortex' } },
        config,
      ),
      new OpenAiCompatibleProvider(
        { name: 'zen', capabilities: { jsonMode: true, tools: false, stream: true, retention: 'may-train' }, apiKeyEnv: 'ZEN_API_KEY', modelEnv: 'ZEN_MODEL', defaultBaseUrl: ZEN_BASE_URL, defaultModel: ZEN_DEFAULT_MODEL },
        config,
      ),
    ];
    this.providers = new Map(list.map((p) => [p.name, p]));
  }

  private get production(): boolean {
    return this.config.get<string>('NODE_ENV') === 'production';
  }

  /** Allowed = configured and (outside production, or retention 'none'). */
  private allowed(p: LlmProvider): boolean {
    return p.isConfigured() && (!this.production || p.capabilities.retention === 'none');
  }

  describe(): ProviderInfo[] {
    return [...this.providers.values()].map((p) => ({
      name: p.name,
      configured: p.isConfigured(),
      allowed: this.allowed(p),
      defaultModel: p.defaultModel,
      capabilities: p.capabilities,
    }));
  }

  isKnown(name: string): name is LlmProviderName {
    return (KNOWN_LLM_PROVIDERS as readonly string[]).includes(name);
  }

  isAllowed(name: LlmProviderName): boolean {
    const p = this.providers.get(name);
    return Boolean(p && this.allowed(p));
  }

  /** Usable providers in order for a request (empty = nothing can serve it). With needTools, only tool-capable ones. */
  chain(pinned?: LlmProviderName, needTools = false): LlmProvider[] {
    const names = pinned
      ? [pinned]
      : [this.config.get<string>('LLM_PROVIDER') || 'bedrock', ...(this.config.get<string>('LLM_FALLBACK_PROVIDERS') ?? '').split(',')];
    const seen = new Set<string>();
    const out: LlmProvider[] = [];
    for (const raw of names) {
      const name = raw.trim();
      if (!name || seen.has(name) || !this.isKnown(name)) continue;
      seen.add(name);
      const p = this.providers.get(name)!;
      if (this.allowed(p) && (!needTools || p.capabilities.tools)) out.push(p);
    }
    return out;
  }

  async complete(req: CompleteRequest): Promise<CompleteResult> {
    const needTools = Boolean(req.tools?.length);
    const chain = this.chain(req.provider, needTools);
    const attempts: { provider: string; error: string; ms: number }[] = [];
    if (chain.length === 0) {
      throw new LlmUnavailableError(needTools ? 'No configured LLM provider supports tool calling' : 'No LLM provider is configured and allowed', attempts);
    }

    for (const provider of chain) {
      const remaining = req.deadline - Date.now();
      if (remaining <= 0) break;
      const started = Date.now();
      try {
        const res = await provider.complete({
          messages: req.messages,
          json: req.json,
          tools: req.tools,
          model: req.model ?? provider.defaultModel,
          temperature: req.temperature ?? LLM_DEFAULT_TEMPERATURE,
          maxTokens: req.maxTokens ?? LLM_DEFAULT_MAX_TOKENS,
          timeoutMs: Math.min(LLM_CALL_TIMEOUT_MS, remaining),
          signal: req.signal,
        });
        return { ...res, provider: provider.name, ms: Date.now() - started };
      } catch (e) {
        if (e instanceof LlmAbortedError) throw e;
        const error = e instanceof Error ? e.message : String(e);
        attempts.push({ provider: provider.name, error, ms: Date.now() - started });
        this.logger.warn(`${provider.name} failed (${error}); ${chain.indexOf(provider) < chain.length - 1 ? 'trying next' : 'no more providers'}`);
      }
    }
    throw new LlmUnavailableError(attempts.length ? 'All LLM providers failed' : 'Run deadline exceeded before an LLM call', attempts);
  }

  /**
   * Like complete(), but streams text deltas through onText. Falls back to the next provider
   * only until the first byte was emitted: after that a failure is LlmStreamBrokenError
   * (a fallback would repeat text the caller already showed). Providers without native
   * streaming are emulated: one complete() call emitted as a single chunk.
   */
  async completeStream(req: CompleteRequest, onText: (text: string) => void): Promise<CompleteResult> {
    const needTools = Boolean(req.tools?.length);
    const chain = this.chain(req.provider, needTools);
    const attempts: { provider: string; error: string; ms: number }[] = [];
    if (chain.length === 0) {
      throw new LlmUnavailableError(needTools ? 'No configured LLM provider supports tool calling' : 'No LLM provider is configured and allowed', attempts);
    }
    for (const provider of chain) {
      const remaining = req.deadline - Date.now();
      if (remaining <= 0) break;
      const started = Date.now();
      let emitted = false;
      const relay = (t: string) => {
        if (!t) return;
        emitted = true;
        onText(t);
      };
      const preq = {
        messages: req.messages,
        json: req.json,
        tools: req.tools,
        model: req.model ?? provider.defaultModel,
        temperature: req.temperature ?? LLM_DEFAULT_TEMPERATURE,
        maxTokens: req.maxTokens ?? LLM_DEFAULT_MAX_TOKENS,
        timeoutMs: Math.min(LLM_CALL_TIMEOUT_MS, remaining),
        signal: req.signal,
      };
      try {
        let res;
        if (provider.capabilities.stream && provider.stream) {
          res = await provider.stream(preq, relay);
        } else {
          res = await provider.complete(preq);
          relay(res.text);
        }
        return { ...res, provider: provider.name, ms: Date.now() - started };
      } catch (e) {
        if (e instanceof LlmAbortedError) throw e;
        const error = e instanceof Error ? e.message : String(e);
        attempts.push({ provider: provider.name, error, ms: Date.now() - started });
        if (emitted) {
          this.logger.warn(`${provider.name} stream broke after first byte (${error}); no fallback`);
          throw new LlmStreamBrokenError(error, provider.name);
        }
        this.logger.warn(`${provider.name} stream failed before first byte (${error}); ${chain.indexOf(provider) < chain.length - 1 ? 'trying next' : 'no more providers'}`);
      }
    }
    throw new LlmUnavailableError(attempts.length ? 'All LLM providers failed' : 'Run deadline exceeded before an LLM call', attempts);
  }
}
