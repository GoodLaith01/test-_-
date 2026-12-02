// Professional translation with Claude, using the visitor's OWN API key.
// Only the transcribed text is sent (never the video or audio), straight from
// the browser to Anthropic. The key lives in memory and is never stored.
const SDK_URL = 'https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1.10.0/+esm';
const MODEL = 'claude-opus-5-5';
const BATCH = 150;      // subtitle lines per request
const CONTEXT = 12;     // already-translated lines sent back as context

const SCHEMA = {
  type: 'object',
  properties: {
    translations: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'integer' }, text: { type: 'string' } },
        required: ['id', 'text'],
        additionalProperties: false,
      },
    },
  },
  required: ['translations'],
  additionalProperties: false,
};

const SYSTEM = `You are a senior audiovisual translator who subtitles films, interviews and online videos.

You receive numbered subtitle lines transcribed automatically from a video's audio. Translate every line into the target language so it reads as if a native speaker wrote it for that audience:
- Translate meaning and intent, not word by word. Use natural, idiomatic phrasing and keep the speaker's tone (casual, formal, humorous, emotional).
- Use the whole passage as context: keep names, terms and who-is-speaking consistent, and resolve pronouns and references correctly.
- Keep each translation tied to its own line id so it stays in sync with the video. When a sentence runs across several lines, split your translation at natural points so each line carries the matching part.
- Keep lines short and easy to read on screen. Drop filler words and false starts unless they matter to the meaning.
- The transcription may contain recognition mistakes. When a word is clearly misheard, translate what the speaker most plausibly said.
- Keep proper names, brand names and numbers accurate. Transliterate names into the target script when that is the convention.
- For Arabic, write clear Modern Standard Arabic that sounds natural, unless the user's instructions ask for a dialect.
- Return only the translations in the required JSON shape, one entry for every id you were given, with no notes or explanations.`;

let clientPromise = null;
let clientKey = null;

async function getClient(apiKey) {
  if (!clientPromise || clientKey !== apiKey) {
    clientKey = apiKey;
    clientPromise = import(SDK_URL).then(({ default: Anthropic }) => ({
      Anthropic,
      // Safe here: the key is the visitor's own and never leaves their browser except to Anthropic.
      client: new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 3 }),
    }));
  }
  return clientPromise;
}

export function forgetKey() {
  clientPromise = null;
  clientKey = null;
}

export async function proTranslate({ apiKey, texts, srcName, tgtName, style, onProgress }) {
  const { Anthropic, client } = await getClient(apiKey);
  const out = new Array(texts.length).fill('');

  for (let start = 0; start < texts.length; start += BATCH) {
    const end = Math.min(texts.length, start + BATCH);
    const ctxFrom = Math.max(0, start - CONTEXT);
    const context = start > 0
      ? `Previous lines, already translated (for context only, do not return them):\n${
        texts.slice(ctxFrom, start).map((t, i) => `[${ctxFrom + i}] ${t}\n→ ${out[ctxFrom + i]}`).join('\n')}\n\n`
      : '';
    const lines = texts.slice(start, end).map((t, i) => `[${start + i}] ${t}`).join('\n');
    const prompt = `Source language: ${srcName}\nTarget language: ${tgtName}\n${
      style ? `User's style instructions: ${style}\n` : ''}\n${context}Lines to translate:\n${lines}`;

    let msg;
    try {
      msg = await client.beta.messages
        .stream({
          model: MODEL,
          max_tokens: 64000,
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
          system: SYSTEM,
          messages: [{ role: 'user', content: prompt }],
        })
        .finalMessage();
    } catch (err) {
      throw new Error(explain(Anthropic, err));
    }

    if (msg.stop_reason === 'refusal') {
      throw new Error('الترجمة الاحترافية رفضت هذا المحتوى. جرّب الترجمة على الجهاز بدلاً منها.');
    }
    if (msg.stop_reason === 'max_tokens') {
      throw new Error('الرد كان أطول من المسموح. جرّب فيديو أقصر.');
    }
    const json = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    let parsed;
    try {
      parsed = JSON.parse(json);
    } catch {
      throw new Error('وصل رد غير مفهوم من خدمة الترجمة. حاول مرة ثانية.');
    }
    for (const { id, text } of parsed.translations || []) {
      if (Number.isInteger(id) && id >= start && id < end) out[id] = String(text);
    }
    // Any line the model skipped keeps its original text rather than going blank.
    for (let i = start; i < end; i++) if (!out[i]) out[i] = texts[i];
    onProgress?.(end, texts.length);
  }
  return out;
}

function explain(Anthropic, err) {
  if (err instanceof Anthropic.AuthenticationError) return 'مفتاح API غير صحيح. تأكد منه وحاول مرة ثانية.';
  if (err instanceof Anthropic.PermissionDeniedError) return 'المفتاح ما عنده صلاحية لهذا النموذج.';
  if (err instanceof Anthropic.RateLimitError) return 'وصلت للحد المسموح من الطلبات. انتظر شوي وحاول مرة ثانية.';
  if (err instanceof Anthropic.BadRequestError) return `الطلب مرفوض: ${err.message}`;
  if (err instanceof Anthropic.APIConnectionError) return 'ما قدرنا نتصل بخدمة الترجمة. تأكد من الإنترنت.';
  if (err instanceof Anthropic.APIError) return `خطأ من خدمة الترجمة (${err.status ?? '؟'}). حاول بعد شوي.`;
  return `صار خطأ في الترجمة الاحترافية: ${err?.message || err}`;
}
