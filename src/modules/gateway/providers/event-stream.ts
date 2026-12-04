// Parser for Amazon's binary event-stream framing (Bedrock converse-stream).
// Frame (big-endian): u32 total_len | u32 headers_len | u32 prelude_crc | headers | payload | u32 crc.
// Reads string headers (:event-type, :message-type, :exception-type). CRCs are not verified
// (TLS already protects integrity). Ported from MailMole's ai/services/event-stream.ts.

export interface ParsedFrame {
  eventType: string;
  /** 'event' normally; 'exception' / 'error' for mid-stream failures. */
  messageType: string;
  exceptionType: string;
  payload: Uint8Array;
}

const dec = new TextDecoder();

/** Parse every whole frame in the buffer. Returns frames + leftover bytes. */
export function parseEventStreamFrames(buffer: Uint8Array): { frames: ParsedFrame[]; rest: Uint8Array } {
  const frames: ParsedFrame[] = [];
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let off = 0;
  for (;;) {
    if (buffer.byteLength - off < 12) break;
    const totalLen = view.getUint32(off, false);
    if (totalLen < 16 || buffer.byteLength - off < totalLen) break;
    const headersLen = view.getUint32(off + 4, false);
    const headers: Record<string, string> = {};
    let h = off + 12;
    const hEnd = h + headersLen;
    while (h < hEnd) {
      const nameLen = buffer[h];
      const name = dec.decode(buffer.subarray(h + 1, h + 1 + nameLen));
      const valueType = buffer[h + 1 + nameLen];
      let v = h + 2 + nameLen;
      if (valueType === 7) {
        const len = view.getUint16(v, false);
        headers[name] = dec.decode(buffer.subarray(v + 2, v + 2 + len));
        v += 2 + len;
      } else if (valueType === 4) {
        headers[name] = String(view.getUint32(v, false));
        v += 4;
      } else {
        break; // other header types aren't used by Bedrock; payload offset comes from headersLen anyway
      }
      h = v;
    }
    const payloadLen = totalLen - headersLen - 16;
    frames.push({
      eventType: headers[':event-type'] ?? '',
      messageType: headers[':message-type'] ?? 'event',
      exceptionType: headers[':exception-type'] ?? '',
      payload: buffer.subarray(off + 12 + headersLen, off + 12 + headersLen + payloadLen),
    });
    off += totalLen;
  }
  return { frames, rest: buffer.subarray(off) };
}

/** Builds one frame (tests + documentation of the layout). */
export function encodeEventStreamFrame(eventType: string, payload: Uint8Array, messageType = 'event'): Uint8Array {
  const enc = new TextEncoder();
  const entries: [Uint8Array, Uint8Array][] = [
    [enc.encode(':event-type'), enc.encode(eventType)],
    [enc.encode(':message-type'), enc.encode(messageType)],
  ];
  const headersLen = entries.reduce((n, [k, v]) => n + 1 + k.length + 1 + 2 + v.length, 0);
  const totalLen = 12 + headersLen + payload.length + 4;
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);
  view.setUint32(0, totalLen, false);
  view.setUint32(4, headersLen, false);
  let o = 12;
  for (const [k, v] of entries) {
    out[o++] = k.length;
    out.set(k, o);
    o += k.length;
    out[o++] = 7;
    view.setUint16(o, v.length, false);
    o += 2;
    out.set(v, o);
    o += v.length;
  }
  out.set(payload, o);
  return out;
}
