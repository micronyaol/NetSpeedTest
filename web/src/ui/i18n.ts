import { ru } from "./ru";

type Message = keyof typeof ru;
export type Locale = "en" | "ru";
const KEY = "t2s.lang";
const isLocale = (value: unknown): value is Locale => value === "en" || value === "ru";

function browserLocale(): Locale {
  const languages = typeof navigator === "undefined"
    ? []
    : [...navigator.languages, navigator.language];
  for (const language of languages) {
    const primary = language.toLowerCase().split("-")[0];
    if (isLocale(primary)) return primary;
  }
  return "en";
}

function savedLocale(): Locale {
  // The history entry also works across a reload when local storage is blocked.
  const fallback: unknown = globalThis.history?.state?.t2sLang;
  if (isLocale(fallback)) return fallback;
  try {
    const saved = localStorage.getItem(KEY);
    if (isLocale(saved)) return saved;
  } catch {
    /* storage blocked */
  }
  return browserLocale();
}

export const locale = savedLocale();
// Keep the existing browser-specific number and date formatting on English pages.
export const formatLocale = locale === "ru" ? "ru" : undefined;

/** Rebuild the current page in the new language, including kept views and charts. */
export function chooseLocale(next: string): void {
  if (!isLocale(next) || next === locale) return;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    history.replaceState({ ...history.state, t2sLang: next }, "");
    location.reload();
    return;
  }
  if (history.state?.t2sLang) history.replaceState({ ...history.state, t2sLang: null }, "");
  location.reload();
}

function fill(message: string, args: (string | number)[]): string {
  return message.replace(/\{(\d+)\}/g, (part, index: string) => {
    const arg = args[Number(index)];
    return typeof arg === "number" && formatLocale ? arg.toLocaleString(formatLocale) : String(arg ?? part);
  });
}

export function t(message: Message, ...args: (string | number)[]): string {
  return fill(locale === "ru" ? ru[message] : message, args);
}

/** Translate known built-in strings without changing operator text or saved data. */
export function knownText(message: string): string {
  return Object.hasOwn(ru, message) ? t(message as Message) : message;
}

const plurals = new Intl.PluralRules(locale);
const quantities = {
  streams: {
    en: { one: "{0} stream", other: "{0} streams" },
    ru: { one: "{0} поток", few: "{0} потока", many: "{0} потоков", other: "{0} потока" },
  },
  udpSessions: {
    en: { one: "{0} UDP session", other: "{0} UDP sessions" },
    ru: { one: "{0} сеанс UDP", few: "{0} сеанса UDP", many: "{0} сеансов UDP", other: "{0} сеанса UDP" },
  },
} as const;

export function quantity(kind: keyof typeof quantities, count: number): string {
  const forms: Partial<Record<Intl.LDMLPluralRule, string>> & { other: string } = quantities[kind][locale];
  return fill(forms[plurals.select(count)] ?? forms.other, [count]);
}
