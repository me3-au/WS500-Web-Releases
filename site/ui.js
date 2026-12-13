// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Paul (nfbr.net)

// ---------------------------------------------------------------------------
// DOM helpers
// ---------------------------------------------------------------------------

export function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "html") node.innerHTML = v;
    else if (k === "text") node.textContent = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (v === true) node.setAttribute(k, "");
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

export const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export const USER_GUIDE_URL = "guide.html";

export const cmdId = (cmd) => `$${cmd.code}` + (cmd.profile !== null ? `:${cmd.profile}` : "");

/** Number inputs change value on wheel in some browsers - blur instead. */
export function guardWheel(input) {
  input.addEventListener("wheel", () => {
    if (document.activeElement === input) input.blur();
  }, { passive: true });
}

let uid = 0;
export const nextId = (p) => `${p}-${++uid}`;

// ---------------------------------------------------------------------------
// Modal dialogs (<dialog> based, promise-returning)
// ---------------------------------------------------------------------------

export function showDialog({ title, body, buttons, wide = false }) {
  return new Promise((resolve) => {
    const dlg = h("dialog", { class: wide ? "modal wide" : "modal" });
    const content = typeof body === "string" ? h("div", { class: "modal-body", text: body }) : body;
    const btnRow = h("div", { class: "modal-buttons" });
    for (const b of buttons) {
      btnRow.append(h("button", {
        class: b.primary ? "btn primary" : b.danger ? "btn danger" : "btn",
        disabled: b.disabled,
        onclick: () => { dlg.close(); dlg.remove(); resolve(b.value); },
        text: b.label,
      }));
    }
    dlg.append(h("h2", { text: title }), content, btnRow);
    dlg.addEventListener("cancel", () => resolve(buttons.find((b) => b.cancel)?.value ?? null));
    dlg.addEventListener("close", () => { dlg.remove(); resolve(null); });
    document.body.append(dlg);
    dlg.showModal();
  });
}

export const alertDialog = (title, body) =>
  showDialog({ title, body, buttons: [{ label: "OK", value: true, primary: true, cancel: true }] });

export const confirmDialog = (title, body, okLabel = "Proceed", { danger = false } = {}) =>
  showDialog({
    title, body, buttons: [
      { label: "Cancel", value: false, cancel: true },
      { label: okLabel, value: true, primary: !danger, danger },
    ],
  });

/** Copy to the clipboard; resolves to true on success. */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Wide dialog with a block of monospace text (import report, PuTTY
 * instructions). `tools` are buttons that act without closing the dialog
 * (Copy, Download); `buttons` close it and resolve like showDialog.
 */
export function textDialog({ title, intro, text, tools = [], buttons }) {
  const pre = h("pre", { class: "textout", tabindex: "0", text });
  const toolRow = h("div", { class: "modal-tools" });
  const toast = h("span", { class: "muted small", role: "status" });
  for (const t of tools) {
    toolRow.append(h("button", {
      class: "btn", type: "button", text: t.label,
      onclick: async () => { toast.textContent = (await t.onClick()) || ""; },
    }));
  }
  toolRow.append(toast);
  const body = h("div", { class: "modal-body" },
    intro ? h("div", { class: "modal-intro" }, ...[].concat(intro).map((p) => h("p", { text: p }))) : null,
    pre, tools.length ? toolRow : null);
  return showDialog({ title, body, buttons, wide: true });
}
