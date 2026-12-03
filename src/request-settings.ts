import { contextLimits } from "./context-types.ts";
import { t, uiLanguage } from "./i18n.ts";
import type Dendrite from "./main.ts";
import { effortLevels } from "./provider.ts";
import type { Effort, Model } from "./provider.ts";
import { menuButton } from "./ui.ts";

const modelDescriptions = {
  "codex-default": "modelCodexDefaultHint",
  "gpt-6.2-astra": "model62Astra",
  "gpt-6.2-sol": "model62Sol",
  "gpt-6.1-terra": "model61Terra",
  "gpt-6.1-sol": "model61Sol",
  "gpt-6-astra": "model6Astra",
  "gpt-6-sol": "model6Sol",
  "gpt-6-luna": "model6Luna",
  "gpt-5.6-luna": "model56Luna",
  mock: "mockHint",
} as const;

const effortLabels = {
  none: "reasonNone", minimal: "reasonMinimal", low: "reasonLow", medium: "reasonMedium",
  high: "reasonHigh", xhigh: "reasonHigher", max: "reasonMax",
} as const;

export function modelName({ id, label }: Pick<Model, "id" | "label">) {
  return id === "codex-default" ? t("modelCodexDefault") : label;
}

function modelHint(model: Model) {
  const id = model.id.replace(/-\d{4}-\d{2}-\d{2}$/u, "");
  const description = Object.hasOwn(modelDescriptions, id) ? modelDescriptions[id as keyof typeof modelDescriptions] : undefined;
  return description ? t(description) : model.description ?? t("modelDescriptionUnknown");
}

export function renderModelSettings(parent: HTMLElement, plugin: Dendrite, signal: AbortSignal) {
  const section = parent.createDiv("dendrite-request-section dendrite-model-settings");
  section.createEl("h3", { text: t("modelSettings") });
  const models = plugin.models.length ? plugin.models : [{ id: plugin.provider.id === "mock" ? "mock" : "", label: plugin.providerName() }];
  let current = models.find(item => item.id === plugin.model) ?? models[0];
  let effort = plugin.effort;
  let permission = plugin.codexPermission;
  const blocked = () => plugin.providerBusy || !!plugin.connection;
  const commit = () => plugin.setModelOptions(current.id, effort, permission);
  const picker = section.createDiv("dendrite-model-picker");
  const row = picker.createDiv("dendrite-model-picker-row");
  const model = menuButton(row, undefined, modelName(current), () => models.map(item => ({
    icon: item.id === "codex-default" ? "settings-2" : "cpu", label: modelName(item),
    description: modelHint(item), checked: item.id === current.id, disabled: blocked(),
    run: () => {
      current = item;
      if (effort && !current.efforts?.includes(effort)) effort = undefined;
      commit();
      update();
    },
  })), { text: true, cls: "dendrite-select dendrite-model-select", signal });
  const modelLabel = model.querySelector<HTMLElement>(".dendrite-action-text")!;
  modelLabel.empty();
  const modelText = modelLabel.createSpan("dendrite-selected-model");
  const effortField = row.createDiv("dendrite-reasoning-field");
  const effortText = effortField.createSpan("dendrite-selected-effort");
  const track = effortField.createDiv("dendrite-reasoning-track");
  const reasoning = track.createEl("input", { attr: { type: "range", min: 0, step: 1, "aria-label": t("reasoningLevel") } });
  const ticks = track.createDiv({ cls: "dendrite-reasoning-ticks", attr: { "aria-hidden": "true" } });
  const hint = picker.createEl("small", { cls: "dendrite-model-description" });
  let levels: (Effort | undefined)[] = [];
  const showEffort = () => {
    const index = Math.max(0, levels.indexOf(effort));
    const label = t(effort === undefined ? "providerDefault" : effortLabels[effort]);
    reasoning.value = String(index);
    reasoning.setAttribute("aria-valuetext", label);
    track.style.setProperty("--dendrite-reasoning-progress", index * 100 / Math.max(1, levels.length - 1) + "%");
    effortText.setText(levels.length > 1 ? label : "");
    model.setAttribute("aria-label", t("model") + " · " + modelName(current) + (levels.length > 1 ? " · " + label : ""));
  };
  const update = () => {
    modelText.setText(modelName(current));
    model.disabled = models.length < 2 || blocked();
    levels = [undefined, ...effortLevels.filter(level => current.efforts?.includes(level))];
    effortField.hidden = levels.length <= 1;
    reasoning.disabled = blocked() || levels.length <= 1;
    reasoning.max = String(Math.max(1, levels.length - 1));
    ticks.empty();
    for (let index = 0; index < levels.length; index++) ticks.createSpan();
    hint.setText(modelHint(current));
    showEffort();
  };
  reasoning.addEventListener("input", () => {
    if (blocked()) { showEffort(); return; }
    effort = levels[reasoning.valueAsNumber];
    showEffort();
  });
  reasoning.addEventListener("change", () => {
    if (!blocked()) commit();
  });
  if (plugin.provider.id === "codex") {
    const field = section.createDiv("dendrite-request-field");
    field.createEl("span", { text: t("permissionMode") });
    const options = [["read-only", "permissionRead", "eye"], ["workspace-write", "permissionWrite", "folder-pen"],
      ["project-write", "permissionProjectWrite", "folder-open"]] as const;
    const choose = menuButton(field, "shield", t("permissionMode"), () => options.map(([id, key, icon]) => ({
      icon, label: t(key), checked: permission === id, disabled: blocked(),
      run: () => { permission = id; commit(); updatePermission(); },
    })), { text: true, cls: "dendrite-select", signal });
    field.createEl("small", { text: t("permissionHint") });
    const updatePermission = () => {
      const key = options.find(([id]) => id === permission)?.[1] ?? "permissionWrite";
      choose.querySelector(".dendrite-action-text")?.setText(t(key));
      choose.setAttribute("aria-label", t("permissionMode") + " · " + t(key));
      choose.disabled = blocked();
    };
    updatePermission();
  }
  update();
}

export function budgetSlider(parent: HTMLElement, value: number) {
  const field = parent.createDiv("dendrite-request-field dendrite-token-field");
  const line = field.createDiv("dendrite-token-line");
  const label = line.createEl("label", { text: t("contextBudget") });
  const number = label.createEl("input", { attr: { type: "number", min: 0, max: contextLimits.budget, required: "true" } });
  number.value = String(value);
  const powers = Array.from({ length: Math.log2(contextLimits.budget / 1024) + 1 }, (_, index) => 1024 * 2 ** index);
  const step = 100;
  const highest = (powers.length - 1) * step;
  const unlimited = highest + 50;
  const slider = field.createEl("input", { attr: { type: "range", min: 0, max: unlimited, step: 1, "aria-label": t("contextBudget") } });
  const marks = field.createDiv("dendrite-token-marks");
  const put = (position: number, caption: string) => {
    const mark = marks.createSpan({ text: caption });
    mark.style.left = position / unlimited * 100 + "%";
  };
  powers.forEach((power, index) => put(index * step, index % 2 === 0 ? String(power / 1024) + "K" : ""));
  put(unlimited, "∞");
  field.createEl("small", { text: t("contextBudgetHint") });
  const sync = () => {
    const amount = number.valueAsNumber;
    if (!Number.isFinite(amount)) return;
    slider.value = String(amount === 0 ? unlimited : Math.max(0, Math.log2(amount / 1024) * step));
    slider.setAttribute("aria-valuetext", amount === 0 ? t("unlimitedBudget") : amount.toLocaleString(uiLanguage()));
  };
  number.addEventListener("input", sync);
  slider.addEventListener("input", () => {
    const position = +slider.value;
    const nearest = Math.round(position / step) * step;
    const snapped = Math.abs(position - nearest) <= 8 ? nearest : position;
    const amount = position >= unlimited - 5 ? 0 : Math.round(1024 * 2 ** (Math.min(snapped, highest) / step));
    if (amount === 0 || snapped !== position) slider.value = String(amount === 0 ? unlimited : snapped);
    number.value = String(amount);
    slider.setAttribute("aria-valuetext", amount === 0 ? t("unlimitedBudget") : amount.toLocaleString(uiLanguage()));
  });
  sync();
  return number;
}
