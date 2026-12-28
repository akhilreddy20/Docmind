export interface SseEvent {
  event: string;
  data: string;
}

/**
 * Incremental Server-Sent Events parser (WHATWG event-stream format).
 * Feed it decoded text chunks in any split; it returns complete events only.
 * Comment lines (": ping" heartbeats) are ignored but still count as activity
 * for the caller's stall detection, which watches raw chunks.
 */
export class SseParser {
  private buffer = '';
  /** A trailing "\r" is held back: it may be the first half of a "\r\n" split across chunks. */
  private carry = '';

  push(chunk: string): SseEvent[] {
    let text = this.carry + chunk;
    this.carry = '';
    if (text.endsWith('\r')) {
      this.carry = '\r';
      text = text.slice(0, -1);
    }
    this.buffer += text.replace(/\r\n?/g, '\n');
    const events: SseEvent[] = [];
    let sep: number;
    while ((sep = this.buffer.indexOf('\n\n')) >= 0) {
      const frame = this.buffer.slice(0, sep);
      this.buffer = this.buffer.slice(sep + 2);
      const ev = parseFrame(frame);
      if (ev) events.push(ev);
    }
    return events;
  }

  /** Bytes received that did not yet form a complete event (non-empty => stream was cut mid-event). */
  get pending(): string {
    return this.buffer + this.carry;
  }
}

function parseFrame(frame: string): SseEvent | null {
  let event = 'message';
  const data: string[] = [];
  for (const line of frame.split('\n')) {
    if (!line || line.startsWith(':')) continue;
    const idx = line.indexOf(':');
    const field = idx === -1 ? line : line.slice(0, idx);
    const value = idx === -1 ? '' : line.slice(idx + 1).replace(/^ /, '');
    if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
  }
  return data.length ? { event, data: data.join('\n') } : null;
}
