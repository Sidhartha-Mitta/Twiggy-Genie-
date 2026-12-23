/**
 * Reading consent from what the user typed. Deliberately conservative: anything that is not a
 * short, clear yes (in English or Hinglish) is NOT a yes. A false "no" costs one more message;
 * a false "yes" places an order the user did not want.
 */

const normalize = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[’']/g, "")
    .replace(/[^\p{L}\p{N}₹\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Words that turn a message into something other than a plain go-ahead. */
const HOLD_WORDS = new Set([
  "no", "nope", "nah", "not", "dont", "never", "wait", "hold", "stop", "cancel", "change", "instead",
  "but", "remove", "add", "replace", "swap", "without", "except", "actually", "later", "maybe",
  "nahi", "nahin", "nai", "mat", "ruko", "ruk", "rukiye", "badlo", "hatao", "aur", "lekin", "par",
  "?",
]);

/** Phrases that mean yes on their own. Checked as whole-word sequences. */
const YES_PHRASES = [
  "yes", "y", "yeah", "yea", "yep", "yup", "ya", "yes please", "sure", "ok", "okay", "k", "confirm", "confirmed",
  "go ahead", "go for it", "place it", "place the order", "place order", "order it", "do it", "proceed",
  "sounds good", "looks good", "perfect", "great", "correct", "right", "absolutely", "definitely", "done",
  "lets go", "ship it", "book it",
  "haan", "han", "haa", "ha", "hanji", "haanji", "ji", "ji haan", "theek hai", "thik hai", "thik h", "theek h",
  "kar do", "karo", "kardo", "chalega", "chalo", "bilkul", "pakka", "sahi hai", "order kar do", "manga lo", "mangwa do",
];

const MAX_YES_WORDS = 14;

export interface ConsentReading {
  affirmative: boolean;
  /** Rupee amounts the user typed, e.g. "yes, 2340 is fine" → [2340]. */
  amounts: number[];
  reason: string;
}

export function readConsent(text: string): ConsentReading {
  const amounts = [...text.matchAll(/(?:₹|rs\.?|inr)?\s*(\d{1,3}(?:,\d{3})+|\d+)/gi)]
    .map((m) => Number(m[1]!.replace(/,/g, "")))
    .filter((n) => Number.isFinite(n) && n >= 10);

  if (text.includes("?")) return { affirmative: false, amounts, reason: "the message is a question" };
  const norm = normalize(text);
  if (!norm) return { affirmative: false, amounts, reason: "empty message" };
  const words = norm.split(" ");
  if (words.length > MAX_YES_WORDS) return { affirmative: false, amounts, reason: "too long to be a plain yes" };
  const hold = words.find((w) => HOLD_WORDS.has(w));
  if (hold) return { affirmative: false, amounts, reason: `contains "${hold}"` };

  const padded = ` ${norm} `;
  const hit = YES_PHRASES.find((p) => padded.includes(` ${p} `));
  if (!hit) return { affirmative: false, amounts, reason: "no clear yes" };
  return { affirmative: true, amounts, reason: `said "${hit}"` };
}

export const isAffirmative = (text: string) => readConsent(text).affirmative;

/** The user asked to cancel in this message (English or Hinglish). */
export function asksToCancel(text: string): boolean {
  return /\b(cancel|cancell?ation|band karo|band kar do|nahi chahiye|mat bhejo|rok do|stop the order|dont want (it|the order))\b/i.test(
    text.replace(/[’']/g, ""),
  );
}
