// code: ISO/BCP-47 code (used by Whisper and the browser Translator API)
// nllb: NLLB-200 language code (used by the on-device translation model)
export const LANGUAGES = [
  { code: 'ar', nllb: 'arb_Arab', name: 'العربية' },
  { code: 'en', nllb: 'eng_Latn', name: 'الإنجليزية' },
  { code: 'fr', nllb: 'fra_Latn', name: 'الفرنسية' },
  { code: 'es', nllb: 'spa_Latn', name: 'الإسبانية' },
  { code: 'de', nllb: 'deu_Latn', name: 'الألمانية' },
  { code: 'it', nllb: 'ita_Latn', name: 'الإيطالية' },
  { code: 'pt', nllb: 'por_Latn', name: 'البرتغالية' },
  { code: 'ru', nllb: 'rus_Cyrl', name: 'الروسية' },
  { code: 'tr', nllb: 'tur_Latn', name: 'التركية' },
  { code: 'fa', nllb: 'pes_Arab', name: 'الفارسية' },
  { code: 'ur', nllb: 'urd_Arab', name: 'الأردية' },
  { code: 'hi', nllb: 'hin_Deva', name: 'الهندية' },
  { code: 'bn', nllb: 'ben_Beng', name: 'البنغالية' },
  { code: 'zh', nllb: 'zho_Hans', name: 'الصينية' },
  { code: 'ja', nllb: 'jpn_Jpan', name: 'اليابانية' },
  { code: 'ko', nllb: 'kor_Hang', name: 'الكورية' },
  { code: 'id', nllb: 'ind_Latn', name: 'الإندونيسية' },
  { code: 'ms', nllb: 'zsm_Latn', name: 'الماليزية' },
  { code: 'th', nllb: 'tha_Thai', name: 'التايلاندية' },
  { code: 'vi', nllb: 'vie_Latn', name: 'الفيتنامية' },
  { code: 'nl', nllb: 'nld_Latn', name: 'الهولندية' },
  { code: 'pl', nllb: 'pol_Latn', name: 'البولندية' },
  { code: 'uk', nllb: 'ukr_Cyrl', name: 'الأوكرانية' },
  { code: 'sv', nllb: 'swe_Latn', name: 'السويدية' },
  { code: 'el', nllb: 'ell_Grek', name: 'اليونانية' },
  { code: 'he', nllb: 'heb_Hebr', name: 'العبرية' },
  { code: 'ro', nllb: 'ron_Latn', name: 'الرومانية' },
  { code: 'cs', nllb: 'ces_Latn', name: 'التشيكية' },
  { code: 'hu', nllb: 'hun_Latn', name: 'المجرية' },
  { code: 'fi', nllb: 'fin_Latn', name: 'الفنلندية' },
  { code: 'da', nllb: 'dan_Latn', name: 'الدنماركية' },
  { code: 'no', nllb: 'nob_Latn', name: 'النرويجية' },
  { code: 'sw', nllb: 'swh_Latn', name: 'السواحيلية' },
  { code: 'tl', nllb: 'tgl_Latn', name: 'الفلبينية' },
  { code: 'az', nllb: 'azj_Latn', name: 'الأذربيجانية' },
  { code: 'kk', nllb: 'kaz_Cyrl', name: 'الكازاخية' },
  { code: 'uz', nllb: 'uzn_Latn', name: 'الأوزبكية' },
  { code: 'ps', nllb: 'pbt_Arab', name: 'البشتو' },
  { code: 'so', nllb: 'som_Latn', name: 'الصومالية' },
  { code: 'am', nllb: 'amh_Ethi', name: 'الأمهرية' },
  { code: 'ha', nllb: 'hau_Latn', name: 'الهوسا' },
  { code: 'ta', nllb: 'tam_Taml', name: 'التاميلية' },
];

export const RTL = new Set(['ar', 'fa', 'ur', 'he', 'ps']);

export const byCode = (code) => LANGUAGES.find((l) => l.code === code);

// Fallback language guess from the writing system, used only when the
// browser has no built-in LanguageDetector and the user chose "auto".
export function guessFromScript(text) {
  const sample = text.slice(0, 2000);
  const count = (re) => (sample.match(re) || []).length;
  const scores = [
    ['ar', count(/[؀-ۿ]/g)],
    ['ru', count(/[Ѐ-ӿ]/g)],
    ['ja', count(/[぀-ヿ]/g) * 3],
    ['ko', count(/[가-힯]/g)],
    ['zh', count(/[一-鿿]/g)],
    ['hi', count(/[ऀ-ॿ]/g)],
    ['bn', count(/[ঀ-৿]/g)],
    ['ta', count(/[஀-௿]/g)],
    ['th', count(/[฀-๿]/g)],
    ['el', count(/[Ͱ-Ͽ]/g)],
    ['he', count(/[֐-׿]/g)],
    ['am', count(/[ሀ-፿]/g)],
  ].sort((a, b) => b[1] - a[1]);
  return scores[0][1] > 5 ? scores[0][0] : 'en';
}
