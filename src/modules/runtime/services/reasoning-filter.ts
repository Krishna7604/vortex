// Removes <thinking>…</thinking> / <reasoning>…</reasoning> from a TEXT stream as it arrives,
// including tags split across chunks, and drops leading whitespace. The final stored answer is
// cleaned separately by stripReasoning(); this keeps the live stream consistent with it.
const OPEN = /<(thinking|reasoning)>/i;
const OPEN_TAGS = ['<thinking>', '<reasoning>'];

export class ReasoningFilter {
  private buf = '';
  private inside: string | null = null;
  private started = false;

  /** Visible text for this chunk ('' when everything is held back or hidden). */
  push(chunk: string): string {
    this.buf += chunk;
    let out = '';
    for (;;) {
      if (this.inside) {
        const close = `</${this.inside}>`;
        const i = this.buf.toLowerCase().indexOf(close);
        if (i < 0) {
          // Keep only a tail that could be the start of the closing tag.
          this.buf = this.buf.slice(Math.max(0, this.buf.length - (close.length - 1)));
          break;
        }
        this.buf = this.buf.slice(i + close.length);
        this.inside = null;
        continue;
      }
      const m = OPEN.exec(this.buf);
      if (m) {
        out += this.buf.slice(0, m.index);
        this.buf = this.buf.slice(m.index + m[0].length);
        this.inside = m[1].toLowerCase();
        continue;
      }
      // No complete open tag: hold back a trailing fragment that could become one.
      const lt = this.buf.lastIndexOf('<');
      const tail = lt >= 0 ? this.buf.slice(lt).toLowerCase() : '';
      if (lt >= 0 && OPEN_TAGS.some((t) => t.startsWith(tail))) {
        out += this.buf.slice(0, lt);
        this.buf = this.buf.slice(lt);
      } else {
        out += this.buf;
        this.buf = '';
      }
      break;
    }
    return this.lead(out);
  }

  /** Whatever is still held back once the stream ends (never hidden reasoning). */
  flush(): string {
    const rest = this.inside ? '' : this.buf;
    this.buf = '';
    return this.lead(rest);
  }

  private lead(text: string): string {
    if (this.started) return text;
    const t = text.replace(/^\s+/, '');
    if (t) this.started = true;
    return t;
  }
}
