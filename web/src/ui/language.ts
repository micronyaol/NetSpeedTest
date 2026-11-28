import { h } from "./dom";
import { chooseLocale, locale, t } from "./i18n";

export function localePicker(): HTMLElement {
  const select = h("select", { class: "picker-select", "aria-label": t("Language") },
    h("option", { value: "en", lang: "en", selected: locale === "en" }, "English"),
    h("option", { value: "ru", lang: "ru", selected: locale === "ru" }, "Русский"),
  );
  select.addEventListener("change", () => chooseLocale(select.value));
  return h("label", { class: "picker language-picker", title: t("Language") }, select);
}

export function localizeShell(): void {
  document.documentElement.lang = locale;
  if (locale === "en") return;
  const attr = (selector: string, name: string, value: string) => document.querySelector(selector)?.setAttribute(name, value);
  const content = (selector: string, value: string) => {
    const el = document.querySelector(selector);
    if (el) el.textContent = value;
  };
  attr('meta[name="description"]', "content", t("Throughput, latency, jitter and packet loss between you and this server."));
  attr(".brand", "aria-label", t("{0} home", document.title));
  attr(".tabs", "aria-label", t("Sections"));
  content('.tabs [data-page="test"]', t("Test"));
  content('.tabs [data-page="monitor"]', t("Monitor"));
  content('.tabs [data-page="diag"]', t("Diag"));
  content('.tabs [data-page="history"]', t("History"));
  attr('.tabs [data-page="help"]', "aria-label", t("Help"));
  attr('.tabs [data-page="help"]', "title", t("Help"));
  attr(".topbar-links", "aria-label", t("Links"));
  attr(".own-footer-links", "aria-label", t("Footer links"));
  content(".footer-powered", t("Powered by"));
  if (document.querySelector(".footer-tagline")?.textContent === "Measurements run in your browser against the selected server") {
    content(".footer-tagline", t("Measurements run in your browser against the selected server"));
  }
}
