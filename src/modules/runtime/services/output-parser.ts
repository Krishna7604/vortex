/**
 * Removes model reasoning blocks (<thinking>…</thinking>, <reasoning>…</reasoning>) that some
 * models (e.g. Amazon Nova) put in their final text. Callers get the answer only.
 */
export function stripReasoning(text: string): string {
  return text.replace(/<(thinking|reasoning)>[\s\S]*?<\/\1>/gi, '').trim();
}

/** Extracts the JSON answer: tolerates a ```json fence (common with models lacking a JSON mode). */
export function parseJsonOutput(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const trimmed = stripReasoning(text);
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  try {
    return { ok: true, value: JSON.parse(fenced ? fenced[1] : trimmed) };
  } catch {
    return { ok: false, error: 'the answer is not valid JSON' };
  }
}
