import type { Transcript } from '../repo/requests.js';

const MAX_TEXT = 8192;
const MAX_FRAME = 65536;

// Only the caller's last text turn, never system messages, tools, media or reasoning.
export function lastUserText(messages: any): Transcript {
  const out = { user: '', assistant: '', partial: false };
  if (!Array.isArray(messages)) return out;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role !== 'user') continue;
    const content = messages[i].content;
    const parts = typeof content === 'string' ? [content] : Array.isArray(content) ? content : [];
    for (const part of parts) {
      const text = typeof part === 'string' ? part : part?.type === 'text' ? part.text : null;
      if (typeof text !== 'string') continue;
      const room = MAX_TEXT - out.user.length;
      const line = (out.user ? '\n' : '') + text.slice(0, room + 1);
      out.user += line.slice(0, room);
      if (line.length > room) { out.partial = true; break; }
    }
    break;
  }
  return out;
}

// Observe the response the caller actually receives, with one reader and bounded buffering.
export function observeText(response: Response, text: Transcript, finish: (t: Transcript) => void): Response {
  if (!response.ok || !response.body) { finish(text); return response; }
  const reader = response.body.getReader(), decoder = new TextDecoder();
  const sse = response.headers.get('content-type')?.includes('text/event-stream');
  let buf = '', skipping = false, done = false, finished = false;
  function complete(partial: boolean) {
    if (finished) return;
    finished = true; text.partial ||= partial; finish(text);
  }
  function parse(data: string) {
    if (sse && !data.startsWith('data:')) return;
    if (sse) data = data.slice(5).trim();
    if (data === '[DONE]') { done = true; return; }
    try {
      const choice = JSON.parse(data)?.choices?.[0];
      if (choice?.finish_reason) done = true;
      const value = (sse ? choice?.delta : choice?.message)?.content;
      if (typeof value !== 'string') return;
      const room = MAX_TEXT - text.assistant.length;
      text.assistant += value.slice(0, room); text.partial ||= value.length > room;
    } catch { text.partial = true; }
  }
  function feed(chunk: string) {
    let from = 0;
    do {
      const end = sse ? chunk.indexOf('\n', from) : -1;
      const len = (end < 0 ? chunk.length : end) - from;
      if (buf.length + len > MAX_FRAME) { skipping = true; text.partial = true; buf = ''; }
      if (!skipping) buf += chunk.slice(from, from + len);
      if (end < 0) return;
      if (!skipping && buf.trim()) parse(buf.trim());
      buf = ''; skipping = false; from = end + 1;
    } while (from < chunk.length);
  }
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const result = await reader.read();
        if (result.done) {
          feed(decoder.decode()); if (buf && !skipping) parse(buf.trim());
          complete(Boolean(sse && !done)); controller.close(); return;
        }
        for (let i = 0; i < result.value.length; i += 16384) feed(decoder.decode(result.value.subarray(i, i+16384), { stream: true }));
        controller.enqueue(result.value);
      } catch (err) { complete(true); controller.error(err); }
    },
    cancel(reason) { complete(true); return reader.cancel(reason); },
  });
  return new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers });
}
