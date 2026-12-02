// Runs entirely in the visitor's browser. Nothing here sends audio, text or
// video anywhere: the only network traffic is the one-time download of the
// public AI model files, which are then cached by the browser.
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';

env.allowLocalModels = false;
env.useBrowserCache = true;

const ASR_MODELS = {
  tiny: 'onnx-community/whisper-tiny',
  base: 'onnx-community/whisper-base',
  small: 'onnx-community/whisper-small',
  turbo: 'onnx-community/whisper-large-v3-turbo',
};
const MT_MODEL = 'Xenova/nllb-200-distilled-600M';

let device = null;
let asr = null;
let asrKey = null;
let mt = null;

async function pickDevice() {
  if (device) return device;
  try {
    const adapter = await navigator.gpu?.requestAdapter();
    device = adapter ? 'webgpu' : 'wasm';
  } catch {
    device = 'wasm';
  }
  return device;
}

const progress = (stage) => (p) => {
  if (p.status === 'progress') {
    self.postMessage({ type: 'download', stage, file: p.file, loaded: p.loaded, total: p.total });
  }
};

async function loadAsr(size) {
  if (asr && asrKey === size) return asr;
  if (asr) await asr.dispose?.();
  const dev = await pickDevice();
  asr = await pipeline('automatic-speech-recognition', ASR_MODELS[size] || ASR_MODELS.base, {
    device: dev,
    dtype: dev === 'webgpu'
      ? { encoder_model: size === 'turbo' ? 'fp16' : 'fp32', decoder_model_merged: 'q4' }
      : 'q8',
    progress_callback: progress('asr'),
  });
  asrKey = size;
  return asr;
}

async function loadMt() {
  if (mt) return mt;
  mt = await pipeline('translation', MT_MODEL, {
    device: 'wasm',
    dtype: 'q8',
    progress_callback: progress('mt'),
  });
  return mt;
}

async function transcribe({ audio, language, size }) {
  const model = await loadAsr(size);
  self.postMessage({ type: 'status', text: 'asr-run', device });
  const out = await model(audio, {
    language: language === 'auto' ? null : language,
    task: 'transcribe',
    chunk_length_s: 30,
    stride_length_s: 5,
    return_timestamps: true,
  });
  const segments = (out.chunks || [])
    .map((c) => ({
      start: c.timestamp?.[0] ?? 0,
      end: c.timestamp?.[1] ?? (c.timestamp?.[0] ?? 0) + 3,
      text: (c.text || '').trim(),
    }))
    .filter((s) => s.text);
  if (!segments.length && out.text?.trim()) {
    segments.push({ start: 0, end: audio.length / 16000, text: out.text.trim() });
  }
  self.postMessage({ type: 'transcribed', segments });
}

async function translate({ texts, src, tgt }) {
  const model = await loadMt();
  self.postMessage({ type: 'status', text: 'mt-run' });
  const result = [];
  const BATCH = 6;
  for (let i = 0; i < texts.length; i += BATCH) {
    const batch = texts.slice(i, i + BATCH);
    const out = await model(batch, { src_lang: src, tgt_lang: tgt, max_new_tokens: 256 });
    for (const o of out) result.push(o.translation_text);
    self.postMessage({ type: 'mt-progress', done: result.length, total: texts.length });
  }
  self.postMessage({ type: 'translated', texts: result });
}

self.addEventListener('message', async ({ data }) => {
  try {
    if (data.type === 'transcribe') await transcribe(data);
    else if (data.type === 'translate') await translate(data);
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err?.message || err) });
  }
});
