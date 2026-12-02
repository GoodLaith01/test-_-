// Runs entirely in the visitor's browser. Nothing here sends audio, text or
// video anywhere: the only network traffic is the one-time download of the
// public AI model files, which are then cached by the browser.
import { pipeline, env, Tensor } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';

// Languages the site offers (must match assets/languages.js).
const LANG_CODES = ['ar', 'en', 'fr', 'es', 'de', 'it', 'pt', 'ru', 'tr', 'fa', 'ur', 'hi', 'bn', 'zh', 'ja', 'ko',
  'id', 'ms', 'th', 'vi', 'nl', 'pl', 'uk', 'sv', 'el', 'he', 'ro', 'cs', 'hu', 'fi', 'da', 'no', 'sw', 'tl', 'az',
  'kk', 'uz', 'ps', 'so', 'am', 'ha', 'ta'];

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
let f16 = false;
let asr = null;
let asrKey = null;
let mt = null;

async function pickDevice() {
  if (device) return device;
  try {
    const adapter = await navigator.gpu?.requestAdapter();
    device = adapter ? 'webgpu' : 'wasm';
    f16 = !!adapter?.features?.has('shader-f16');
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
      // fp16 only on GPUs that support it; otherwise the model fails to load.
      ? { encoder_model: size === 'turbo' && f16 ? 'fp16' : 'fp32', decoder_model_merged: 'q4' }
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

// Transformers.js does not auto-detect the spoken language (it silently falls back to
// English), so detect it ourselves: one decoder step after <|startoftranscript|> on the
// first 30 seconds, then pick the most likely language token.
async function detectSpokenLanguage(pipe, audio) {
  const tok = pipe.tokenizer;
  const ids = tok.model.tokens_to_ids;
  const { input_features } = await pipe.processor(audio.slice(0, 16000 * 30));
  const sot = ids.get('<|startoftranscript|>');
  const out = await pipe.model({
    input_features,
    decoder_input_ids: new Tensor('int64', BigInt64Array.from([BigInt(sot)]), [1, 1]),
  });
  const logits = out.logits.data;
  const vocab = out.logits.dims.at(-1);
  const row = logits.length - vocab; // last position
  let best = null;
  let bestScore = -Infinity;
  for (const code of LANG_CODES) {
    const id = ids.get(`<|${code}|>`);
    if (id == null) continue;
    const score = Number(logits[row + id]);
    if (score > bestScore) { bestScore = score; best = code; }
  }
  return best;
}

async function transcribe({ audio, language, size }) {
  const model = await loadAsr(size);
  if (language === 'auto') {
    self.postMessage({ type: 'status', text: 'detect' });
    try {
      language = await detectSpokenLanguage(model, audio);
    } catch {
      language = null;
    }
    if (!language) {
      throw new Error('ما قدرنا نحدد لغة الفيديو تلقائياً. اختر لغة الفيديو من القائمة وحاول مرة ثانية.');
    }
  }
  self.postMessage({ type: 'status', text: 'asr-run', device });
  const out = await model(audio, {
    language,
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
  self.postMessage({ type: 'transcribed', segments, language });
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
