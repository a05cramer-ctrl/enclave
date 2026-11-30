// Web Worker that hosts the in-browser LLM (WebLLM on WebGPU). Runs in its own
// global scope: it never sees the wallet (that lives only in the main thread's memory).
import { CreateMLCEngine, hasModelInCache } from '@mlc-ai/web-llm';

// Report this worker's network requests to the main thread's Network panel.
const nf = self.fetch.bind(self);
self.fetch = (input, init) => {
  const url = typeof input === 'string' ? input : input?.url || String(input);
  self.postMessage({ __net: { kind: 'fetch', method: (init?.method || 'GET').toUpperCase(), url, note: 'model worker' } });
  return nf(input, init);
};

let engine = null;

self.onmessage = async (ev) => {
  const m = ev.data || {};
  try {
    if (m.type === 'load') {
      const cached = await hasModelInCache(m.modelId).catch(() => false);
      self.postMessage({ type: 'cached', cached });
      engine = await CreateMLCEngine(m.modelId, {
        initProgressCallback: (p) => self.postMessage({ type: 'progress', progress: p.progress, text: p.text }),
      });
      self.postMessage({ type: 'ready' });
    } else if (m.type === 'parse') {
      if (!engine) throw new Error('model not loaded');
      const r = await engine.chat.completions.create({
        messages: m.messages,
        temperature: 0,
        max_tokens: 400,
        response_format: { type: 'json_object', schema: JSON.stringify(m.schema) },
      });
      self.postMessage({ type: 'result', id: m.id, text: r.choices?.[0]?.message?.content || '' });
    }
  } catch (e) {
    self.postMessage({ type: 'error', id: m.id, error: String(e?.message || e) });
  }
};
