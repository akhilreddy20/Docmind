import { expect, test } from '@playwright/test';
import { SseParser } from '../lib/sse';

// Pure unit tests for the SSE parser (no browser needed).
test.describe('SseParser', () => {
  const stream = 'event: meta\ndata: {"cache":"miss"}\n\n: ping\n\nevent: token\ndata: "Hel"\n\nevent: token\ndata: "lo"\n\nevent: done\ndata: {}\n\n';

  test('parses events and ignores heartbeat comments', () => {
    const events = new SseParser().push(stream);
    expect(events.map((e) => e.event)).toEqual(['meta', 'token', 'token', 'done']);
    expect(JSON.parse(events[1].data) + JSON.parse(events[2].data)).toBe('Hello');
  });

  test('handles arbitrary chunk boundaries, including CRLF', () => {
    const crlf = stream.replace(/\n/g, '\r\n');
    for (const size of [1, 2, 3, 7, 13]) {
      const p = new SseParser();
      const out = [];
      for (let i = 0; i < crlf.length; i += size) out.push(...p.push(crlf.slice(i, i + size)));
      expect(out.map((e) => e.event)).toEqual(['meta', 'token', 'token', 'done']);
      expect(p.pending).toBe('');
    }
  });

  test('keeps an incomplete trailing event pending (a cut connection)', () => {
    const p = new SseParser();
    expect(p.push('event: token\ndata: "x"\n\nevent: tok')).toHaveLength(1);
    expect(p.pending).toBe('event: tok');
  });

  test('joins multi-line data fields', () => {
    const [e] = new SseParser().push('data: line1\ndata: line2\n\n');
    expect(e).toEqual({ event: 'message', data: 'line1\nline2' });
  });
});
