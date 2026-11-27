import { Component, getLanguage } from "obsidian";
import { usageSettings } from "./chatgpt.ts";
import { t } from "./i18n.ts";
import type Dendrite from "./main.ts";
import { dailyUsage, dashboardUsage, measurements, quotaWindows } from "./usage.ts";
import type { QuotaSnapshot, Totals, UsageEvent } from "./usage.ts";

const countLabels = { reported: "reported", estimated: "estimated", mock: "mockUsage", missing: "missing" } as const;
const purposeLabels = { chat: "chatPurpose", rewrite: "rewritePurpose", summary: "summaryPurpose", concepts: "conceptsPurpose" } as const;
const quotaLabels = { unsupported: "quotaUnavailable", offline: "quotaOffline", unauthorized: "quotaUnauthorized",
  error: "quotaFailed", loading: "quotaLoading" } as const;
const unitLabels = { requests: "requestsUnit", tokens: "tokensUnit", credits: "creditsUnit" } as const;

function miniControl(root: HTMLElement, label: string, opened: () => void) {
  const container = root.createDiv("dendrite-usage-control");
  const button = container.createEl("button", { attr: { type: "button", "aria-label": label, "aria-expanded": "false" } });
  const details = container.createDiv("dendrite-usage-popover");
  details.hidden = true;
  let pinned = false;
  let hovered = false;
  const open = (value: boolean) => {
    if (value) opened();
    details.hidden = !value;
    button.setAttribute("aria-expanded", String(value));
  };
  container.addEventListener("pointerenter", () => { hovered = true; open(true); });
  container.addEventListener("pointerleave", () => {
    hovered = false;
    if (!pinned && !container.contains(container.doc.activeElement)) open(false);
  });
  container.addEventListener("focusin", () => open(true));
  container.addEventListener("focusout", event => {
    const next = event.relatedTarget;
    if (next instanceof Node && container.contains(next)) return;
    if (!hovered && !pinned) open(false);
  });
  button.addEventListener("click", () => { pinned = !pinned; open(pinned); });
  container.addEventListener("keydown", event => {
    if (event.key !== "Escape" || details.hidden) return;
    event.stopPropagation();
    pinned = false;
    button.focus();
    open(false);
  });
  return { button, details, close: () => { hovered = pinned = false; open(false); } };
}

export class UsageBar extends Component {
  private readonly quota: ReturnType<typeof miniControl>;
  private readonly usage: ReturnType<typeof miniControl>;
  private readonly canvas: HTMLCanvasElement;
  private unsubscribe?: () => void;
  private previousQuota?: QuotaSnapshot;
  private previousQuotaKey = "";
  private version = -1;
  private previousController?: Dendrite["controller"];

  constructor(private readonly bar: HTMLElement, private readonly plugin: Dendrite) {
    super();
    bar.addClass("dendrite-usage-bar");
    this.quota = miniControl(bar, t("quotaBalance"), () => this.usage?.close());
    this.usage = miniControl(bar, t("localUsage"), () => this.quota.close());
    this.usage.button.addClass("dendrite-usage-spark");
    this.canvas = this.usage.button.createEl("canvas", { attr: { "aria-hidden": "true" } });
  }

  onload() {
    this.unsubscribe = this.plugin.subscribe(() => this.update());
    this.registerInterval(this.bar.win.setInterval(() => {
      this.version = -1;
      this.update();
    }, 60_000));
    this.update();
  }

  onunload() { this.unsubscribe?.(); this.bar.remove(); }

  private update() {
    this.plugin.refreshQuota();
    const snapshot = this.plugin.quota.snapshot;
    const windows = quotaWindows(snapshot, Date.now());
    const key = this.plugin.provider.id + ":" + windows.map(window => window.percent === undefined ? "-" : window.percent).join(",");
    if (snapshot !== this.previousQuota || key !== this.previousQuotaKey) {
      this.previousQuota = snapshot;
      this.previousQuotaKey = key;
      this.renderQuota(snapshot, windows);
    }
    const controller = this.plugin.controller;
    if (controller !== this.previousController || (controller?.usageVersion ?? 0) !== this.version) {
      this.previousController = controller;
      this.version = controller?.usageVersion ?? 0;
      this.renderUsage(controller ? dashboardUsage(controller.chat) : []);
    }
  }

  private date(timestamp: number) {
    return new Intl.DateTimeFormat(getLanguage(), { dateStyle: "medium", timeStyle: "short" }).format(timestamp);
  }

  private duration(ms: number) {
    const hours = ms / 3_600_000;
    const unit = hours % 24 === 0 ? "day" : hours >= 1 ? "hour" : "minute";
    return new Intl.NumberFormat(getLanguage(), { style: "unit", unit, maximumFractionDigits: 1 })
      .format(unit === "day" ? hours / 24 : unit === "hour" ? hours : hours * 60);
  }

  private renderQuota(snapshot: QuotaSnapshot, windows: ReturnType<typeof quotaWindows>) {
    const { button, details } = this.quota;
    button.empty();
    details.empty();
    const title = t("quotaBalance");
    details.createEl("strong", { text: title });
    details.createEl("div");
    const labels: string[] = [];
    for (const window of windows) {
      const percent = window.percent;
      const period = this.duration(window.durationMs);
      const display = percent === undefined ? "—" : new Intl.NumberFormat(getLanguage(), { style: "percent", maximumFractionDigits: 1 })
        .format(percent / 100);
      const ring = button.createSpan({ cls: "dendrite-quota-ring", text: percent === undefined ? "—" : "", attr: { "aria-hidden": "true" } });
      if (percent !== undefined) {
        ring.addClass("is-known");
        ring.style.setProperty("--dendrite-quota-percent", percent + "%");
      }
      labels.push(period + " · " + display);
      const row = details.createDiv("dendrite-quota-window");
      row.createEl("strong", { text: period + " · " + display });
      if (percent === undefined) row.createDiv({ text: t("quotaStale") });
      else if (window.unit !== "percent") row.createDiv({ text: window.remaining + " / " + window.total + " " + t(unitLabels[window.unit]) });
      row.createDiv({ text: t("quotaReset") + " · " + this.date(window.resetsAt) });
      row.createDiv({ text: t("quotaUpdated") + " · " + this.date(window.updatedAt) });
      row.createDiv({ text: t("quotaSource") + " · " + t(countLabels[window.source]) });
    }
    if (!windows.length) {
      button.createSpan({ cls: "dendrite-quota-ring", text: "—", attr: { "aria-hidden": "true" } });
      const text = snapshot.state === "available" ? t("quotaUnavailable") : t(quotaLabels[snapshot.state]);
      labels.push(text);
      details.createDiv({ text });
    }
    if (this.plugin.provider.id === "chatgpt") {
      details.createEl("a", { text: t("manage"), href: usageSettings, attr: { target: "_blank", rel: "noopener noreferrer" } });
    }
    button.setAttribute("aria-label", [title, ...labels].join(" · "));
  }

  private counts(counts: Totals) {
    const data = [
      ["inputTokens", counts.input], ["outputTokens", counts.output],
      ["cachedTokens", counts.cached], ["reasoningTokens", counts.reasoning],
    ] as const;
    return data.flatMap(([key, number]) => number === undefined ? [] : [t(key) + " " + number.toLocaleString(getLanguage())]).join(" · ");
  }

  private renderUsage(events: UsageEvent[]) {
    const { series, totals, recent } = dailyUsage(events, Date.now());
    this.draw(series);
    const { button, details } = this.usage;
    button.setAttribute("aria-label", t("localUsage") + " · " + recent.length + " " + t("requestsUnit"));
    details.empty();
    details.createEl("strong", { text: t("localUsage") });
    details.createEl("p", { text: recent.length ? t("usageHint") : t("usageEmpty") });
    for (const key of measurements) {
      const total = totals[key];
      if (!total.requests) continue;
      const row = details.createDiv("dendrite-usage-counts measurement-" + key);
      row.createEl("strong", { text: t(countLabels[key]) + " · " + total.requests + " " + t("requestsUnit") });
      if (total.input !== undefined || total.output !== undefined) row.createDiv({ text: this.counts(total) });
    }
    if (!recent.length) return;
    const log = details.createEl("details");
    log.createEl("summary", { text: t("recentRequests") });
    for (const event of recent.slice(0, 12)) {
      const type = event.usage?.source ?? (event.estimate ? "estimated" : "missing");
      const item = log.createDiv("dendrite-usage-event");
      item.createEl("strong", { text: this.date(event.timestamp) + " · " + t(purposeLabels[event.purpose]) + " · " + t(event.status) });
      item.createDiv({ text: event.model + " · " + t(countLabels[type]) });
      const counts = this.counts({ requests: 1, ...(event.usage ?? event.estimate) });
      if (counts) item.createDiv({ text: counts });
    }
  }

  private draw(series: ReturnType<typeof dailyUsage>["series"]) {
    const width = 112;
    const height = 28;
    const scale = this.bar.win.devicePixelRatio || 1;
    this.canvas.width = width * scale;
    this.canvas.height = height * scale;
    const context = this.canvas.getContext("2d");
    if (!context) return;
    context.scale(scale, scale);
    const colors = this.bar.win.getComputedStyle(this.bar);
    const curves = (["reported", "estimated"] as const).map(key => ({
      color: colors.getPropertyValue("--dendrite-usage-" + key).trim(),
      values: series.map(day => (day.totals[key].input ?? 0) + (day.totals[key].output ?? 0)),
    }));
    const max = Math.max(0, ...curves.flatMap(curve => curve.values));
    const baseline = height - 2;
    if (!max) {
      context.strokeStyle = colors.getPropertyValue("--text-muted").trim();
      context.beginPath();
      context.moveTo(0, baseline);
      context.lineTo(width, baseline);
      context.stroke();
      return;
    }
    for (const curve of curves) {
      if (!curve.values.some(Boolean)) continue;
      context.strokeStyle = context.fillStyle = curve.color;
      context.beginPath();
      for (const [index, value] of curve.values.entries()) {
        const x = index * (width - 2) / (curve.values.length - 1) + 1;
        const y = baseline - value / max * (height - 5);
        if (!index) context.moveTo(x, y);
        else context.lineTo(x, y);
      }
      context.stroke();
      context.lineTo(width - 1, baseline);
      context.lineTo(1, baseline);
      context.closePath();
      context.globalAlpha = 0.2;
      context.fill();
      context.globalAlpha = 1;
    }
  }
}
