import { knownText, locale, t } from "./i18n";

/** Present known errors without changing the engine's errors or the server's responses. */
export function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (locale === "en") return message;
  const exact = knownText(message);
  if (exact !== message) return exact;
  const http = /^(\d{3})(?: (.*))?$/.exec(message);
  if (http) return http[2] ? t("HTTP {0}: {1}", http[1]!, knownText(http[2])) : t("HTTP {0}", http[1]!);
  const family = /^the server offers no (IPv[46]) address for UDP$/.exec(message);
  if (family) return t("the server offers no {0} address for UDP", family[1]!);
  const ping = /^the server answered (\d+) to a ping$/.exec(message);
  if (ping) return t("the server answered {0} to a ping", ping[1]!);
  const download = /^download failed: (\d+)$/.exec(message);
  if (download) return t("download failed: {0}", download[1]!);
  if (["Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource."].includes(message)) return t("Network request failed");
  return message;
}

export function refusalText(message: string): string {
  return message === "Testing temporarily disabled." || message === "This server is busy. Try again in a few minutes." ? t(message) : message;
}

const FALLBACK = "UDP unavailable; measured over TCP, where loss shows up as delay, not drops.";

export function lossNote(note: string): string {
  if (note === FALLBACK) return t(FALLBACK);
  const start = `${FALLBACK} (`;
  if (note.startsWith(start) && note.endsWith(")")) {
    return t("{0} ({1})", t(FALLBACK), errorText(note.slice(start.length, -1)));
  }
  return note;
}
