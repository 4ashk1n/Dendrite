import { contextLimits } from "./context-types.ts";
import { t, uiLanguage } from "./i18n.ts";
import type Dendrite from "./main.ts";
import type { Effort, Model } from "./provider.ts";
import { iconButton, showActions } from "./ui.ts";
import type { MenuAction } from "./ui.ts";

function modelHint({ id, label }: Model) {
  const name = id + " " + label;
  if (/codex|coding|coder/iu.test(name)) return t("modelCoding");
  if (/nano|mini|lite|flash|haiku/iu.test(name)) return t("modelFast");
  if (/reason|thinking|o[134](?:[-\s]|$)|opus|pro(?:[-\s]|$)/iu.test(name)) return t("modelAnalysis");
  if (id === "mock") return t("mockHint");
  return t("modelGeneral");
}

export function renderModelSettings(parent: HTMLElement, plugin: Dendrite) {
  const section = parent.createDiv("dendrite-request-section");
  section.createEl("h3", { text: t("modelSettings") });
  const fields = section.createDiv("dendrite-request-fields");
  const models = plugin.models.length ? plugin.models : [{ id: "", label: plugin.providerName() }];
  let current = models.find(item => item.id === plugin.model) ?? models[0];
  let effort = plugin.effort;
  let permission = plugin.codexPermission;
  const commit = () => plugin.setModelOptions(current.id, effort, permission);
  const choice = (name: string, icon: string) => {
    const field = fields.createDiv("dendrite-request-field");
    field.createEl("span", { text: name });
    const control = iconButton(field, icon, name, () => {}, { text: true, cls: "dendrite-select" });
    control.setAttribute("aria-haspopup", "menu");
    control.setAttribute("aria-expanded", "false");
    const label = control.querySelector<HTMLElement>(".dendrite-action-text")!;
    const hint = field.createEl("small");
    return { control, label, hint };
  };
  const modelField = choice(t("model"), "cpu");
  const effortField = choice(t("reasoningLevel"), "brain");
  const update = () => {
    modelField.label.setText(current.label);
    modelField.hint.setText(modelHint(current));
    modelField.control.setAttribute("aria-label", t("model") + " · " + current.label);
    modelField.control.disabled = models.length < 2 || plugin.providerBusy || !!plugin.connection;
    const active = effort ?? t("providerDefault");
    effortField.label.setText(active);
    effortField.hint.setText(current.efforts?.length ? "" : t("reasoningUnavailable"));
    effortField.control.setAttribute("aria-label", t("reasoningLevel") + " · " + active);
    effortField.control.disabled = !current.efforts?.length || plugin.providerBusy || !!plugin.connection;
  };
  connectChoices(modelField.control, () => models.map(model => ({
    icon: "cpu", label: model.label, description: modelHint(model), checked: model.id === current.id,
    run: () => { current = model; effort = undefined; commit(); update(); },
  })));
  connectChoices(effortField.control, () => ([undefined, ...current.efforts ?? []] as (Effort | undefined)[]).map(level => ({
    icon: "brain", label: level ?? t("providerDefault"), checked: effort === level,
    run: () => { effort = level; commit(); update(); },
  })));
  if (plugin.provider.id === "codex") {
    const field = choice(t("permissionMode"), "shield");
    const options = [["read-only", "permissionRead"], ["workspace-write", "permissionWrite"],
      ["project-write", "permissionProjectWrite"]] as const;
    const updatePermission = () => {
      const key = options.find(([id]) => id === permission)?.[1] ?? "permissionWrite";
      field.label.setText(t(key));
      field.hint.setText(t("permissionHint"));
      field.control.setAttribute("aria-label", t("permissionMode") + " · " + t(key));
      field.control.disabled = plugin.providerBusy || !!plugin.connection;
    };
    connectChoices(field.control, () => options.map(([id, key]) => ({
      icon: "shield", label: t(key), checked: permission === id,
      run: () => { permission = id; commit(); updatePermission(); },
    })));
    updatePermission();
  }
  update();
}

function connectChoices(button: HTMLButtonElement, options: () => MenuAction[]) {
  button.addEventListener("click", () => showActions(button, options()));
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
