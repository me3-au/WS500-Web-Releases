// SPDX-License-Identifier: GPL-3.0-or-later
import { formatHuman, parseText } from "./ws_config.js";
import { cmdId, h, showDialog } from "./ui.js";

function display(value, field, sv) {
  if (!value) return "Empty";
  if (field?.sensitive) return "Set (hidden)";
  return field?.scale === "V" ? formatHuman(field, value, sv) + " (" + value + ")" : value;
}

// Command order is stable in the editor. Header length and duplicate IDs are not.
export function changes(before, after, specs) {
  const rows = [];
  const oldScale = before.svMultiplier, newScale = after.svMultiplier;
  const ids = new Set(), duplicates = new Set();
  for (const cmd of after.commands) {
    const id = cmdId(cmd);
    if (ids.has(id)) duplicates.add(id);
    ids.add(id);
  }
  after.commands.forEach((cmd, index) => {
    const old = before.commands[index];
    if (old.rawOriginal === cmd.rawOriginal && oldScale === newScale) return;
    const fields = specs[cmd.code]?.fields ?? [];
    const duplicate = duplicates.has(cmdId(cmd));
    const id = cmdId(cmd) + (duplicate ? " (line " + (cmd.lineIndex + 1) + ")" : "");
    const start = rows.length;
    for (let i = 0; i < Math.max(old.values.length, cmd.values.length); i++) {
      const field = fields[i];
      const a = old.values[i], b = cmd.values[i];
      const from = display(a, field, oldScale);
      const to = display(b, field, newScale);
      if (a === b && from === to) continue;
      const next = field?.sensitive && a && b ? "Replaced (hidden)" : to;
      rows.push([id + " · " + (field?.name ?? "Field " + (i + 1)), from, next]);
    }
    if (rows.length === start && old.rawOriginal !== cmd.rawOriginal)
      rows.push([id, "Original formatting", "Updated formatting"]);
  });
  return rows;
}

export async function review(app, text, action, excluded) {
  const after = parseText(text);
  const rows = changes(app.baseline, after, app.schemaMap);
  const header = after.headerComments();
  const headerChanged = header.join("\n") !== app.baseline.headerComments().join("\n");
  const lock = after.commands.some(c => c.code === "SCO" && Number(c.values[3]));
  const name = after.find("SCN")?.values[1];
  const destination = action === "Save" ? app.fileName : name ? name + ".txt" : app.fileName;
  const body = h("div", { class: "review" },
    h("p", { text: action + " · " + destination }),
    excluded && h("p", { class: "warn", text: "Other pending edits will stay in the editor and are excluded from this file." }),
    app.newImport && h("p", { text: "New text configuration. Changes are relative to the converted import." }),
    after.commands.some(c => c.code === "SCN" && c.values[2]) &&
      h("p", { class: "warn", text: "This configuration contains a password. Keep the file private." }),
    lock && h("p", { class: "warn", text: "Lockout is enabled. This can restrict further changes or require factory service." }),
    h("div", { class: "review-scroll", tabindex: "0" },
      rows.length ? h("table", {},
        h("thead", {}, h("tr", {}, ["Field", "Before", "After"].map(text => h("th", { scope: "col", text })))),
        h("tbody", {}, rows.map(row => h("tr", {}, row.map(text => h("td", { text })))))) :
        h("p", { text: "No command changes." }),
      headerChanged && h("details", {}, h("summary", { text: "Header notes changed · compare" }),
        h("strong", { text: "Before" }),
        h("pre", { class: "preview", text: app.baseline.headerComments().join("\n") || "(none)" }),
        h("strong", { text: "After" }),
        h("pre", { class: "preview", text: header.join("\n") }))),
    h("p", { class: "small muted", text: "Compared with the opened or last saved configuration. Voltages show file values in brackets. Original files may contain passwords. Keep backups private." }),
    h("button", { class: "btn", text: "Download original", onclick: () => app.backup() }));
  return showDialog({ title: "Review changes", wide: true, body, buttons: [
    { label: "Return to editing", cancel: true, value: false },
    { label: lock ? "Accept lockout and save" : "Save changes", primary: true, value: true },
  ] });
}
