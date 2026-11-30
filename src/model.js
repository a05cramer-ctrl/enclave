// In-browser model loader (WebLLM in a Worker) + rule parsing with schema-constrained
// JSON, validator, one retry, and a deterministic fallback when WebGPU isn't available.
import { record } from './netlog.js';
import { RULE_JSON_SCHEMA, SYSTEM_PROMPT, extractJson, validateRule, fallbackParse } from './lib/rule.js';

export const MODEL_F16 = 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC';
export const MODEL_F32 = 'Qwen2.5-1.5B-Instruct-q4f32_1-MLC';

let worker = null, ready = false, modelId = null, seq = 0;
const pending = new Map();
export const modelState = { status: 'idle', progress: 0, text: '', modelId: null, cached: false, error: null };

export async function webgpuSupport() {
  if (!('gpu' in navigator)) return { ok: false, why: 'This browser has no WebGPU' };
  try {
    const a = await navigator.gpu.requestAdapter();
    if (!a) return { ok: false, why: 'No WebGPU adapter (GPU blocklisted or disabled)' };
    return { ok: true, f16: a.features.has('shader-f16') };
  } catch (e) { return { ok: false, why: String(e.message || e) }; }
}

export async function loadModel(cfg, onUpdate) {
  const set = (o) => { Object.assign(modelState, o); onUpdate?.(modelState); };
  const sup = await webgpuSupport();
  if (!sup.ok) return set({ status: 'unsupported', error: sup.why });
  modelId = cfg.MODEL_ID || (sup.f16 ? MODEL_F16 : MODEL_F32);
  set({ status: 'loading', modelId, progress: 0, text: 'starting…' });
  try {
    worker = new Worker(new URL('/assets/llm-worker.js', location.href), { type: 'module' });
  } catch (e) { return set({ status: 'error', error: 'worker failed: ' + e.message }); }
  worker.onerror = (e) => set({ status: 'error', error: e.message || 'worker crashed' });
  worker.onmessage = (ev) => {
    const m = ev.data || {};
    if (m.__net) return record(m.__net);
    if (m.type === 'cached') set({ cached: m.cached });
    else if (m.type === 'progress') set({ progress: m.progress, text: m.text });
    else if (m.type === 'ready') { ready = true; set({ status: 'ready', progress: 1, text: 'model running on your GPU — offline-capable' }); }
    else if (m.type === 'result' || m.type === 'error') {
      const p = pending.get(m.id);
      if (p) { pending.delete(m.id); m.type === 'result' ? p.resolve(m.text) : p.reject(new Error(m.error)); }
      else if (m.type === 'error') set({ status: 'error', error: m.error });
    }
  };
  worker.postMessage({ type: 'load', modelId });
}

function ask(messages) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    worker.postMessage({ type: 'parse', id, messages, schema: RULE_JSON_SCHEMA });
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error('model timeout')); } }, 60_000);
  });
}

/**
 * Parse plain English -> validated rule.
 * @returns {{ok, rule, errors, warnings, source:'model'|'pattern', raw}}
 */
export async function parseRule(text, opts) {
  if (ready) {
    const messages = [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: text }];
    try {
      let out = await ask(messages);
      let raw = extractJson(out);
      let v = validateRule(raw, opts);
      if (!v.ok) { // one retry, telling the model what was wrong
        messages.push({ role: 'assistant', content: out }, { role: 'user', content: `That JSON is invalid: ${v.errors.join('; ')}. Reply with the corrected JSON only.` });
        out = await ask(messages); raw = extractJson(out); v = validateRule(raw, opts);
      }
      return { ...v, source: 'model', raw };
    } catch (e) {
      const raw = fallbackParse(text);
      return { ...validateRule(raw, opts), source: 'pattern', raw, note: 'model error: ' + e.message };
    }
  }
  const raw = fallbackParse(text);
  return { ...validateRule(raw, opts), source: 'pattern', raw };
}
