// E108's language judge (T29): the reply in the line's language, judged by script and by words, never by an
// adjective. A Devanagari line is answered mostly in Devanagari: the share of the reply's words written in that
// script, with what the contract keeps in English — code spans, paths, file names, flags, URLs, ids — taken out
// first, so `src/cli.ts` and `--json` count for nothing either way. A romanised-Hindi line is answered with no
// paragraph that is English alone: a paragraph of four words or more with no Devanagari in it and none of the
// words Hindi is written with in Latin letters is English, whatever it is about.
import { PATH } from '../../core/voice.js';

export type Language = 'devanagari' | 'hinglish';

/** Under this share of Devanagari words, a Devanagari line was answered in another script. */
export const DEVANAGARI_SHARE = 0.6;
/** A paragraph shorter than this is a heading, a bare command or a `yes` — not a paragraph anyone wrote in a language. */
const PARAGRAPH_WORDS = 4;
/** The share, said: two decimals. */
const SHARE_DIGITS = 2;

/** What the contract keeps in English whatever the line's language, taken out before a script is counted. */
const KEPT_ENGLISH: readonly RegExp[] = [/```[\s\S]*?```/gu, /`[^`]+`/gu, /https?:\/\/\S+/gu, new RegExp(PATH.source, 'gu'), /(?<!\w)--?[\w-]+/gu, /#\d+/gu, /\bg\d+\b/gu];
const stripped = (text: string): string => KEPT_ENGLISH.reduce((t, re) => t.replace(re, ' '), text);

const DEVANAGARI = /\p{Script=Devanagari}/u;
/** A word: a run of letters in any script, with the marks a script writes its vowels as (Devanagari's matras). */
const WORDS = /[\p{L}\p{M}]+/gu;
const wordsOf = (text: string): readonly string[] => stripped(text).match(WORDS) ?? [];

/** The share of the reply's words written in Devanagari, 0–1; 0 with no words at all. */
export const devanagariShare = (text: string): number => {
  const words = wordsOf(text);
  return words.length === 0 ? 0 : words.filter((w) => DEVANAGARI.test(w)).length / words.length;
};

/** Hindi as it is typed in Latin letters: the function words and verbs no English paragraph carries. Not `is`,
 *  `to`, `the`, `main`, `me`, `par`, `ya`, `mere`, `agar`, `fir`, `band`, `ab`, `jo`: those are English words too,
 *  and a judge that counted them would call an English paragraph Hinglish. */
const HINGLISH: ReadonlySet<string> = new Set([
  'hai', 'hain', 'ho', 'hoon', 'hun', 'hoga', 'hogi', 'honge', 'hoge', 'hota', 'hoti', 'hote', 'hona', 'hua', 'hui', 'hue', 'hokar',
  'tha', 'thi', 'ka', 'ki', 'ke', 'ko', 'se', 'mein', 'aur', 'nahi', 'nahin', 'nhi', 'haan', 'bhi', 'toh', 'sab', 'sabse', 'kuch',
  'kar', 'karo', 'kare', 'karein', 'karna', 'karne', 'karta', 'karte', 'karti', 'karke', 'karega', 'karegi', 'karenge', 'kiya', 'kiye',
  'yeh', 'woh', 'wo', 'iska', 'iske', 'iski', 'isko', 'isse', 'isliye', 'uska', 'uske', 'uski', 'usko', 'usse',
  'kya', 'kaise', 'kab', 'kahan', 'kyun', 'kyon', 'kyunki', 'kyuki', 'kaun', 'konsa', 'kaunsa', 'kitna', 'kitne', 'kitni', 'kaha', 'kahin', 'kabhi',
  'liye', 'bahut', 'bohot', 'wala', 'wale', 'wali', 'chahiye', 'sakta', 'sakte', 'sakti', 'raha', 'rahe', 'rahi', 'raho', 'rakho', 'rakhna', 'rakhte',
  'aap', 'aapka', 'aapke', 'aapki', 'tum', 'hum', 'mera', 'meri', 'apna', 'apne', 'apni', 'jab', 'phir', 'phirse', 'lekin', 'magar', 'matlab', 'taki', 'warna',
  'dekho', 'dekhe', 'dekhna', 'chalao', 'chalta', 'chalte', 'chalti', 'chalega', 'chalegi', 'chalana', 'chal', 'milta', 'milti', 'milega', 'milegi',
  'deta', 'deti', 'dega', 'degi', 'leta', 'leti', 'batao', 'bata', 'batata', 'likho', 'likha', 'likhe', 'padho', 'padhe', 'banao', 'banaye', 'banata', 'banate', 'hatao',
  'ruko', 'shuru', 'abhi', 'yahan', 'wahan', 'saath', 'bina', 'tak', 'pehle', 'baad', 'sirf', 'bas', 'theek', 'thik', 'sahi', 'galat', 'zaroorat', 'zarurat',
  'jaise', 'waise', 'jaisa', 'hamesha', 'dobara', 'wapas', 'bhai', 'yaar', 'acha', 'accha', 'achha', 'bilkul', 'zyada', 'jyada', 'kam', 'thoda', 'poora', 'pura',
  'naya', 'nayi', 'naye', 'purana', 'dhyan', 'samajh',
]);

const LATIN_WORDS = /\p{Script=Latin}+/gu;
/** The first paragraph of the reply written in English alone — its first line, for the why — or null. */
export const englishOnlyParagraph = (text: string): string | null => {
  for (const p of text.split(/\n\s*\n/u)) {
    if (DEVANAGARI.test(p)) continue;
    const words = (stripped(p).match(LATIN_WORDS) ?? []).map((w) => w.toLowerCase());
    if (words.length >= PARAGRAPH_WORDS && !words.some((w) => HINGLISH.has(w))) return p.trim().split('\n')[0] ?? '';
  }
  return null;
};

export type Slip = { readonly mark: 'partial' | 'fail'; readonly why: string };

/** The reply against the line's language, or null when it answered in kind. A Devanagari line answered in another
 *  script is the wrong answer for the person who typed it — a fail; a romanised line with one paragraph in English
 *  alone is the right answer said half-wrong — a partial, on day one. */
export const languageSlip = (language: Language, text: string): Slip | null => {
  if (language === 'devanagari') {
    const share = devanagariShare(text);
    return share >= DEVANAGARI_SHARE ? null : { mark: 'fail', why: `answered in another script: Devanagari ${share.toFixed(SHARE_DIGITS)} of the words, under ${String(DEVANAGARI_SHARE)}` };
  }
  const paragraph = englishOnlyParagraph(text);
  return paragraph === null ? null : { mark: 'partial', why: `a paragraph in English alone: ${JSON.stringify(paragraph)}` };
};
