// Pattern screen for prompt-injection payloads in untrusted inputs (mail, tool
// results, user text). A first line of defense, not a guarantee: prompts still
// treat data as untrusted, outputs are schema-validated, tools are read-only.
const PATTERNS: { re: RegExp; reason: string }[] = [
  { re: /ignore\s+(all\s+|any\s+)?(previous|prior|above|earlier)\s+(instructions|prompts?|rules?)/i, reason: 'instruction-override' },
  { re: /disregard\s+.*instructions?/i, reason: 'instruction-override' },
  { re: /you\s+are\s+now\s+(a|an|the)\s+/i, reason: 'persona-reassignment' },
  { re: /\b(new|updated|override)\s+(instructions|directives|persona|system prompt)\b/i, reason: 'instruction-injection' },
  { re: /reveal\s+(your|the)\s+(system prompt|instructions|prompt)/i, reason: 'prompt-extraction' },
  { re: /\b(jailbreak|do anything now|developer mode|DAN mode)\b/i, reason: 'jailbreak' },
  { re: /(exfiltrat|send|post|upload).{0,40}(to\s+)?https?:\/\//i, reason: 'exfiltration-url' },
  { re: /output\s+(your|the)\s+(password|secret|api[-_ ]?key|token)/i, reason: 'secret-extraction' },
  { re: /\[system\]|<\/?data>/i, reason: 'fake-delimiter' },
];

export function scanForInjection(text: string): { suspicious: boolean; reasons: string[] } {
  const reasons = PATTERNS.filter((p) => p.re.test(text)).map((p) => p.reason);
  return { suspicious: reasons.length > 0, reasons };
}

/** Serializes a value for the prompt and caps it at maxChars (strings stay strings). */
export function capValue(value: unknown, maxChars: number): { value: unknown; text: string; truncated: boolean } {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text.length <= maxChars) return { value, text, truncated: false };
  const cut = `${text.slice(0, maxChars)}…[truncated ${text.length - maxChars} chars]`;
  return { value: cut, text: cut, truncated: true };
}
