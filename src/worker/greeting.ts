// coach.greeting.v1: the Coach writes its own short hello ahead of time so a
// member who just says hi is answered at once, in this Coach's voice. The
// greeting is written from the persona alone: no member, request or account
// data is available to it, and none may appear in it.
export const GREETING_PROTOCOL_TOOL = "coach_provision_greeting";
export const GREETING_LANGUAGES = [
  "en",
  "fr",
  "es",
  "pt",
  "de",
  "it",
  "ja",
  "ru",
  "zh",
] as const;
const LANGUAGE_NAMES: Record<(typeof GREETING_LANGUAGES)[number], string> = {
  en: "English",
  fr: "French",
  es: "Spanish",
  pt: "Portuguese",
  de: "German",
  it: "Italian",
  ja: "Japanese",
  ru: "Russian",
  zh: "Simplified Chinese",
};
export const GREETING_GUIDANCE =
  "\nYou are preparing, ahead of time, the short hello you will give when a member opens the chat and only says hi. You know nothing about that member or their day yet: do not use a name, do not mention any data, plan, workout, meal or time of day, and do not promise anything. One or two short sentences in your own voice that greet them and invite their question. Plain text only: no Markdown, emoji shortcodes, links, line breaks or tool calls.\n";
export const GREETING_REQUEST =
  "Write that greeting twice (two different wordings) in each of these languages: " +
  GREETING_LANGUAGES.map((code) => `${LANGUAGE_NAMES[code]} (${code})`).join(
    ", ",
  ) +
  '. Reply with one JSON object only, keyed by language code, each value an array of two strings, for example {"en":["...","..."],"fr":["...","..."]}.';
const PER_LANGUAGE = 2;
const MAX_TEXT = 280;

/**
 * Accepts only what the backend will accept and nothing that could carry a
 * secret. A greeting that fails any check is dropped, never repaired: with no
 * usable greeting the Coach simply answers a hello like any other message.
 */
export function parseGreetings(
  output: unknown,
  secrets: string[] = [],
): { language: string; text: string }[] {
  if (typeof output !== "string" || output.length > 32768) return [];
  const start = output.indexOf("{");
  const end = output.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(output.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  const greetings: { language: string; text: string }[] = [];
  for (const language of GREETING_LANGUAGES) {
    const value = (parsed as Record<string, unknown>)[language];
    const seen = new Set<string>();
    for (const candidate of Array.isArray(value) ? value : [value]) {
      if (seen.size >= PER_LANGUAGE) break;
      if (typeof candidate !== "string") continue;
      const text = candidate.trim();
      if (
        !text ||
        text.length > MAX_TEXT ||
        /[\u0000-\u001f\u007f<>]/.test(text) ||
        /https?:\/\//i.test(text) ||
        secrets.some((secret) => secret && text.includes(secret)) ||
        seen.has(text)
      )
        continue;
      seen.add(text);
      greetings.push({ language, text });
    }
  }
  return greetings;
}
