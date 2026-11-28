"""Exercise the browser's TypeScript localization with the existing esbuild/Node setup."""

import json
import shutil
import subprocess
from pathlib import Path

import pytest

WEB = Path(__file__).resolve().parent.parent / "web"
NODE = shutil.which("node")
pytestmark = pytest.mark.skipif(
    not (NODE and (WEB / "node_modules" / "esbuild").is_dir()), reason="needs Node and make web"
)

BUNDLE = """
import { build } from "esbuild";
import { readFileSync } from "node:fs";
const { outputFiles } = await build({
  stdin: { contents: readFileSync(0, "utf8"), resolveDir: process.cwd(), loader: "js" },
  bundle: true, write: false, format: "esm", platform: "node",
});
process.stdout.write(outputFiles[0].text);
"""

ENTRY = """
class Element {
  constructor() {
    this.attrs = {};
    this.children = [];
    this.events = {};
  }
  setAttribute(key, value) { this.attrs[key] = value; }
  append(child) { this.children.push(child); }
  addEventListener(event, fn) { this.events[event] = fn; }
}

const original = process.argv[2];
const next = process.argv[3];
const browserLanguages = (process.argv[4] ?? "en-US").split(",");
let saved = original;
let reloaded = false;
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { languages: browserLanguages, language: browserLanguages[0] },
});
globalThis.Node = Element;
const tab = new Element();
const tagline = new Element();
tagline.textContent = "Welcome from the site operator.";
const elements = { '.tabs [data-page="history"]': tab, ".footer-tagline": tagline };
globalThis.document = {
  documentElement: { lang: "en", dataset: { themeOptions: "light dark", defaultTheme: "dark" } },
  querySelector: (selector) => elements[selector] ?? null,
  createElement: () => new Element(),
};
globalThis.localStorage = {
  getItem: () => saved,
  setItem: (key, value) => { if (key === "t2s.lang") saved = value; },
};
globalThis.history = { state: null };
globalThis.location = { reload: () => { reloaded = true; } };

const { localePicker, localizeShell } = await import("./src/ui/language.ts");
const { errorText, lossNote, refusalText } = await import("./src/ui/errors.ts");
const { t, quantity } = await import("./src/ui/i18n.ts");
const { ms, text } = await import("./src/ui/format.ts");
const { ru } = await import("./src/ui/ru.ts");
const { THEMES, offeredThemes } = await import("./src/ui/theme.ts");

localizeShell();
const select = localePicker().children[0];
select.value = next;
select.events.change();
process.stdout.write(JSON.stringify({
  lang: document.documentElement.lang,
  label: select.attrs["aria-label"],
  options: select.children.map((opt) => [opt.attrs.value, opt.attrs.lang, "selected" in opt.attrs]),
  saved, reloaded,
  history: tab.textContent,
  tagline: tagline.textContent,
  darkTheme: THEMES.find(({ id }) => id === "dark")?.label,
  offeredThemes: offeredThemes().map(({ id }) => id),
  badCode: t("That isn't the current code. Check it with the service desk."),
  refusal: refusalText("This server is busy. Try again in a few minutes."),
  customRefusal: refusalText("Scheduled maintenance"),
  error: errorText(new Error("404 no such result")),
  loss: lossNote("UDP unavailable; measured over TCP, where loss shows up as delay, not drops." +
    " (WebRTC disabled on server)"),
  figure: text(ms(12.5)),
  counts: [1, 2, 5, 11, 21].map((n) => quantity("streams", n)),
  placeholders: Object.entries(ru).map(([en, ru]) =>
    [en.match(/\\{\\d+\\}/g), ru.match(/\\{\\d+\\}/g)]),
}));
"""


@pytest.fixture(scope="module")
def localized():
    node = NODE or "node"
    bundle = subprocess.run(
        [node, "--input-type=module", "-e", BUNDLE],
        cwd=WEB,
        input=ENTRY.encode(),
        capture_output=True,
        check=True,
    ).stdout

    def run(saved: str, next_locale: str, browser_languages: str = "en-US") -> dict:
        result = subprocess.run(
            [node, "--input-type=module", "-", saved, next_locale, browser_languages],
            input=bundle,
            capture_output=True,
            check=True,
        )
        return json.loads(result.stdout)

    return run


def test_locale_selector_uses_browser_default_and_persists_manual_choice(localized):
    ru = localized("", "ru", "ru-RU,ru,en-US")
    assert ru["lang"] == "ru"
    assert ru["label"] == "Язык"
    assert ru["options"] == [["en", "en", False], ["ru", "ru", True]]
    assert ru["saved"] == "" and not ru["reloaded"]

    en = localized("", "ru", "en-US,en")
    assert en["lang"] == "en"
    assert en["label"] == "Language"
    assert en["options"] == [["en", "en", True], ["ru", "ru", False]]
    assert en["saved"] == "ru" and en["reloaded"]

    saved = localized("ru", "ru", "en-US,en")
    assert saved["lang"] == "ru"
    assert saved["history"] == "История"
    assert saved["tagline"] == "Welcome from the site operator."
    assert saved["darkTheme"] == "Тёмная"


def test_locale_selector_uses_first_supported_browser_language(localized):
    ru = localized("", "ru", "fr-FR,ru-RU,en-US")
    assert ru["lang"] == "ru"
    en = localized("", "en", "fr-FR,de-DE")
    assert en["lang"] == "en"


def test_russian_errors_and_results(localized):
    ru = localized("ru", "ru")
    assert not ru["reloaded"]
    assert ru["badCode"] == "Код неверный или устарел. Уточните код в службе поддержки."
    assert ru["refusal"] == "Сервер занят. Повторите попытку через несколько минут."
    assert ru["customRefusal"] == "Scheduled maintenance"
    assert ru["error"] == "Ошибка HTTP 404: результат не найден"
    assert "Измерение выполнено по TCP" in ru["loss"]
    assert ru["loss"].endswith("(WebRTC отключён на сервере)")
    assert ru["figure"] == "12,5 мс"
    assert ru["counts"] == ["1 поток", "2 потока", "5 потоков", "11 потоков", "21 поток"]
    assert localized("en", "en")["figure"].endswith(" ms")


def test_russian_messages_keep_interpolation_placeholders(localized):
    for english, russian in localized("ru", "ru")["placeholders"]:
        assert sorted(english or []) == sorted(russian or [])


def test_site_theme_allow_list_limits_the_picker(localized):
    assert localized("", "en")["offeredThemes"] == ["light", "dark"]
