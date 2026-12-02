import { LANGUAGES, RTL, byCode, guessFromScript } from './languages.js';
import { proTranslate, forgetKey } from './pro.js';

const $ = (sel) => document.querySelector(sel);
const els = {
  drop: $('#drop'), file: $('#file'), url: $('#url'), loadUrl: $('#load-url'),
  src: $('#src'), tgt: $('#tgt'), size: $('#size'), start: $('#start'),
  proBox: $('#pro-box'), apiKey: $('#api-key'), style: $('#style'),
  progressCard: $('#progress-card'), barFill: $('#bar-fill'), status: $('#status'),
  playerCard: $('#player-card'), video: $('#video'), lines: $('#lines'), wipe: $('#wipe'),
};

// ---------- state (memory only: nothing is written to cookies or storage) ----------
let media = null;      // { blob, name }
let videoUrl = null;   // object URL for the player
let segments = [];     // [{ start, end, text, tr }]
let srcLang = null;
let tgtLang = null;
let busy = false;
let worker = null;

// ---------- setup ----------
// The viewer's own language (from the browser) is the default target.
const userLang = (navigator.languages || [navigator.language || 'ar'])
  .map((l) => String(l).toLowerCase().split('-')[0])
  .map((c) => (c === 'nb' || c === 'nn' ? 'no' : c === 'fil' ? 'tl' : c))
  .find((c) => byCode(c)) || 'ar';

for (const l of LANGUAGES) {
  els.src.append(new Option(l.name, l.code));
  els.tgt.append(new Option(l.code === userLang ? `${l.name} (لغتك)` : l.name, l.code));
}
els.tgt.value = userLang;

const engine = () => document.querySelector('input[name=engine]:checked').value;
document.querySelectorAll('input[name=engine]').forEach((r) => r.addEventListener('change', () => {
  els.proBox.classList.toggle('hidden', engine() !== 'pro');
}));

function getWorker() {
  if (!worker) worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  return worker;
}

// ---------- input ----------
els.drop.addEventListener('click', () => els.file.click());
els.drop.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); els.file.click(); }
});
els.drop.addEventListener('dragover', (e) => { e.preventDefault(); els.drop.classList.add('over'); });
els.drop.addEventListener('dragleave', () => els.drop.classList.remove('over'));
els.drop.addEventListener('drop', (e) => {
  e.preventDefault();
  els.drop.classList.remove('over');
  const f = e.dataTransfer.files?.[0];
  if (f) setMedia(f, f.name);
});
els.file.addEventListener('change', () => {
  const f = els.file.files?.[0];
  if (f) setMedia(f, f.name);
});

els.loadUrl.addEventListener('click', async () => {
  const raw = els.url.value.trim();
  let u;
  try {
    u = new URL(raw);
    if (u.protocol !== 'https:') throw new Error();
  } catch {
    return showError('اكتب رابط صحيح يبدأ بـ https://');
  }
  if (/(^|\.)(youtube\.com|youtu\.be|tiktok\.com|instagram\.com|facebook\.com|x\.com|twitter\.com|snapchat\.com)$/i.test(u.hostname)) {
    return showError('هذا الموقع ما يسمح بقراءة الفيديو من متصفح ثاني. نزّل الفيديو على جهازك وبعدين اسحبه هنا.');
  }
  els.loadUrl.disabled = true;
  els.loadUrl.textContent = 'جاري التحميل…';
  try {
    const res = await fetch(u, { credentials: 'omit', referrerPolicy: 'no-referrer', mode: 'cors' });
    if (!res.ok) throw new Error(res.status);
    const blob = await res.blob();
    setMedia(blob, decodeURIComponent(u.pathname.split('/').pop() || 'video'));
  } catch {
    showError('ما قدرنا نقرأ الرابط. غالباً الموقع يمنع ذلك (CORS). نزّل الملف واسحبه هنا بدلاً من ذلك.');
  } finally {
    els.loadUrl.disabled = false;
    els.loadUrl.textContent = 'تحميل';
  }
});

function setMedia(blob, name) {
  if (busy) return;
  media = { blob, name };
  els.drop.classList.add('ready');
  els.drop.querySelector('strong').textContent = `✓ ${name}`;
  els.drop.querySelector('.muted').textContent = `${(blob.size / 1048576).toFixed(1)} ميجا • اضغط لاختيار ملف آخر`;
  els.start.disabled = false;
  hideError();
}

// ---------- pipeline ----------
els.start.addEventListener('click', run);

async function run() {
  if (!media || busy) return;
  if (engine() === 'pro' && !/^sk-ant-\S{20,}$/.test(els.apiKey.value.trim())) {
    els.apiKey.focus();
    return showError('للترجمة الاحترافية حط مفتاح Anthropic API حقك (يبدأ بـ sk-ant-).');
  }
  busy = true;
  els.start.disabled = true;
  segments = [];
  tgtLang = els.tgt.value;
  els.progressCard.classList.remove('hidden');
  els.progressCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
  hideError();

  try {
    setStep('audio');
    setStatus('نستخرج الصوت من الفيديو…', 5);
    const audio = await extractAudio(media.blob);
    if (audio.length < 16000 * 0.5) throw new Error('الفيديو ما فيه صوت كافي للتفريغ.');

    setStep('asr');
    setStatus('نجهّز نموذج تفريغ الكلام…', 10);
    const chosen = els.src.value;
    const asrSegments = await callWorker(
      { type: 'transcribe', audio, language: chosen, size: els.size.value },
      'transcribed', [audio.buffer],
    );
    if (!asrSegments.segments.length) throw new Error('ما لقينا كلام واضح في الفيديو.');
    segments = asrSegments.segments.map((s) => ({ ...s, tr: '' }));

    srcLang = chosen !== 'auto'
      ? chosen
      : (byCode(asrSegments.language) ? asrSegments.language : await detectLanguage(segments.map((s) => s.text).join(' ')));

    setStep('mt');
    if (srcLang === tgtLang) {
      segments.forEach((s) => { s.tr = s.text; });
    } else {
      await translateSegments();
    }

    setStep('done');
    setStatus(`خلصنا! ${segments.length} سطر من ${byCode(srcLang)?.name || srcLang} إلى ${byCode(tgtLang).name}.`, 100);
    showPlayer();
  } catch (err) {
    showError(err.message || String(err));
  } finally {
    busy = false;
    els.start.disabled = false;
  }
}

async function extractAudio(blob) {
  const buf = await blob.arrayBuffer();
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx({ sampleRate: 16000 });
  let decoded;
  try {
    decoded = await ctx.decodeAudioData(buf);
  } catch {
    throw new Error('المتصفح ما قدر يقرأ صوت هذا الملف. جرّب صيغة MP4 أو WebM.');
  } finally {
    ctx.close();
  }
  if (decoded.numberOfChannels === 1) return decoded.getChannelData(0).slice();
  const out = new Float32Array(decoded.length);
  for (let c = 0; c < decoded.numberOfChannels; c++) {
    const ch = decoded.getChannelData(c);
    for (let i = 0; i < ch.length; i++) out[i] += ch[i] / decoded.numberOfChannels;
  }
  return out;
}

// Browser AI APIs can hang (e.g. while a model is being prepared), so never wait on them for long.
const withTimeout = (p, ms = 4000) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

async function detectLanguage(text) {
  try {
    if ('LanguageDetector' in self && (await withTimeout(LanguageDetector.availability())) === 'available') {
      const det = await withTimeout(LanguageDetector.create());
      const [best] = await det.detect(text.slice(0, 3000));
      const code = best?.detectedLanguage?.split('-')[0];
      if (code && byCode(code)) return code;
    }
  } catch { /* fall back below */ }
  return guessFromScript(text);
}

async function translateSegments() {
  // Professional: Claude translates with the whole video as context (text only, user's own key).
  if (engine() === 'pro') {
    setStatus('نرسل النص فقط للترجمة الاحترافية…', 60);
    const out = await proTranslate({
      apiKey: els.apiKey.value.trim(),
      texts: segments.map((s) => s.text),
      srcName: byCode(srcLang)?.name ? `${byCode(srcLang).name} (${srcLang})` : srcLang,
      tgtName: `${byCode(tgtLang).name} (${tgtLang})`,
      style: els.style.value.trim().slice(0, 300),
      onProgress: (done, total) => setStatus(`ترجمة احترافية… ${done} من ${total}`, 60 + (40 * done) / total),
    });
    out.forEach((t, i) => { segments[i].tr = t; });
    return;
  }

  // On-device: translate whole sentences (not fragments) for much better quality,
  // then spread each sentence back over the subtitle lines it came from.
  const units = buildUnits(segments);
  const texts = units.map((u) => u.text);
  let translated = null;

  // Fast path: the browser's own on-device translator (recent Chrome), when it's ready.
  setStatus('نجهّز الترجمة…', 58);
  try {
    if ('Translator' in self) {
      const opts = { sourceLanguage: srcLang, targetLanguage: tgtLang };
      if ((await withTimeout(Translator.availability(opts))) === 'available') {
        setStatus('نترجم بمترجم المتصفح المدمج…', 60);
        const tr = await withTimeout(Translator.create(opts), 15000);
        translated = [];
        for (let i = 0; i < texts.length; i++) {
          translated.push(await tr.translate(texts[i]));
          setStatus(`نترجم… ${i + 1} من ${texts.length}`, 60 + (40 * (i + 1)) / texts.length);
        }
        tr.destroy?.();
      }
    }
  } catch { translated = null; /* fall back to the model */ }

  if (!translated) {
    setStatus('نجهّز نموذج الترجمة…', 60);
    const res = await callWorker(
      { type: 'translate', texts, src: byCode(srcLang).nllb, tgt: byCode(tgtLang).nllb },
      'translated',
    );
    translated = res.texts;
  }

  units.forEach((u, k) => {
    const parts = u.idx.length === 1
      ? [translated[k]]
      : splitByWeights(translated[k], u.idx.map((i) => segments[i].text.length));
    u.idx.forEach((i, j) => { segments[i].tr = parts[j]; });
  });
}

// Group consecutive subtitle lines into sentences.
function buildUnits(segs) {
  const units = [];
  let cur = null;
  segs.forEach((s, i) => {
    if (!cur) cur = { idx: [], text: '' };
    cur.idx.push(i);
    cur.text += (cur.text ? ' ' : '') + s.text.trim();
    const endsSentence = /[.!?؟。！？…]["'”’)\]]*$/.test(s.text.trim());
    const gap = segs[i + 1] ? segs[i + 1].start - s.end : 0;
    if (endsSentence || gap > 1.5 || cur.idx.length >= 4 || cur.text.length > 280) {
      units.push(cur);
      cur = null;
    }
  });
  if (cur) units.push(cur);
  return units;
}

// Split a translated sentence across n lines, proportionally to the source lines' lengths.
function splitByWeights(text, weights) {
  const clean = String(text || '').trim();
  const spaced = /\s/.test(clean);
  const tokens = spaced ? clean.split(/\s+/) : [...clean];
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  const parts = [];
  let pos = 0;
  let acc = 0;
  weights.forEach((w, k) => {
    acc += w;
    let end = k === weights.length - 1 ? tokens.length : Math.round((tokens.length * acc) / total);
    // Never leave a line empty when there is text left to give it.
    if (end <= pos && pos < tokens.length) end = pos + 1;
    parts.push(tokens.slice(pos, end).join(spaced ? ' ' : ''));
    pos = Math.max(pos, end);
  });
  return parts;
}

function callWorker(msg, doneType, transfer = []) {
  const w = getWorker();
  return new Promise((resolve, reject) => {
    const onMsg = ({ data }) => {
      if (data.type === 'download') {
        const pct = data.total ? Math.round((data.loaded / data.total) * 100) : 0;
        const mb = (data.loaded / 1048576).toFixed(0);
        const what = data.stage === 'asr' ? 'نموذج التفريغ' : 'نموذج الترجمة';
        setStatus(`ننزّل ${what} (مرة وحدة بس): ${mb} ميجا • ${pct}%`, data.stage === 'asr' ? 10 + pct * 0.15 : 60 + pct * 0.15);
      } else if (data.type === 'status') {
        if (data.text === 'detect') setStatus('نتعرّف على لغة الفيديو…', 27);
        if (data.text === 'asr-run') setStatus(`نفرّغ الكلام… (${data.device === 'webgpu' ? 'باستخدام كرت الشاشة' : 'باستخدام المعالج'}، ممكن ياخذ شوي)`, 30);
        if (data.text === 'mt-run') setStatus('نترجم…', 75);
      } else if (data.type === 'mt-progress') {
        setStatus(`نترجم… ${data.done} من ${data.total}`, 75 + (25 * data.done) / data.total);
      } else if (data.type === doneType) {
        w.removeEventListener('message', onMsg);
        resolve(data);
      } else if (data.type === 'error') {
        w.removeEventListener('message', onMsg);
        reject(new Error(`صار خطأ أثناء المعالجة: ${data.message}`));
      }
    };
    w.addEventListener('message', onMsg);
    w.postMessage(msg, transfer);
  });
}

// ---------- player & subtitles ----------
let tracks = {};
let shown = 'tgt';
let refreshTimer = null;

// Rebuild the translated subtitle track shortly after the user edits a line.
function refreshTarget() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    const old = tracks.tgt;
    tracks.tgt = addTrack(toVtt('tr'), tgtLang, `${byCode(tgtLang).name}`);
    URL.revokeObjectURL(old.src);
    old.remove();
    setShown(shown);
  }, 400);
}

function showPlayer() {
  if (videoUrl) URL.revokeObjectURL(videoUrl);
  videoUrl = URL.createObjectURL(media.blob);
  const v = els.video;
  v.querySelectorAll('track').forEach((t) => { URL.revokeObjectURL(t.src); t.remove(); });
  v.src = videoUrl;

  tracks = {
    tgt: addTrack(toVtt('tr'), tgtLang, `${byCode(tgtLang).name}`),
    src: addTrack(toVtt('text'), srcLang, `${byCode(srcLang)?.name || 'الأصلي'}`),
  };
  setShown('tgt');

  els.lines.replaceChildren(...segments.map((s, i) => {
    const li = document.createElement('li');
    li.dataset.i = i;
    const time = document.createElement('time');
    time.textContent = clock(s.start);
    const body = document.createElement('div');
    const t = document.createElement('div');
    t.className = 't';
    t.dir = RTL.has(tgtLang) ? 'rtl' : 'ltr';
    t.textContent = s.tr;
    // Translated lines are editable, so the user can polish any line by hand.
    t.contentEditable = 'plaintext-only';
    if (t.contentEditable !== 'plaintext-only') t.contentEditable = 'true';
    t.spellcheck = true;
    t.title = 'اضغط لتعديل الترجمة';
    t.addEventListener('input', () => { s.tr = t.innerText.replace(/\s+/g, ' ').trim(); refreshTarget(); });
    t.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); t.blur(); } });
    const o = document.createElement('div');
    o.className = 's';
    o.dir = RTL.has(srcLang) ? 'rtl' : 'ltr';
    o.textContent = s.text;
    body.append(t, o);
    li.append(time, body);
    li.addEventListener('click', (e) => {
      if (e.target === t) { v.currentTime = s.start; return; }
      v.currentTime = s.start;
      v.play();
    });
    return li;
  }));

  els.playerCard.classList.remove('hidden');
  els.playerCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function addTrack(vtt, lang, label) {
  const t = document.createElement('track');
  t.kind = 'subtitles';
  t.srclang = lang;
  t.label = label;
  t.src = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }));
  els.video.append(t);
  return t;
}

function setShown(which) {
  shown = which;
  for (const [k, t] of Object.entries(tracks)) t.track.mode = k === which ? 'showing' : 'hidden';
  document.querySelectorAll('.seg button').forEach((b) => b.classList.toggle('on', b.dataset.show === which));
}
document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => setShown(b.dataset.show)));

els.video.addEventListener('timeupdate', () => {
  const now = els.video.currentTime;
  const i = segments.findIndex((s) => now >= s.start && now < s.end);
  els.lines.querySelectorAll('li.current').forEach((li) => li.classList.remove('current'));
  const li = els.lines.querySelector(`li[data-i="${i}"]`);
  if (li) li.classList.add('current');
});

// ---------- export ----------
const clean = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/-->/g, '→');
const pad = (n, w = 2) => String(n).padStart(w, '0');
function stamp(sec, sep) {
  const ms = Math.max(0, Math.round(sec * 1000));
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}${sep}${pad(ms % 1000, 3)}`;
}
function clock(sec) {
  const s = Math.floor(sec);
  return `${Math.floor(s / 60)}:${pad(s % 60)}`;
}
function toVtt(field) {
  return 'WEBVTT\n\n' + segments.map((s) =>
    `${stamp(s.start, '.')} --> ${stamp(Math.max(s.end, s.start + 0.5), '.')}\n${clean(s[field])}`).join('\n\n') + '\n';
}
function toSrt(field) {
  return segments.map((s, i) =>
    `${i + 1}\n${stamp(s.start, ',')} --> ${stamp(Math.max(s.end, s.start + 0.5), ',')}\n${s[field].replace(/-->/g, '→')}`).join('\n\n') + '\n';
}

document.querySelectorAll('[data-dl]').forEach((b) => b.addEventListener('click', () => {
  const [which, fmt] = b.dataset.dl.split('-');
  const field = which === 'tgt' ? 'tr' : 'text';
  const lang = which === 'tgt' ? tgtLang : srcLang;
  const body = fmt === 'vtt' ? toVtt(field) : toSrt(field);
  const base = (media?.name || 'video').replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 60);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + body], { type: 'text/plain;charset=utf-8' }));
  a.download = `${base}.${lang}.${fmt}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}));

// ---------- wipe ----------
els.wipe.addEventListener('click', async () => {
  if (busy) return;
  worker?.terminate();
  worker = null;
  if (videoUrl) URL.revokeObjectURL(videoUrl);
  els.video.removeAttribute('src');
  els.video.querySelectorAll('track').forEach((t) => t.remove());
  els.video.load();
  media = null; segments = []; videoUrl = null;
  els.apiKey.value = '';
  forgetKey();
  try {
    for (const k of await caches.keys()) await caches.delete(k);
  } catch { /* ignore */ }
  location.reload();
});

// ---------- ui helpers ----------
const ORDER = ['audio', 'asr', 'mt', 'done'];
function setStep(name) {
  const idx = ORDER.indexOf(name);
  document.querySelectorAll('.step').forEach((el) => {
    const i = ORDER.indexOf(el.dataset.step);
    el.classList.toggle('active', i === idx);
    el.classList.toggle('done', i < idx);
  });
}
function setStatus(text, pct) {
  els.status.classList.remove('error');
  els.status.textContent = text;
  if (pct != null) els.barFill.style.width = `${Math.min(100, pct)}%`;
}
function showError(msg) {
  els.progressCard.classList.remove('hidden');
  els.status.classList.add('error');
  els.status.textContent = msg;
}
function hideError() {
  els.status.classList.remove('error');
}
