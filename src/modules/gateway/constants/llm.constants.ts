/** Hard cap per provider call; the run deadline usually caps it lower. */
export const LLM_CALL_TIMEOUT_MS = 60_000;
export const LLM_DEFAULT_TEMPERATURE = 0.2;
export const LLM_DEFAULT_MAX_TOKENS = 1000;

export const BEDROCK_DEFAULT_REGION = 'us-east-1';
export const BEDROCK_DEFAULT_MODEL = 'amazon.nova-micro-v1:0';
export const OPENAI_DEFAULT_BASE_URL = 'https://api.openai.com/v1';
export const OPENAI_DEFAULT_MODEL = 'gpt-4o-mini';
export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
export const OPENROUTER_DEFAULT_MODEL = 'openai/gpt-4o-mini';
export const ZEN_BASE_URL = 'https://opencode.ai/zen/v1';
export const ZEN_DEFAULT_MODEL = 'mimo-v2.5-free';

export const KNOWN_LLM_PROVIDERS = ['bedrock', 'openai', 'openrouter', 'zen'] as const;
