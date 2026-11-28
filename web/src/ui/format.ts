// Number formatting: values and units are returned separately so the UI can style them.
import { formatLocale, t } from "./i18n";

export interface Formatted {
  value: string;
  unit: string;
}

const nf = (digits: number) =>
  new Intl.NumberFormat(formatLocale, { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** A fixed-precision readout, keeping the English version's ungrouped digits. */
export const fixed = (value: number, digits: number) =>
  formatLocale ? value.toLocaleString(formatLocale, { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false }) : value.toFixed(digits);

export function rate(mbps: number | null | undefined): Formatted {
  const unit = t("Mbps");
  if (mbps === null || mbps === undefined || !Number.isFinite(mbps)) return { value: "—", unit };
  if (mbps >= 1000) return { value: nf(mbps >= 10000 ? 1 : 2).format(mbps / 1000), unit: t("Gbps") };
  if (mbps >= 100) return { value: nf(0).format(mbps), unit };
  if (mbps >= 10) return { value: nf(1).format(mbps), unit };
  return { value: nf(2).format(mbps), unit };
}

export function ms(value: number | null | undefined): Formatted {
  const unit = t("ms");
  if (value === null || value === undefined || !Number.isFinite(value)) return { value: "—", unit };
  if (value >= 100) return { value: nf(0).format(value), unit };
  if (value >= 10) return { value: nf(1).format(value), unit };
  return { value: nf(2).format(value), unit };
}

export function pct(value: number | null | undefined): Formatted {
  if (value === null || value === undefined || !Number.isFinite(value)) return { value: "—", unit: "%" };
  return { value: nf(value === 0 ? 0 : value < 1 ? 2 : 1).format(value), unit: "%" };
}

export const text = (f: Formatted) => (f.value === "—" ? "—" : `${f.value} ${f.unit}`);

export function bytes(n: number): string {
  const units = [t("B"), t("KB"), t("MB"), t("GB"), t("TB")];
  let i = 0;
  while (n >= 1000 && i < units.length - 1) {
    n /= 1000;
    i++;
  }
  return `${nf(i === 0 ? 0 : 1).format(n)} ${units[i]}`;
}

export function when(epochOrIso: number | string): string {
  const d = typeof epochOrIso === "number" ? new Date(epochOrIso * 1000) : new Date(epochOrIso);
  return d.toLocaleString(formatLocale, { dateStyle: "medium", timeStyle: "short" });
}

/** Clean axis ticks: 1, 2, 2.5 or 5 × 10^n steps. */
export function niceTicks(max: number, target = 5): number[] {
  if (!(max > 0)) return [0, 1];
  const raw = max / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const ticks: number[] = [];
  for (let v = 0; v <= max + step * 0.999; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return ticks;
}

/** Axis tick for a Mbps scale: 0, 500M, 2G … */
export function mbpsTick(v: number): string {
  if (v === 0) return "0";
  return v >= 1000 ? `${compact(v / 1000)}G` : `${compact(v)}M`;
}

export function compact(v: number): string {
  if (v >= 1000) return `${nf(v % 1000 === 0 ? 0 : 1).format(v / 1000)}K`;
  return new Intl.NumberFormat(formatLocale, { maximumFractionDigits: 2 }).format(v);
}
