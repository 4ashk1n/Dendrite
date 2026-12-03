import { Menu, setIcon } from "obsidian";
import { t, uiLanguage } from "./i18n.ts";
import type Dendrite from "./main.ts";

export type MenuAction = {
  icon: string;
  label: string;
  description?: string;
  run: () => void;
  disabled?: boolean;
  checked?: boolean;
};

export function labelAction(element: HTMLElement, label: string) {
  element.setAttribute("aria-label", label);
}

export function iconButton(parent: HTMLElement, icon: string | undefined, label: string, run: (event: MouseEvent) => void,
  options: { text?: boolean; cls?: string } = {}) {
  const button = parent.createEl("button", { cls: "dendrite-action " + (options.cls ?? ""), attr: { type: "button" } });
  if (icon) setIcon(button.createSpan({ cls: "dendrite-icon", attr: { "aria-hidden": "true" } }), icon);
  if (options.text) button.createSpan({ text: label, cls: "dendrite-action-text" });
  labelAction(button, label);
  button.addEventListener("click", run);
  return button;
}

const openMenus = new WeakMap<HTMLElement, Menu>();
const closingClicks = new WeakMap<HTMLElement, number>();

export function showActions(anchor: HTMLElement, actions: MenuAction[], signal?: AbortSignal, at?: MouseEvent) {
  if (!actions.length || signal?.aborted) return;
  const previous = openMenus.get(anchor);
  if (previous) {
    previous.hide();
    if (!at) return;
  }
  const menu = new Menu();
  for (const action of actions) menu.addItem(item => {
    const title = anchor.doc.createDocumentFragment();
    const content = title.createDiv({ cls: "dendrite-menu-title" });
    content.createSpan({ text: action.label });
    if (action.description) content.createEl("small", { text: action.description });
    item.setTitle(title).setIcon(action.icon).setDisabled(!!action.disabled).onClick(action.run);
    if (action.checked !== undefined) item.setChecked(action.checked);
  });
  const hide = () => menu.hide();
  const closeOnPress = (event: PointerEvent) => {
    if (event.button !== 0 || !event.composedPath().includes(anchor)) return;
    closingClicks.set(anchor, Date.now());
    hide();
  };
  openMenus.set(anchor, menu);
  if (!at) anchor.win.addEventListener("pointerdown", closeOnPress, true);
  signal?.addEventListener("abort", hide, { once: true });
  anchor.setAttribute("aria-expanded", "true");
  menu.onHide(() => {
    signal?.removeEventListener("abort", hide);
    anchor.win.removeEventListener("pointerdown", closeOnPress, true);
    if (openMenus.get(anchor) === menu) {
      openMenus.delete(anchor);
      anchor.setAttribute("aria-expanded", "false");
    }
  });
  const rect = anchor.getBoundingClientRect();
  if (at) menu.showAtMouseEvent(at);
  else menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 }, anchor.doc);
}

export function menuButton(parent: HTMLElement, icon: string | undefined, label: string, actions: () => MenuAction[],
  options?: { text?: boolean; cls?: string; signal?: AbortSignal }) {
  const button = iconButton(parent, icon, label, event => {
    const closedAt = closingClicks.get(button);
    closingClicks.delete(button);
    if (event.detail && closedAt !== undefined && Date.now() - closedAt < 650) return;
    showActions(button, actions(), options?.signal);
  }, options);
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  return button;
}

export function workspaceHeader(parent: HTMLElement, plugin: Dendrite, selected: "chat" | "graph" | "memory") {
  parent.setAttribute("lang", uiLanguage());
  const header = parent.createEl("header", { cls: "dendrite-workspace-header" });
  const brand = header.createDiv("dendrite-brand");
  setIcon(brand.createSpan({ attr: { "aria-hidden": "true" } }), "sprout");
  brand.createSpan({ text: "Dendrite" });
  const nav = header.createEl("nav", { cls: "dendrite-workspace-nav", attr: { "aria-label": t("workspace") } });
  const routes = [
    ["chat", "message-square", "chatTab", () => { void plugin.openChat(); }],
    ["graph", "git-fork", "graphTab", () => { void plugin.openGraph(); }],
    ["memory", "library-big", "memory", () => { void plugin.openMemory(); }],
  ] as const;
  for (const [id, icon, label, run] of routes) {
    const button = iconButton(nav, icon, t(label), run, { text: true, cls: "dendrite-nav-item" });
    if (id === selected) button.setAttribute("aria-current", "page");
  }
  const actions = header.createDiv("dendrite-workspace-actions");
  menuButton(actions, "folders", plugin.projectName, () => [
    { icon: "folder", label: t("defaultDendriteSpace"), checked: !plugin.activeSpace,
      run: () => { void plugin.switchSpace(undefined, selected); } },
    ...plugin.spaces.map(item => ({ icon: "folder", label: item.name, checked: item.id === plugin.activeSpace,
      run: () => { void plugin.switchSpace(item.id, selected); } })),
    { icon: "folder-plus", label: t("newDendriteSpace"), run: () => plugin.createSpace(selected) },
  ], { cls: "dendrite-spaces-button", text: true });
  return actions;
}
