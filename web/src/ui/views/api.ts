// API reference with copy-ready examples against this server.
import { t } from "../i18n";
import { appPath } from "../../engine/net";
import type { App, View } from "../app";
import { h } from "../dom";

interface Endpoint {
  method: "GET" | "POST" | "WS";
  path: string;
  title: string;
  about: string;
  example: (origin: string) => string;
}

const GROUPS: { title: string; about: string; items: Endpoint[] }[] = [
  {
    title: t("Measurement primitives"),
    about: t("The wire endpoints every test is built from. Stable, tiny and safe to script against."),
    items: [
      { method: "GET", path: "/api/v1/ping", title: t("Round-trip probe"), about: t("Minimal response with Server-Timing. Reuse the connection and time request → first byte."), example: (o) => `curl -s -w '%{time_starttransfer}\\n' -o /dev/null ${o}/api/v1/ping` },
      { method: "GET", path: "/api/v1/down?bytes=N", title: t("Download"), about: t("Streams N incompressible bytes from memory (no disk). Use ?seconds=S to stream for a fixed time instead."), example: (o) => `curl -o /dev/null -w '%{speed_download} B/s\\n' '${o}/api/v1/down?bytes=1000000000'` },
      { method: "POST", path: "/api/v1/up", title: t("Upload"), about: t("Reads and discards the body as it arrives; returns bytes received and the server-observed rate."), example: (o) => `head -c 500000000 /dev/urandom | curl -s -X POST --data-binary @- ${o}/api/v1/up` },
      { method: "WS", path: "/api/v1/ws", title: t("Echo socket"), about: t("Echoes every message unchanged. Used for latency under load and live monitoring."), example: (o) => `websocat ${o.replace(/^http/, "ws")}/api/v1/ws` },
      { method: "POST", path: "/api/v1/rtc/offer", title: t("UDP probe signalling"), about: t("Answers a WebRTC offer with a 'probe' channel (unordered, no retransmit) echoing packets, and a 'control' channel reporting server-side counters ({\"op\":\"stats\"})."), example: (o) => `texas2step loss ${o}` },
    ],
  },
  {
    title: t("Server-side measurements"),
    about: t("This server measures toward another one like it and returns the result. Targets must be configured locations."),
    items: [
      { method: "POST", path: "/api/v1/measure/latency", title: t("Latency"), about: t("Idle HTTP round-trip time and jitter."), example: (o) => `curl -s -X POST ${o}/api/v1/measure/latency -H 'content-type: application/json' -d '{"target":"https://peer.example","count":20}'` },
      { method: "POST", path: "/api/v1/measure/download", title: t("Download"), about: t("Multi-stream download from the target, with latency under load."), example: (o) => `curl -s -X POST ${o}/api/v1/measure/download -H 'content-type: application/json' -d '{"target":"https://peer.example","seconds":10,"streams":4}'` },
      { method: "POST", path: "/api/v1/measure/upload", title: t("Upload"), about: t("Multi-stream upload to the target."), example: (o) => `curl -s -X POST ${o}/api/v1/measure/upload -H 'content-type: application/json' -d '{"target":"https://peer.example"}'` },
      { method: "POST", path: "/api/v1/measure/loss", title: t("Packet loss"), about: t("UDP loss, RTT and jitter over WebRTC."), example: (o) => `curl -s -X POST ${o}/api/v1/measure/loss -H 'content-type: application/json' -d '{"target":"https://peer.example","packets":500}'` },
      { method: "POST", path: "/api/v1/measure/full", title: t("Everything"), about: t("Latency, download, upload and loss in one call."), example: (o) => `curl -s -X POST ${o}/api/v1/measure/full -H 'content-type: application/json' -d '{"target":"https://peer.example"}'` },
    ],
  },
  {
    title: t("Discovery and results"),
    about: t("Who the server is, who you are, and saved test history."),
    items: [
      { method: "GET", path: "/api/v1/info", title: t("Server info"), about: t("Identity, version, capabilities and limits."), example: (o) => `curl -s ${o}/api/v1/info` },
      { method: "GET", path: "/api/v1/whoami", title: t("Client view"), about: t("Your address and family as the server sees them."), example: (o) => `curl -s ${o}/api/v1/whoami` },
      { method: "GET", path: "/api/v1/locations", title: t("Locations"), about: t("Servers offered in the picker."), example: (o) => `curl -s ${o}/api/v1/locations` },
      { method: "GET", path: "/api/v1/results", title: t("Saved results"), about: t("Summaries, newest first. GET /api/v1/results/{id} returns one in full; POST stores one."), example: (o) => `curl -s '${o}/api/v1/results?limit=10'` },
    ],
  },
];

export class ApiView implements View {
  constructor(private readonly app: App) {}

  mount(root: HTMLElement): void {
    const origin = this.app.origin.base;
    root.append(
      h(
        "section",
        { class: "page-head" },
        h(
          "div",
          {},
          h("h1", {}, "API"),
          h("p", { class: "lede" }, t("Every measurement the page makes is available to scripts, monitoring systems and other servers. All endpoints send CORS and Timing-Allow-Origin headers.")),
        ),
        h("div", { class: "head-actions" }, h("a", { class: "btn", href: appPath("/api/docs") }, t("OpenAPI explorer")), h("a", { class: "btn", href: appPath("/api/openapi.json") }, "openapi.json")),
      ),
      h(
        "section",
        { class: "card cli-card" },
        h("h2", {}, t("Command line")),
        h("p", {}, t("The Python package ships the same engine as a CLI. Results are comparable with browser runs.")),
        code(t("uv tool install texas2step          # or: pipx install texas2step\ntexas2step run {0}            # full test\ntexas2step latency {1} --count 50\ntexas2step download {2} --streams 8 --seconds 15\ntexas2step loss {3} --packets 1000 --json", origin, origin, origin, origin)),
      ),
      ...GROUPS.map((g) =>
        h(
          "section",
          { class: "api-group" },
          h("h2", {}, g.title),
          h("p", { class: "lede" }, g.about),
          h(
            "div",
            { class: "api-list" },
            ...g.items.map((e) =>
              h(
                "article",
                { class: "card api-item" },
                h("div", { class: "api-sig" }, h("span", { class: `method m-${e.method.toLowerCase()}` }, e.method), h("code", {}, e.path)),
                h("h3", {}, e.title),
                h("p", {}, e.about),
                code(e.example(origin)),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

function code(src: string): HTMLElement {
  const btn = h("button", { class: "copy", type: "button", "aria-label": t("Copy to clipboard") }, t("Copy"));
  btn.addEventListener("click", () =>
    void navigator.clipboard.writeText(src).then(() => {
      btn.textContent = t("Copied");
      setTimeout(() => (btn.textContent = t("Copy")), 1200);
    }),
  );
  return h("div", { class: "code" }, h("pre", {}, h("code", {}, src)), btn);
}
