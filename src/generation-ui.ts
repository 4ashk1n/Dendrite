import type { Turn } from "./domain.ts";
import { t } from "./i18n.ts";

export function updateRunTime(element: HTMLElement, start: number) {
  const total = Math.max(0, Math.floor((Date.now() - start) / 1_000));
  const text = Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0");
  if (element.textContent !== text) element.setText(text);
}

export function runningBadge(parent: HTMLElement, assistant: Turn["assistant"]) {
  const root = parent.createDiv("dendrite-running-badge");
  root.createSpan({ cls: "dendrite-run-spinner", attr: { "aria-hidden": "true" } });
  root.createSpan({ text: t("streaming"), attr: { role: "status" } });
  const timer = root.createSpan({ cls: "dendrite-run-time", attr: { "aria-label": t("runElapsed"), "data-started": assistant.createdAt } });
  updateRunTime(timer, assistant.createdAt);
  return root;
}
