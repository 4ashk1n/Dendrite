import type { Turn } from "./domain.ts";
import { t, uiLanguage } from "./i18n.ts";
import { compactTokenCount, messageTokenCount } from "./usage.ts";

export function renderMessageTokens(element: HTMLElement, answer: Turn["assistant"], role: "user" | "assistant") {
  const usage = messageTokenCount(answer, role);
  element.hidden = !usage;
  if (!usage) return;
  const { count, estimated } = usage;
  const lang = uiLanguage();
  const text = (estimated ? "≈" : "") + compactTokenCount(count, lang.startsWith("ru"));
  if (element.textContent === text && element.dataset.count === String(count)) return;
  element.setText(text);
  element.dataset.count = String(count);
  const title = t(role === "user" ? "requestInputTokens" : "outputTokens") + " · "
    + count.toLocaleString(lang) + " · " + t(estimated ? "estimated" : "reported");
  element.title = title;
  element.setAttribute("aria-label", title);
}
