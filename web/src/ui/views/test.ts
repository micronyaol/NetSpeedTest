// The main view: run a test (or show a saved one) with live instruments and charts.
import { formatLocale, knownText, quantity, t as tr } from "../i18n";
import { appPath, NeedsCode, Refused, REFUSED } from "../../engine/net";
import { reachHttp3 } from "../../engine/latency";
import { callQuality, responsiveness, seqRuns } from "../../engine/quality";
import { type Phase, PHASES, type RunEvents, TestRun } from "../../engine/runner";
import type { CallQuality, CallRating, CallSide, Direction, Level, LossResult, RateLimit, Readiness, Responsiveness, ResponsivenessSide, TestResult, ThroughputResult } from "../../types";
import type { App, HttpVersion, Settings, View } from "../app";
import { awakeSwitch } from "../awake";
import { LatencyChart } from "../charts/latency";
import { PacketGrid } from "../charts/packets";
import { StreamsChart } from "../charts/streams";
import { ThroughputChart } from "../charts/throughput";
import { codeChip } from "../codechip";
import { clear, h, s, setText } from "../dom";
import { errorText, lossNote, refusalText } from "../errors";
import { fixed, bytes, type Formatted, ms, pct, rate, text, when } from "../format";
import { Gauge } from "../gauge";
import { LinkView } from "../link";

const PHASE_LABEL: Record<Phase, string> = {
  latency: tr("Latency"),
  download: tr("Download"),
  one: tr("One stream"),
  upload: tr("Upload"),
  loss: tr("Packet loss"),
};

interface Tile {
  el: HTMLElement;
  value: HTMLElement;
  unit: HTMLElement;
  sub: HTMLElement;
}

function tile(key: string, label: string, color?: string): Tile {
  const value = h("span", { class: "tile-value" }, "—");
  const unit = h("span", { class: "tile-unit" }, "");
  const sub = h("div", { class: "tile-sub" }, "");
  const el = h(
    "div",
    { class: "tile", "data-key": key },
    h("div", { class: "tile-label" }, color ? h("span", { class: "legend-key dot", style: `--key:${color}` }) : null, label),
    h("div", { class: "tile-figure" }, value, unit),
    sub,
  );
  return { el, value, unit, sub };
}

function put(t: Tile, f: Formatted, sub = ""): void {
  setText(t.value, f.value);
  setText(t.unit, f.value === "—" ? "" : f.unit);
  setText(t.sub, sub);
  t.sub.classList.remove("wraps");
}

/** When a transfer's rate fell, as "4.2s" or "12s". */
const fellAt = (l: RateLimit) => tr("{0}s", l.at_s.toLocaleString(formatLocale, { maximumFractionDigits: 1 }));

/** A rate with a non-breaking space, for small print that may wrap. */
const nb = (mbps: number) => text(rate(mbps)).replace(" ", "\u00a0");

/** A rate limit in words: the rate before, when it fell and to what. */
const limitText = (l: RateLimit) => tr("{0} until {1}, {2} in, then {3} to the end", text(rate(l.from_mbps)), fellAt(l), bytes(l.before_bytes), text(rate(l.to_mbps)));

/** A transfer's rate limit in its tile's small print, in place of its peak: the lower rate
 * and when it came, then the rate before. It wraps, as a phone's narrow tile needs, but never
 * between a figure and its unit. */
function putLimit(t: Tile, l: RateLimit): void {
  t.sub.classList.add("wraps");
  t.sub.replaceChildren(h("span", { class: "grade limit" }, tr("Rate limit")), tr(" {0} after {1}", nb(l.to_mbps), fellAt(l)), h("br"), tr("{0} before", nb(l.from_mbps)));
}

/** The busiest server worker's share of a core during a transfer, in words. */
const cpuText = (t: ThroughputResult) => tr("{0}, the busiest worker process{1}", coreText(t.server_cpu!), bound(t) ? tr(": CPU‑bound, the server set the rate") : "");

/** A worker process at this share of a core set the transfer's rate (cpu.py's BOUND). */
const BOUND = 0.9;
const bound = (t: ThroughputResult) => (t.server_cpu ?? 0) >= BOUND;
const coreText = (cpu: number) => tr("{0}% of a core", Math.round(cpu * 100));

/** A transfer the server's CPU held back, in its tile's small print, above what it had. It
 * wraps, as a phone's narrow tile needs, but never between a figure and its unit. */
function putBound(t: Tile, cpu: number, sub: string): void {
  t.sub.classList.add("wraps");
  t.sub.replaceChildren(h("span", { class: "grade limit" }, tr("Server CPU-bound")), tr(" {0}% of a core", Math.round(cpu * 100)), h("br"), sub.replace(/(\d) /g, "$1\u00a0"));
}

const BOUND_NOTE = tr("A worker process on the server ran at a full core, so the server's CPU, not the network, set this rate.");

const share = (v: number) => `${Math.round(v * 100)}%`;

/** A transfer the device held back, in its tile's small print: what showed it. */
function deviceShort(t: ThroughputResult): string {
  if (t.device_bound === "window") return tr("server waited {0}", share(t.device_window ?? 0));
  if (t.device_bound === "cpu") return tr("{0} of a core", share(t.device_cpu ?? 0));
  return tr("page behind {0}", share(t.device_full_reads ?? 0));
}

/** The device, not the network, set the rate (docs/methodology.md#when-the-device-is-the-limit). */
function deviceNote(t: ThroughputResult): string {
  if (t.device_bound === "window") return tr("Device-bound: the server waited on this device {0} of the time, as it didn't take the data as fast as the server could send it, so the device, not the network, set this rate.", share(t.device_window ?? 0));
  if (t.device_bound === "cpu") return tr("Device-bound: the command line ran at {0} of a core, so the computer, not the network, set this rate.", share(t.device_cpu ?? 0));
  return tr("Device-bound: the page fell behind, with {0} of the data waiting for it to read it, so the device, not the network, set this rate.", share(t.device_full_reads ?? 0));
}

/** A transfer the device held back, in its tile's small print, above what it had. */
function putDevice(tile: Tile, t: ThroughputResult, sub: string): void {
  tile.sub.classList.add("wraps");
  tile.sub.replaceChildren(h("span", { class: "grade limit" }, tr("Device-bound")), ` ${deviceShort(t)}`, h("br"), sub.replace(/(\d) /g, "$1\u00a0"));
}

/** A tile's tooltip: its rate limit and whether the server's CPU or the device held it back. */
function tileNote(t: ThroughputResult, before = ""): string {
  const limit = t.rate_limit ? tr("Rate limit: {0}. {1}", limitText(t.rate_limit), LIMIT_NOTE) : "";
  const cpu = bound(t) ? tr("Server CPU-bound: {0}. {1}", coreText(t.server_cpu!), BOUND_NOTE) : t.device_bound ? deviceNote(t) : "";
  return [before, limit, cpu].filter(Boolean).join(" ");
}

/** What the device did during a transfer, for All measurements. */
function deviceText(t: ThroughputResult): string | null {
  const parts = [
    t.device_window !== undefined ? tr("server waited {0}", share(t.device_window)) : "",
    t.device_cpu !== undefined ? tr("the command line at {0} of a core", share(t.device_cpu)) : "",
    t.device_busy !== undefined ? tr("browser busy/late {0} (95th percentile {1})", share(t.device_busy), text(ms(t.device_lag_ms ?? 0))) : "",
    t.device_full_reads !== undefined ? tr("page behind {0}", share(t.device_full_reads)) : "",
    t.device_long_ms !== undefined ? tr("long stalls {0} ms", Math.round(t.device_long_ms).toLocaleString(formatLocale)) : "",
  ].filter(Boolean);
  if (!parts.length) return null;
  return `${t.device_bound && !bound(t) ? tr("Device-bound: ") : ""}${parts.join(" · ")}`;
}

/** The server kernel's round-trip time on the connection while it carried a download. */
const serverRttText = (t: ThroughputResult) => (t.server_rtt_ms !== undefined ? tr("{0} while running{1}", text(ms(t.server_rtt_ms)), t.server_min_rtt_ms !== undefined ? tr(" · lowest {0}", text(ms(t.server_min_rtt_ms))) : "") : null);

/** The page ran late this share of the call test or more: its timing may read worse than the path. */
const CALL_BUSY = 0.25;

const HTTP_NAME: Record<HttpVersion, string> = { http1: "HTTP/1.1", http3: "HTTP/3" };

/** The browser's or the server's word for an HTTP version, as the page writes it. */
function httpWord(p: string | null | undefined): string {
  const s = p ?? "";
  if (/^(h3|http\/3)/i.test(s)) return "HTTP/3";
  if (/^(h2|http\/2)/i.test(s)) return "HTTP/2";
  if (/^http\/1\.1$/i.test(s)) return "HTTP/1.1";
  return s;
}

const LIMIT_NOTE = tr("The rate held, then stepped down and stayed down: a shaper, a policer or the end of a speed boost. The big figure is the mean after ramp-up, both rates together.");

function card(title: string, subtitle: string, body: HTMLElement, extra = ""): HTMLElement {
  return h(
    "section",
    { class: `card chart-card ${extra}` },
    h("header", { class: "card-head" }, h("h2", {}, title), h("p", {}, subtitle)),
    body,
  );
}

const LEVEL: Record<Level, { label: string; icon: string }> = {
  great: { label: tr("Great"), icon: "M5 12.5l4.5 4.5L19 7.5" },
  good: { label: tr("Good"), icon: "M5 12.5l4.5 4.5L19 7.5" },
  fair: { label: tr("Fair"), icon: "M12 7v6m0 4v.01" },
  poor: { label: tr("Poor"), icon: "M7 7l10 10M17 7 7 17" },
  unknown: { label: tr("Unknown"), icon: "M12 7v.01M12 11v6" },
};

const RATING: Record<CallRating, string> = {
  excellent: tr("Excellent"),
  good: tr("Good"),
  fair: tr("Fair"),
  poor: tr("Poor"),
  bad: tr("Bad"),
};

/** Whether the test's streams shared one connection: HTTP/2 or 3, from a browser. */
const shared = (r: TestResult) => /^h[23]$/i.test(r.client.protocol ?? "") && r.tool.startsWith("texas2step-web/");

/** Whether a gap a caller would hear rated this call below its score's own rating. */
const gapped = (c: CallSide) => c.rating !== (c.mos_rating ?? c.rating);

/** A call's rating in words, and why when a gap lowered it. */
const rated = (c: CallSide) => (gapped(c) ? tr("{0} for its gap (the score alone: {1})", RATING[c.rating].toLowerCase(), RATING[c.mos_rating].toLowerCase()) : RATING[c.rating].toLowerCase());

/** Each direction's figure, what you hear first: "↓ 0 · ↑ 2". */
const ways = (call: CallQuality, f: (side: CallSide) => string) => `↓ ${f(call.down!)} · ↑ ${f(call.up!)}`;

/** A share and how many: "0.60 % (3)". */
const counted = (share: number | null, n: number | null | undefined) => `${text(pct(share))}${n === null || n === undefined ? "" : ` (${n.toLocaleString(formatLocale)})`}`;

/**
 * The probes lost each way: how many, and which, by sequence number, where the result
 * says. Results from before the counts give shares alone, and the probes lost on the way
 * to the server alone, placed by the server's counts: the rest went on the way back.
 */
function lostWays(l: LossResult): { up: number | null; down: number | null; upSeqs: number[] | null; downSeqs: number[] | null; counted: boolean } {
  const up = l.up_lost ?? (l.up_loss_pct === null ? null : Math.round((l.up_loss_pct * l.sent) / 100));
  const down = l.down_lost ?? (l.down_loss_pct === null ? null : Math.round((l.down_loss_pct * (l.sent - (up ?? 0))) / 100));
  const upSeqs = l.lost_upstream ?? null;
  const ups = new Set(upSeqs ?? []);
  const downSeqs = l.lost_downstream ?? (upSeqs ? l.packets.flatMap((p, i) => (p === null && !ups.has(i) ? [i] : [])) : null);
  return { up, down, upSeqs, downSeqs, counted: l.placed !== "seen" };
}

/** Which probes were lost each way, by number: "↑ to the server: #12, #340 · ↓ from the
 * server: #77". */
function lostList(w: ReturnType<typeof lostWays>, most = 10): string {
  return [
    w.upSeqs?.length ? tr("↑ lost to the server: {0}", seqRuns(w.upSeqs, most)) : "",
    w.downSeqs?.length ? tr("↓ lost from the server: {0}", seqRuns(w.downSeqs, most)) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

const USE_ICON: Record<Readiness["id"], string> = {
  streaming: "M3 5h18v12H3zM8 21h8M10 8.5v5l4.5-2.5z",
  calls: "M3 7h12v10H3zM15 10.5l6-3.5v10l-6-3.5",
  interactive: "M3 5h18v14H3zM7 10l3 2.5L7 15M12.5 15H17",
  transfers: "M7 20V5M3.5 8.5 7 5l3.5 3.5M17 4v15m-3.5-3.5L17 19l3.5-3.5",
};

function glyph(d: string, cls = "glyph"): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", cls);
  svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
  p.setAttribute("d", d);
  svg.append(p);
  return svg;
}

export class TestView implements View {
  private gauge!: Gauge;
  private link!: LinkView;
  private rail!: HTMLElement;
  private status!: HTMLElement;
  private tiles!: Record<"download" | "upload" | "latency" | "jitter" | "loss" | "bloat" | "call" | "rpm" | "one", Tile>;
  private throughput!: ThroughputChart;
  private latency!: LatencyChart;
  private packets!: PacketGrid;
  private packetStats!: HTMLElement;
  private streams!: StreamsChart;
  private throughputNote!: HTMLElement; // over HTTP/2 or 3, the streams shared one connection
  private readiness!: HTMLElement;
  private details!: HTMLElement;
  private actions!: HTMLElement;
  private banner!: HTMLElement;
  private options!: HTMLElement;
  private refreshOptions: (() => void)[] = [];
  private run: TestRun | null = null;
  private starting = false; // a test on its way: the server asked, HTTP/3 reached
  private result: TestResult | null = null;
  private shareToken = "";
  /** Whether the page shows a saved result (/r/<id>) rather than a test from this visit. */
  private showingSaved = false;
  private noted = false; // the status line says the server's traffic limit is reached, or it asks for the code
  private away = false; // another page is shown
  private left = false; // the test running was stopped by going to another page
  private off: (() => void) | null = null;

  constructor(private readonly app: App) {}

  mount(root: HTMLElement, params: Record<string, string>): void {
    this.gauge = new Gauge(() => void this.toggle());
    this.link = new LinkView();
    this.rail = h("ol", { class: "rail", "aria-label": tr("Test phases") });
    for (const p of PHASES) {
      this.rail.append(
        h("li", { class: "rail-step", "data-phase": p, "data-state": "pending" }, h("span", { class: "rail-dot" }), h("span", { class: "rail-name" }, PHASE_LABEL[p]), h("span", { class: "rail-value" }, "")),
      );
    }
    this.status = h("p", { class: "status", role: "status" });
    this.tiles = {
      download: tile("download", tr("Download"), "var(--dl)"),
      upload: tile("upload", tr("Upload"), "var(--ul)"),
      latency: tile("latency", tr("Latency"), "var(--idle)"),
      jitter: tile("jitter", tr("Jitter")),
      loss: tile("loss", tr("Packet loss")),
      bloat: tile("bloat", tr("Under load")),
      call: tile("call", tr("Call quality")),
      rpm: tile("rpm", tr("Responsiveness")),
      one: tile("one", tr("One stream"), "var(--dl)"),
    };
    this.banner = h("div", { class: "banner", hidden: true });
    this.options = this.renderOptions();

    this.throughput = new ThroughputChart();
    this.latency = new LatencyChart();
    this.packets = new PacketGrid();
    this.packetStats = h("dl", { class: "stats-list" });
    this.streams = new StreamsChart();
    this.throughputNote = h("p", { class: "chart-note", hidden: true });
    this.readiness = h("ul", { class: "readiness" });
    this.details = h("div", { class: "details" });
    this.actions = h("div", { class: "actions" });

    root.append(
      this.banner,
      h(
        "section",
        { class: "hero" },
        h("div", { class: "hero-gauge" }, this.gauge.el),
        h(
          "div",
          { class: "hero-side" },
          h("div", { class: "hero-head" }, this.status),
          h("fieldset", { class: "hero-set" }, h("legend", {}, tr("Phases")), this.rail),
          h("fieldset", { class: "hero-set" }, h("legend", {}, tr("Results")), h("div", { class: "tiles" }, ...Object.values(this.tiles).map((t) => t.el))),
          this.options,
        ),
      ),
      this.link.el,
      h(
        "div",
        { class: "grid" },
        card(tr("Throughput"), tr("Aggregate rate across parallel streams, and one stream's (dashed), sampled every 100 ms. The stable figure excludes TCP ramp-up."), h("div", {}, this.throughput.el, this.throughputNote), "span-2"),
        card(tr("Latency"), tr("Round-trip time idle (HTTP) and under load (WebSocket probes during each transfer). Growth under load is bufferbloat."), this.latency.el),
        card(tr("Packet loss"), tr("Numbered UDP probes over an unreliable WebRTC data channel, echoed by the server. Each square is one packet."), h("div", { class: "packet-body" }, this.packets.el, this.packetStats)),
        card(tr("Parallel streams"), tr("How evenly concurrent flows shared the path."), this.streams.el),
        card(tr("Readiness"), tr("What this connection comfortably supports."), this.readiness),
        card(tr("All measurements"), tr("Every figure from this run. Export as JSON or share a link."), h("div", {}, this.details, this.actions), "span-2"),
      ),
    );

    this.off = this.app.onServer(() => {
      this.describeEndpoints();
      this.noteServer();
      for (const refresh of this.refreshOptions) refresh();
    });
    this.describeEndpoints();
    this.noteServer();
    this.renderResult(null);
    if (params.rid) void this.load(params.rid);
  }

  /** Another page is shown: a test running stops, as Stop does, and the results stay. */
  hide(): void {
    this.away = true;
    if (this.run) {
      this.left = true;
      this.run.abort();
    }
    this.app.awake.hold("test", false);
  }

  show(): void {
    this.away = false;
    for (const refresh of this.refreshOptions) refresh(); // Keep screen on is shared
  }

  unmount(): void {
    this.run?.abort();
    this.app.awake.hold("test", false);
    this.off?.();
  }

  // ---- Options -------------------------------------------------------------------

  private renderOptions(): HTMLElement {
    const s = this.app.settings;
    // `shown` is the value a choice stands at, where a setting left unset follows the server.
    const seg = <K extends keyof Settings>(key: K, label: string, values: [Settings[K], string][], hint: string, shown = () => s[key]) => {
      const group = h("div", { class: "seg", role: "radiogroup", "aria-label": label });
      const mark = () => values.forEach(([v], i) => group.children[i]?.setAttribute("aria-checked", String(shown() === v)));
      for (const [v, text] of values) {
        const b = h("button", { type: "button", role: "radio" }, text);
        b.addEventListener("click", () => {
          s[key] = v;
          this.app.saveSettings();
          mark();
        });
        group.append(b);
      }
      mark();
      this.refreshOptions.push(mark);
      return h("div", { class: "opt" }, h("span", { class: "opt-label", title: hint }, label), group);
    };
    return h(
      "details",
      { class: "options" },
      h("summary", {}, tr("Test options")),
      h(
        "div",
        { class: "opt-grid" },
        seg("streams", tr("Parallel streams"), [[1, "1"], [2, "2"], [4, "4"], [6, "6"], [8, "8"]], tr("Concurrent transfers. Browsers allow six HTTP/1.1 connections per server; HTTP/2 multiplexes on one.")),
        seg("seconds", tr("Duration"), [5, 10, 15, 20, 30].map((n) => [n, tr("{0}s", n)]), tr("Length of each of the download and upload phases. A longer one shows a speed boost that ends after several seconds.")),
        this.httpOption(seg("http", "HTTP", [["auto", tr("Auto")], ["http1", "HTTP/1.1"], ["http3", "HTTP/3"]], tr("The HTTP version of the test, through the server's name that serves only it. Auto: as the browser and the server agree, often HTTP/2, where every stream shares one connection. HTTP/1.1 gives each stream a connection of its own; HTTP/3 runs over UDP."), () => this.app.http)),
        seg("packets", tr("UDP probes"), [[0, tr("Skip")], [200, "200"], [500, "500"], [1000, "1000"]], tr("Packets sent in the loss test.")),
        seg("intervalMs", tr("Probe spacing"), [5, 10, 20].map((n) => [n, tr("{0} ms", n)]), tr("Time between UDP probes.")),
        seg("oneStream", tr("One stream"), [[true, tr("Download")], [false, tr("Skip")]], tr("After the download, one stream for the same time: what a single file copy gets. Skipped when the test uses one stream. Until you choose, as the server says."), () => this.oneStream()),
        this.awakeOption(),
      ),
    );
  }

  /** The HTTP choice offers only the versions the server has a name for, in the family the
   * test goes over, and none of it without any. */
  private httpOption(row: HTMLElement): HTMLElement {
    const offer = () => {
      const versions = this.app.httpVersions();
      const buttons = row.querySelectorAll<HTMLElement>("[role=radio]");
      row.hidden = !versions.length;
      buttons[1]!.hidden = !versions.includes("http1");
      buttons[2]!.hidden = !versions.includes("http3");
    };
    offer();
    this.refreshOptions.push(offer);
    row.addEventListener("click", () => this.describeEndpoints()); // after the choice is saved
    return row;
  }

  /** The screen is kept on while a test runs: one setting with Monitor's and Diag's. */
  private awakeOption(): HTMLElement | null {
    const sw = awakeSwitch(this.app);
    if (sw) this.refreshOptions.push(sw.mark);
    return sw?.el ?? null;
  }

  /** Whether a test downloads over one stream too: the visitor's choice, or the server's. */
  private oneStream(): boolean {
    return this.app.settings.oneStream ?? this.app.info?.defaults.one_stream ?? true;
  }

  /**
   * A server whose traffic limit is reached says so before a test is tried, and one that
   * asks for the access code, as this server's IPv4-only name may, says that.
   */
  private noteServer(): void {
    if (this.run || this.showingSaved) return;
    const { info, ep } = this.app;
    const traffic = info?.traffic;
    if (traffic?.open === false) this.refused(traffic.message, traffic.url);
    else if (!info && ep.needsCode) this.askingCode();
    else if (this.noted) {
      clear(this.status);
      this.noted = false;
    }
  }

  /** The server asks for the access code: a button to enter it, where it can be. */
  private askingCode(ep = this.app.ep): void {
    const { app } = this;
    clear(this.status);
    this.status.append(app.needsCodeText(ep));
    if (app.takesCode) {
      const enter = h("button", { class: "btn small", type: "button" }, tr("Enter access code"));
      enter.addEventListener("click", () => void app.enterCode(ep));
      this.status.append(" ", enter);
    }
    this.noted = true;
  }

  /** The site's message for a reached traffic limit, and its link to continue elsewhere. */
  private refused(message: string | null, url: string | null): void {
    clear(this.status);
    this.status.append(refusalText(message ?? REFUSED));
    if (url) this.status.append(" ", h("a", { href: url }, tr("Click here to continue.")));
    this.noted = true;
  }

  private describeEndpoints(): void {
    const { info, whoami } = this.app;
    // A saved result's own two ends; otherwise the server the next test goes to, which
    // may not be the last test's after a switch in the picker.
    const saved = this.showingSaved ? this.result : null;
    const client = saved?.client;
    // The address gets a line of its own, so a full IPv6 address fits.
    const line = (el: HTMLElement, text: string) => {
      setText(el, text);
      el.title = text;
    };
    setText(this.link.client.title, tr("You"));
    line(this.link.client.detail, client?.ip ?? whoami?.ip ?? "—");
    // The next test's HTTP version, where it's held to one, until a result says which it got.
    const http = this.app.http;
    const protocol = client?.protocol ?? (http !== "auto" ? HTTP_NAME[http] : whoami?.http_version);
    line(this.link.client.sub, [client?.family ?? whoami?.family, httpWord(protocol)].filter(Boolean).join(" · "));
    const server = saved?.server ?? info?.server;
    const version = saved?.server.version ?? info?.version;
    setText(this.link.server.title, server?.name ?? tr("Server"));
    line(this.link.server.detail, server?.location || (info || saved ? "" : this.app.ep.needsCode ? tr("restricted") : tr("unreachable")));
    line(this.link.server.sub, version ? `v${version}` : "");
  }

  // ---- Running -------------------------------------------------------------------

  private async toggle(): Promise<void> {
    if (this.run) {
      this.run.abort();
      return;
    }
    // Pressed again before the test began: one test, not two at once.
    if (this.starting) return;
    this.starting = true;
    try {
      await this.start();
    } finally {
      this.starting = false;
    }
  }

  private async start(): Promise<void> {
    const app = this.app;
    if (!app.info) await app.refreshFamily();
    if (!app.info) {
      if (app.ep.needsCode) this.askingCode();
      else setText(this.status, tr("That server isn't answering. Check the address or pick another server."));
      return;
    }
    // Its traffic limit may have been reached since the page loaded.
    const traffic = (await app.ep.info().catch(() => null))?.traffic;
    if (traffic?.open === false) {
      this.refused(traffic.message, traffic.url);
      return;
    }
    if (this.away) return; // another page was chosen meanwhile
    // Held to an HTTP version: the server's name for it, how it sees this browser there,
    // and for HTTP/3, the browser moved onto it before the clock starts.
    let ep = app.ep;
    let whoami = app.whoami;
    const http = app.http;
    const named = app.httpEndpoint();
    if (named && http !== "auto") {
      whoami = await named.whoami().catch(() => null);
      if (!whoami) {
        if (named.needsCode) this.askingCode(named);
        else setText(this.status, tr("The server's {0} name isn't answering. Choose Auto under Test options to test over its main name.", HTTP_NAME[http]));
        return;
      }
      if (http === "http3") {
        setText(this.status, tr("Reaching the server over HTTP/3…"));
        if (!(await reachHttp3(named))) {
          setText(this.status, tr("This browser stays on TCP to the server's HTTP/3 name: UDP may be blocked on the way, or this browser doesn't use HTTP/3. Choose Auto or HTTP/1.1 under Test options to test anyway."));
          return;
        }
      }
      if (this.away) return;
      ep = named;
    }
    this.noted = false;
    this.left = false;
    // Leave a saved-result URL without re-routing (that would build this page anew).
    app.setAddress("/");
    this.banner.hidden = true;
    this.result = null;
    this.shareToken = "";
    this.showingSaved = false;
    this.describeEndpoints();
    this.renderResult(null);
    const { streams, seconds, packets, intervalMs } = app.settings;
    const oneStream = this.oneStream();
    this.packets.reset(packets);
    this.gauge.setPackets(0, 0);
    this.options.removeAttribute("open");

    const events: RunEvents = {
      phase: (p) => this.onPhase(p),
      latency: (kind, rtt) => {
        this.latency.add(kind, rtt);
        if (kind === "idle") {
          const f = ms(rtt);
          this.gauge.readoutText(tr("Latency"), f.value, f.unit);
          this.link.pulse();
        }
      },
      pingSent: (seq, total) => this.gauge.setPings(seq + 1, total),
      throughput: (dir, live) => {
        this.gauge.set(live.mbps, dir === "one" ? "download" : dir);
        this.link.setRate(live.mbps);
        this.link.setLabel(`${dir === "upload" ? "↑" : "↓"} ${text(rate(live.mbps))}`);
        put(this.tiles[dir], rate(live.mbps), tr("{0}s of {1}s", fixed(live.elapsed, 1), seconds));
        this.throughput.set(dir, { timeline: live.timeline, binMs: 100, warmupS: 0, durationS: seconds, stable: null });
      },
      packetSent: (seq) => {
        this.packets.sent(seq);
        this.link.packetOut();
        this.gauge.readoutText(tr("Packets"), String(seq + 1), tr("of {0}", packets));
        this.gauge.setPackets(seq + 1, packets);
      },
      packetEcho: (seq, rtt) => {
        this.packets.echo(seq, rtt);
        this.link.packetBack();
      },
      partial: (r) => this.renderResult(r, true),
    };

    const run = new TestRun(ep, app.info, whoami, { streams, seconds, packets, intervalMs, oneStream, ...(ep !== app.ep && http !== "auto" ? { http } : {}) }, events);
    this.run = run;
    this.starting = false; // from here, a press stops it
    app.awake.hold("test");
    this.gauge.setRunning(true);
    this.gauge.button.setAttribute("aria-label", tr("Stop test"));
    let result: TestResult | null = null;
    try {
      result = await run.run();
    } catch (err) {
      if (err instanceof Refused) {
        this.refused(err.message, err.url);
      } else if (err instanceof NeedsCode) {
        // The pass stopped working: on this site's own server the page goes back to the
        // code screen; another server has the code asked for over the page.
        void ep.refused();
        this.askingCode(ep);
      } else if (!run.aborted) {
        console.error(err);
        setText(this.status, tr("The test stopped unexpectedly: {0}", errorText(err)));
      }
    }
    const aborted = run.aborted;
    this.run = null;
    app.awake.hold("test", false);
    this.gauge.setRunning(false, true);
    this.gauge.drainPings(); // stopped while pinging
    this.gauge.button.removeAttribute("aria-label");
    this.link.setMode("idle");
    if (aborted) setText(this.status, this.left ? tr("Stopped when you went to another page. Partial results are shown below.") : tr("Stopped. Partial results are shown below."));
    if (aborted || !result) {
      for (const li of this.rail.querySelectorAll<HTMLElement>("[data-state=active]")) li.dataset.state = "pending";
      return;
    }
    this.result = result;
    this.describeEndpoints();
    this.renderResult(result);
    setText(this.status, tr("Done in {0}s.{1}", result.duration_s === undefined ? "—" : fixed(result.duration_s, 0), this.httpNote(result)));
    await this.save(result);
  }

  /** A test held to an HTTP version says which it went over, and why, if another. */
  private httpNote(r: TestResult): string {
    const asked = r.config.http;
    if (!asked) return "";
    const got = httpWord(r.client.protocol);
    if (!got || got === HTTP_NAME[asked]) return tr(" Over {0}.", HTTP_NAME[asked]);
    const why = asked === "http1" ? tr("the server's HTTP/1.1 name offers {0} too", got) : tr("the browser moved back to TCP");
    return tr(" Over {0}, not {1}: {2}.", got, HTTP_NAME[asked], why);
  }

  private onPhase(p: Phase): void {
    const order = PHASES.indexOf(p);
    for (const li of this.rail.querySelectorAll<HTMLElement>(".rail-step")) {
      const i = PHASES.indexOf(li.dataset.phase as Phase);
      li.dataset.state = i < order ? "done" : i === order ? "active" : li.dataset.state === "skipped" ? "skipped" : "pending";
    }
    const say: Record<Phase, string> = {
      latency: tr("Measuring idle round-trip time…"),
      download: tr("Downloading in parallel streams; probing latency under load…"),
      one: tr("Downloading over one stream, as a single file copy does…"),
      upload: tr("Uploading; probing latency under load…"),
      loss: tr("Sending numbered UDP probes…"),
    };
    setText(this.status, say[p]);
    this.gauge.setCaption(PHASE_LABEL[p]);
    if (p !== "latency") this.gauge.drainPings(); // their ring empties for the packet-loss test
    if (p === "download" || p === "upload" || p === "one") this.gauge.set(0, p === "one" ? "download" : p);
    else this.gauge.set(0, p === "latency" ? "latency" : "loss");
    this.link.setMode(p === "one" ? "download" : p, p === "latency" ? tr("round trips") : p === "loss" ? tr("UDP probes") : p === "one" ? tr("one stream") : "");
  }

  private async save(result: TestResult): Promise<void> {
    if (!this.app.info?.capabilities.results) return this.renderActions();
    try {
      const saved = await this.app.origin.post<{ id: string; share_token?: string }>("/results", result);
      result.id = saved.id;
      // Another test began while it was saved: the status line and the address are its.
      if (this.result !== result) return;
      this.shareToken = saved.share_token ?? "";
      if (this.app.results) {
        const route = resultRoute(saved.id, this.shareToken);
        const url = `${window.location.origin}${appPath(route)}`;
        this.status.append(
          tr(" Your result is saved. "),
          h("a", { href: appPath(route) }, tr("Open result")),
          " ",
          copyShareLinkButton(url, "btn small"),
        );
        this.app.setAddress(route);
      } else {
        this.status.append(tr(" Saved as Result ID "), resultId(saved.id));
      }
    } catch (err) {
      console.warn("could not save result", err);
    }
    this.renderActions();
  }

  private async load(id: string): Promise<void> {
    try {
      this.shareToken = new URLSearchParams(window.location.hash.slice(1)).get("share") ?? "";
      const headers = this.shareToken ? { "X-Texas2Step-Result-Link": this.shareToken } : undefined;
      const result = await this.app.origin.json<TestResult>(`/results/${encodeURIComponent(id)}`, { headers });
      if (!this.shareToken && this.app.publicResultLinks && (this.app.desk || this.app.support)) {
        try {
          this.shareToken = (await this.app.origin.json<{ token: string }>(`/results/${encodeURIComponent(id)}/share`)).token;
        } catch (err) {
          console.warn("could not create public result link", err);
        }
      }
      this.result = result;
      this.showingSaved = true;
      this.packets.reset(result.loss?.packets.length ?? 0);
      this.renderResult(result);
      this.describeEndpoints();
      clear(this.banner);
      this.banner.append(
        h("span", {}, tr("Saved result · {0} · {1}{2}", when(result.saved_at ?? result.started_at), result.server.name ?? result.server.url, result.client.ip ? tr(" · from {0}", result.client.ip) : "")),
        h("a", { href: "/", "data-link": true, class: "btn small" }, tr("Run your own test")),
      );
      this.banner.hidden = false;
      this.gauge.setRunning(false, true);
      setText(
        this.status,
        this.app.publicResultLinks && !this.shareToken
          ? tr("Showing a saved result, but a share link isn't available.")
          : tr("Showing a saved result."),
      );
    } catch {
      setText(this.status, tr("That saved result could not be found."));
    }
  }

  // ---- Rendering -----------------------------------------------------------------

  private renderResult(r: TestResult | null, partial = false): void {
    if (!r) {
      for (const t of Object.values(this.tiles)) put(t, { value: "—", unit: "" });
      for (const li of this.rail.querySelectorAll<HTMLElement>(".rail-step")) {
        li.dataset.state = "pending";
        setText(li.querySelector(".rail-value"), "");
      }
      this.throughput.reset();
      this.throughputNote.hidden = true;
      this.latency.reset();
      this.streams.reset();
      this.packets.reset(this.app.settings.packets);
      clear(this.packetStats);
      clear(this.readiness);
      this.readiness.append(h("li", { class: "empty-note" }, tr("Grades appear when the test completes.")));
      clear(this.details);
      clear(this.actions);
      return;
    }
    // A phase shows its figure while the test runs; once it's done, the results carry it.
    const railValue = (p: Phase, v: string) => {
      const li = this.rail.querySelector<HTMLElement>(`[data-phase=${p}]`)!;
      setText(li.querySelector(".rail-value"), partial ? v : v ? tr("done") : tr("skipped"));
      if (!partial) li.dataset.state = v ? "done" : "skipped";
    };

    if (r.latency) {
      const l = r.latency;
      put(this.tiles.latency, ms(l.median), tr("min {0} · p90 {1}", text(ms(l.min)), text(ms(l.p90))));
      put(this.tiles.jitter, ms(l.jitter), tr("σ {0} over {1} probes", text(ms(l.stdev)), l.count));
      this.latency.setStats("idle", l);
      railValue("latency", text(ms(l.median)));
    }
    for (const dir of ["download", "upload"] as const) {
      const t = r[dir];
      if (!t) continue;
      const sub = tr("peak {0} · {1}", text(rate(t.peak_mbps)), quantity("streams", t.streams));
      put(this.tiles[dir], rate(t.mbps), sub);
      if (t.rate_limit) putLimit(this.tiles[dir], t.rate_limit);
      else if (bound(t)) putBound(this.tiles[dir], t.server_cpu!, sub);
      else if (t.device_bound) putDevice(this.tiles[dir], t, sub);
      this.tiles[dir].el.title = tileNote(t);
      this.throughput.set(dir, { timeline: t.timeline, binMs: t.bin_ms, warmupS: t.warmup_s, durationS: t.duration_s, stable: t.mbps, limit: t.rate_limit ?? null });
      this.latency.setStats(dir, t.loaded_latency);
      this.streams.set(dir, t.per_stream_mbps);
      railValue(dir, text(rate(t.mbps)));
    }
    const one = r.one_stream;
    if (one) {
      const multi = r.download?.mbps;
      const share = multi ? tr("{0} % of {1} streams · ", Math.round((one.mbps / multi) * 100), r.download!.streams) : "";
      const sub = tr("{0}peak {1}", share, text(rate(one.peak_mbps)));
      put(this.tiles.one, rate(one.mbps), sub);
      if (one.rate_limit) putLimit(this.tiles.one, one.rate_limit);
      else if (bound(one)) putBound(this.tiles.one, one.server_cpu!, sub);
      else if (one.device_bound) putDevice(this.tiles.one, one, sub);
      this.tiles.one.el.title = tileNote(one, tr("One stream's download, after the download over several: what a single file copy, backup or remote-desktop session gets.{0}", shared(r) ? tr(" Over HTTP/2 or 3 the several streams shared one connection too.") : ""));
      this.throughput.set("one", { timeline: one.timeline, binMs: one.bin_ms, warmupS: one.warmup_s, durationS: one.duration_s, stable: one.mbps, limit: one.rate_limit ?? null });
      railValue("one", text(rate(one.mbps)));
    } else if (!partial) {
      railValue("one", "");
      const why = r.config.streams === 1 ? tr("the test used one stream") : r.config.one_stream === false ? tr("skipped") : tr("not measured");
      put(this.tiles.one, { value: "—", unit: "" }, why);
    }
    // Over HTTP/2 or 3 a browser's streams share one TCP connection: say so, as it changes
    // what "parallel streams", and one stream beside them, mean.
    const n = r.download?.streams ?? r.upload?.streams ?? 0;
    this.throughputNote.hidden = !(shared(r) && n > 1);
    setText(
      this.throughputNote,
      [
        tr("Over {0}, the {1} streams shared one connection, as a browser's requests to one server do.", r.client.protocol === "h3" ? "HTTP/3" : "HTTP/2", n),
        r.one_stream ? tr("One stream then compares one connection with one connection: it shows the protocol's flow control and the server's work, not the network's limits on a single connection.") : "",
        tr("A server published over HTTP/1.1 gives each stream a connection of its own."),
      ]
        .filter(Boolean)
        .join(" "),
    );
    const bloat = r.bufferbloat;
    if (bloat?.grade || bloat?.withheld) {
      const worst = Math.max(bloat.added_download_ms ?? -Infinity, bloat.added_upload_ms ?? -Infinity);
      const f = ms(Math.abs(worst));
      put(this.tiles.bloat, { value: `${worst >= 0 ? "+" : "−"}${f.value}`, unit: f.unit }, "");
      if (bloat.grade) {
        const chip = h("span", { class: "grade", "data-grade": bloat.grade[0]! }, tr("Grade {0}", bloat.grade));
        this.tiles.bloat.sub.replaceChildren(chip, tr(" bufferbloat"));
        this.tiles.bloat.el.title = "";
      } else {
        setText(this.tiles.bloat.sub, tr("No grade: device busy"));
        this.tiles.bloat.el.title = tr("No bufferbloat grade: the page itself ran late under load by about as much as latency rose, so the rise measured this device's work more than the network's queue. All measurements has the figures, with the server's own round-trip time.");
      }
    }
    // Results saved before call quality and responsiveness get them from their own figures.
    const call = r.call ?? callQuality(r.loss);
    const rpm = r.responsiveness ?? responsiveness(r);
    if (call) this.renderCall(call, r.loss);
    if (rpm) this.renderRpm(rpm);
    if (r.loss) this.renderLoss(r.loss, railValue, call);
    else if (!partial && r.config.packets === 0) {
      railValue("loss", "");
      put(this.tiles.loss, { value: "—", unit: "" }, "skipped");
      put(this.tiles.call, { value: "—", unit: "" }, tr("needs the UDP test"));
      this.packetStats.replaceChildren(h("p", { class: "note" }, tr("The UDP test was skipped. Enable it under Test options → UDP probes.")));
    }

    if (!partial) {
      this.renderReadiness(r.readiness ?? []);
      this.renderDetails(r);
      this.renderActions();
    }
  }

  private renderCall(call: CallQuality, loss?: TestResult["loss"]): void {
    put(this.tiles.call, { value: fixed(call.mos, 1), unit: "MOS" });
    const chip = h("span", { class: "grade", "data-rating": call.rating }, RATING[call.rating]);
    const seconds = (call.packets * call.interval_ms) / 1000;
    const each = call.basis === "each way" && call.up && call.down;
    const where = each ? (call.worse === "up" ? " ↑" : " ↓") : "";
    // A gap a caller would hear lowers the rating below the score's own; say which gap.
    let sub = tr(" {0}s snapshot", seconds.toLocaleString(formatLocale));
    if (gapped(call)) sub = tr(" {0} ms gap{1}", call.longest_gap_ms.toLocaleString(formatLocale), where);
    else if (each) sub = ` ${ways(call, (c) => fixed(c.mos, 1))}`;
    this.tiles.call.sub.replaceChildren(chip, sub);
    const about = each ? tr("You hear {0} ({1}); the other end hears {2} ({3}).", fixed(call.down!.mos, 1), rated(call.down!), fixed(call.up!.mos, 1), rated(call.up!)) : gapped(call) ? tr("The E-model scores this {0}, but its longest gap, {1} ms, is long enough for a caller to hear, so it is rated {2}.", RATING[call.mos_rating].toLowerCase(), call.longest_gap_ms, RATING[call.rating].toLowerCase()) : "";
    const busy = loss?.device_busy;
    const lateNote = busy !== undefined && busy >= CALL_BUSY ? tr(" The page ran late {0} of the call test: this device was busy, which can make the call read worse than the path is.", share(busy)) : "";
    this.tiles.call.el.title = tr("A G.711 voice call scored with the ITU-T E-model, over the packet-loss test's {0} seconds. {1}{2}", seconds.toLocaleString(formatLocale), about, lateNote).trim();
  }

  private renderRpm(rpm: Responsiveness): void {
    const n = (v: number | null) => (v === null ? "—" : v.toLocaleString(formatLocale));
    put(this.tiles.rpm, { value: n(rpm.rpm), unit: "RPM" }, `↓ ${n(rpm.download_rpm)} · ↑ ${n(rpm.upload_rpm)}`);
    const setups = [rpm.download, rpm.upload].filter((s): s is ResponsivenessSide => !!s).map((s) => s.setup_ms);
    const opening = setups.length ? tr(" A new connection took {0}{1} under load.", rpm.idle_setup_ms !== undefined ? tr("{0} idle and ", text(ms(rpm.idle_setup_ms))) : "", text(ms(Math.max(...setups)))) : "";
    this.tiles.rpm.el.title = tr("Round trips per minute under load, as the IETF's responsiveness measure counts them: higher is better. The slower direction's.{0}", opening);
  }

  private renderLoss(loss: NonNullable<TestResult["loss"]>, railValue: (p: Phase, v: string) => void, call: CallQuality | null): void {
    const lossPct = pct(loss.loss_pct);
    put(this.tiles.loss, lossPct, tr("{0} of {1} lost · {2}", loss.lost, loss.sent, loss.transport === "webrtc" ? "UDP" : tr("TCP fallback")));
    railValue("loss", text(lossPct));
    const w = lostWays(loss);
    this.packets.finalize(loss.packets, w.upSeqs && w.downSeqs ? { up: new Set(w.upSeqs), down: new Set(w.downSeqs) } : null);
    this.gauge.setPacketResult(loss.packets, Math.max(loss.packets.length, this.result?.config.packets ?? 0));
    clear(this.packetStats);
    const row = (k: string, v: string, title = "") => this.packetStats.append(h("dt", {}, k), h("dd", title ? { title } : {}, v));
    row(tr("Transport"), loss.transport === "webrtc" ? tr("UDP (WebRTC, no retransmit)") : tr("TCP (WebSocket fallback)"));
    row(tr("Sent / received"), `${loss.sent} / ${loss.received}`);
    row(tr("Loss"), counted(loss.loss_pct, loss.lost));
    // Which ones, by number, on hover: placed exactly from the server's record, or by its counts.
    const which = (seqs: number[] | null, way: string) =>
      !seqs ? "" : seqs.length ? tr("Lost {0}: {1}, of #0–#{2}.{3}", way, seqRuns(seqs, 40), loss.sent - 1, w.counted ? tr(" Placed by the server's counts: which of a run of lost probes went which way is a guess.") : "") : tr("None lost {0}.", way);
    if (loss.up_loss_pct !== null) row(tr("Upstream loss (to server)"), counted(loss.up_loss_pct, w.up), which(w.upSeqs, tr("on the way to the server")));
    if (loss.down_loss_pct !== null) row(tr("Downstream loss (from server)"), counted(loss.down_loss_pct, w.down), which(w.downSeqs, tr("on the way back from the server")));
    row(tr("Out of order"), String(loss.out_of_order));
    row(tr("Round trip"), tr("{0} median", text(ms(loss.rtt.median))));
    row(tr("Jitter"), text(ms(loss.rtt.jitter)));
    if (call?.basis === "each way" && call.up && call.down) {
      row(tr("Late for a call"), ways(call, (c) => String(c.late)));
      row(tr("Longest gap"), ways(call, (c) => tr("{0} ms", c.longest_gap_ms.toLocaleString(formatLocale))));
      row(tr("Burst ratio"), ways(call, (c) => c.burst_ratio == null ? "—" : fixed(c.burst_ratio, 2)));
      row(tr("You hear"), `${fixed(call.down.mos, 1)} MOS · ${rated(call.down)}`);
      row(tr("They hear"), `${fixed(call.up.mos, 1)} MOS · ${rated(call.up)}`);
    } else if (call) {
      row(tr("Late for a call"), counted(call.late_pct, call.late));
      row(tr("Longest gap"), tr("{0} ms", call.longest_gap_ms.toLocaleString(formatLocale)));
      row(tr("Burst ratio"), call.burst_ratio === null ? tr("no loss") : fixed(call.burst_ratio, 2));
      row(tr("Call quality"), `${fixed(call.mos, 1)} MOS · ${rated(call)}`);
    }
    if (loss.note) this.packetStats.append(h("p", { class: "note" }, lossNote(loss.note)));
  }

  private renderReadiness(items: Readiness[]): void {
    clear(this.readiness);
    for (const item of items) {
      const level = LEVEL[item.level];
      this.readiness.append(
        h(
          "li",
          { class: "ready-row" },
          // Results saved before 0.1.0 used "gaming" for the interactive case.
          glyph(USE_ICON[item.id] ?? USE_ICON.interactive, "glyph use"),
          h("div", { class: "ready-text" }, h("strong", {}, knownText(item.label)), h("span", {}, readinessDetail(item.detail))),
          h("span", { class: "level", "data-level": item.level }, glyph(level.icon, "glyph lvl"), level.label),
        ),
      );
    }
  }

  private renderDetails(r: TestResult): void {
    const rows: [string, string][] = [];
    const add = (k: string, v: string | undefined | null) => v && rows.push([k, v]);
    add(tr("Server"), [r.server.name, r.server.location, r.server.url].filter(Boolean).join(" · "));
    add(tr("Client"), [r.client.ip, r.client.family, httpWord(r.client.protocol)].filter(Boolean).join(" · "));
    // The client that ran the test, as it was saved: not the one viewing a saved result.
    add(tr("Client local address"), r.client.local_ip);
    add(tr("Client device"), [r.client.cores ? tr("{0} logical cores", r.client.cores) : "", r.client.pressure ? tr("CPU pressure {0} at most", knownText(r.client.pressure)) : ""].filter(Boolean).join(" · "));
    // Browser results from before mac_source read theirs from EUI-64 too.
    add("MAC", r.client.mac && `${r.client.mac}, ${r.client.mac_source === "nic" ? tr("of the NIC the connection left by") : tr("read from the IPv6 address (EUI-64)")}`);
    add(tr("Started"), when(r.started_at));
    add(tr("Configuration"), tr("{0} streams · {1}s per direction{2}{3} · {4} UDP probes every {5} ms", r.config.streams, r.config.seconds, r.config.http ? tr(" · {0} chosen", HTTP_NAME[r.config.http]) : "", r.config.one_stream ? tr(" · one stream's download") : "", r.config.packets, r.config.interval_ms));
    const lat = r.latency;
    if (lat) add(tr("Idle latency"), tr("median {0} · min {1} · p90 {2} · max {3} · jitter {4} · {5} samples{6}", text(ms(lat.median)), text(ms(lat.min)), text(ms(lat.p90)), text(ms(lat.max)), text(ms(lat.jitter)), lat.count, lat.lost ? tr(", {0} lost", lat.lost) : ""));
    const tp = (t: ThroughputResult | undefined, d: Direction) => {
      if (!t) return;
      const loaded = t.loaded_latency;
      const label = d === "download" ? tr("Download") : tr("Upload");
      add(label, tr("{0} stable · peak {1} · {2} in {3}s · {4} streams", text(rate(t.mbps)), text(rate(t.peak_mbps)), bytes(t.bytes), t.duration_s, t.streams));
      if (t.rate_limit) add(tr("{0} rate limit", label), limitText(t.rate_limit));
      if (t.server_cpu !== undefined) add(tr("{0} server CPU", label), cpuText(t));
      add(tr("{0} device", label), deviceText(t));
      add(tr("{0} server RTT", label), serverRttText(t));
      if (loaded) add(d === "download" ? tr("Latency during download") : tr("Latency during upload"), tr("median {0} · p90 {1} · jitter {2} · {3} probes", text(ms(loaded.median)), text(ms(loaded.p90)), text(ms(loaded.jitter)), loaded.count));
    };
    tp(r.download, "download");
    const one = r.one_stream;
    if (one) add(tr("One stream"), tr("{0} stable · peak {1} · {2} in {3}s{4}", text(rate(one.mbps)), text(rate(one.peak_mbps)), bytes(one.bytes), one.duration_s, r.download?.mbps ? tr(" · {0} % of the {1}-stream rate", Math.round((one.mbps / r.download.mbps) * 100), r.download.streams) : ""));
    if (one?.rate_limit) add(tr("One stream rate limit"), limitText(one.rate_limit));
    if (one?.server_cpu !== undefined) add(tr("One stream server CPU"), cpuText(one));
    if (one) add(tr("One stream device"), deviceText(one));
    if (one) add(tr("One stream server RTT"), serverRttText(one));
    tp(r.upload, "upload");
    if (r.bufferbloat?.grade) add(tr("Bufferbloat"), tr("grade {0}", r.bufferbloat.grade));
    else if (r.bufferbloat?.withheld) add(tr("Bufferbloat"), tr("no grade: the page's own lateness made most of the rise (device busy)"));
    const l = r.loss;
    const lw = l ? lostWays(l) : null;
    if (l && lw) add(tr("Packet loss"), tr("{0} ({1}/{2}) over {3}{4} · {5} out of order · RTT {6} · jitter {7}", text(pct(l.loss_pct)), l.lost, l.sent, l.transport === "webrtc" ? "UDP" : "TCP", l.up_loss_pct !== null ? tr(" · upstream (to server) {0} · downstream (from server) {1}", counted(l.up_loss_pct, lw.up), counted(l.down_loss_pct, lw.down)) : "", l.out_of_order, text(ms(l.rtt.median)), text(ms(l.rtt.jitter))));
    if (l && lw && l.lost && lostList(lw)) add(tr("Lost probes"), tr("{0}, of #0–#{1}{2}", lostList(lw, 40), l.sent - 1, lw.counted ? tr(" (placed by the server's counts: which of a run went which way is a guess)") : ""));
    if (l?.device_busy !== undefined) add(tr("Packet loss device"), tr("browser busy/late {0} (95th percentile {1})", share(l.device_busy), text(ms(l.device_lag_ms ?? 0))));
    const call = r.call ?? callQuality(l);
    const side = (c: CallSide) => tr("{0} MOS, {1} · R {2} · {3} lost or late ({4} late) · longest gap {5} ms · burst ratio {6}", fixed(c.mos, 2), rated(c), fixed(c.r, 1), text(pct(c.impaired_pct)), c.late, c.longest_gap_ms, c.burst_ratio == null ? "—" : fixed(c.burst_ratio, 2));
    if (call?.basis === "each way" && call.up && call.down) {
      add(tr("Call, you hear"), side(call.down));
      add(tr("Call, they hear"), side(call.up));
      add(tr("Call"), tr("{0} mouth to ear · {1} packets every {2} ms, each direction timed with the server's stamps", text(ms(call.delay_ms)), call.packets, call.interval_ms));
    } else if (call) add(tr("Call quality"), tr("{0} · {1} mouth to ear · {2} packets every {3} ms, from round trips", side(call), text(ms(call.delay_ms)), call.packets, call.interval_ms));
    const rpm = r.responsiveness ?? responsiveness(r);
    const how = (s: ResponsivenessSide | undefined, v: number | null) =>
      s ? tr("{0} (new connections {1}, {2})", s.rpm.toLocaleString(formatLocale), text(ms(s.setup_ms)), s.loaded_ms === null ? tr("no loaded round trips") : tr("round trips {0} {1}", text(ms(s.loaded_ms)), s.loaded_on === "loaded connection" ? tr("on the loaded connection") : tr("beside the load"))) : (v?.toLocaleString(formatLocale) ?? "—");
    if (rpm?.basis === "ippm") add(tr("Responsiveness"), tr("{0} RPM by the IETF draft's method · download {1} · upload {2}{3}", rpm.rpm.toLocaleString(formatLocale), how(rpm.download, rpm.download_rpm), how(rpm.upload, rpm.upload_rpm), rpm.idle_setup_ms !== undefined ? tr(" · a new connection idle: {0}", text(ms(rpm.idle_setup_ms))) : ""));
    else if (rpm) add(tr("Responsiveness"), tr("{0} RPM · download {1} · upload {2} · from the latency-under-load probes", rpm.rpm.toLocaleString(formatLocale), rpm.download_rpm?.toLocaleString(formatLocale) ?? "—", rpm.upload_rpm?.toLocaleString(formatLocale) ?? "—"));
    clear(this.details);
    const table = h("table", { class: "table" }, h("tbody", {}, ...rows.map(([k, v]) => h("tr", {}, h("th", { scope: "row" }, k), h("td", {}, v)))));
    this.details.append(table);
  }

  private renderActions(): void {
    clear(this.actions);
    const r = this.result;
    if (!r) return;
    const json = () => JSON.stringify(r, null, 2);
    const download = h("button", { class: "btn", type: "button" }, tr("Download JSON"));
    download.addEventListener("click", () => {
      const a = h("a", { href: URL.createObjectURL(new Blob([json()], { type: "application/json" })), download: `results-${r.started_at.replace(/[:.]/g, "-")}.json` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
    const copy = h("button", { class: "btn", type: "button" }, tr("Copy JSON"));
    copy.addEventListener("click", () => void navigator.clipboard.writeText(json()).then(() => flashText(copy, tr("Copied"))));
    this.actions.append(download, copy);
    if (r.id && this.app.results && (!this.app.publicResultLinks || this.shareToken)) {
      const url = `${window.location.origin}${appPath(resultRoute(r.id, this.shareToken))}`;
      this.actions.append(copyShareLinkButton(url));
    } else if (r.id) {
      // Read out over the phone: the desk opens it from History.
      this.actions.append(h("p", { class: "result-id" }, tr("Result ID "), resultId(r.id), tr(" · read it to the service desk")));
    }
  }
}

function copyShareLinkButton(url: string, className = "btn primary"): HTMLButtonElement {
  const text = tr("Copy link");
  const label = h("span", {}, text);
  const button = h(
    "button",
    { class: className, type: "button", title: text, "aria-label": text },
    copyIcon(),
    label,
  );
  button.addEventListener("click", () =>
    void navigator.clipboard
      .writeText(url)
      .then(() => flashText(label, tr("Link copied")))
      .catch((err) => {
        console.warn("could not copy result link", err);
        flashText(label, tr("Copy failed"));
      }),
  );
  return button;
}

function flashText(el: HTMLElement, msg: string): void {
  const old = el.textContent ?? "";
  el.textContent = msg;
  setTimeout(() => (el.textContent = old), 1400);
}

function copyIcon(): SVGSVGElement {
  return s(
    "svg",
    {
      class: "glyph",
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 2,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    },
    s("rect", { x: 8, y: 8, width: 13, height: 13, rx: 2 }),
    s("path", { d: "M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3" }),
  );
}

function resultRoute(id: string, token: string): string {
  return `/r/${encodeURIComponent(id)}${token ? `#share=${encodeURIComponent(token)}` : ""}`;
}

/** A saved result's ID, as the service desk asks for it: set apart, and copied with a click. */
function resultId(id: string): HTMLElement {
  return codeChip(id, tr("The service desk opens this result by its Result ID."));
}

function readinessDetail(detail: string): string {
  const prefix = "Limited by ";
  return detail.startsWith(prefix)
    ? tr("Limited by {0}", detail.slice(prefix.length).split(", ").map(knownText).join(", "))
    : knownText(detail);
}
