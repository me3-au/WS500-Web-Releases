// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Paul (nfbr.net)
import * as wc from "./ws_config.js";
import { APP } from "./version.js";
import { h } from "./ui.js";

// ---------------------------------------------------------------------------
// SummaryPage
// ---------------------------------------------------------------------------

export class SummaryPage {
  constructor(app) {
    this.app = app;
    const cf = app.cf;
    this.headerInitial = cf.headerComments().join("\n");

    this.nameInput = h("input", {
      type: "text", class: "name-input", maxlength: "18", spellcheck: "false", autocomplete: "off",
      "aria-label": "Configuration name", oninput: () => this.onNameTyped(),
    });
    this.nameInput.value = app.currentName();
    this.nameInput.disabled = !cf.find("SCN");
    this.fileEl = h("p", { class: "dim" });
    this.notes = h("textarea", { class: "notes mono", id: "header-notes", rows: "14", spellcheck: "false", oninput: () => { this.refresh(); this.app.updateChrome(); } });
    this.notes.value = this.headerInitial;
    this.applyBtn = h("button", { class: "btn primary", disabled: true, onclick: () => this.apply(), text: "Apply to file" });

    this.voltage = h("dd");
    const stats = h("dl", { class: "facts" },
      h("dt", { text: "System voltage" }), this.voltage,
      h("dt", { text: "Command lines" }), h("dd", { text: String(cf.commands.length) }),
      h("dt", { text: "Line endings" }), h("dd", { text: cf.newline === "\r\n" ? "CRLF (Windows) - preserved" : "LF - preserved" }),
      h("dt", { text: "Schema" }), h("dd", { text: `${APP.GUIDE_TITLE} v${APP.GUIDE_VERSION}` }));

    this.el = h("section", { class: "page", "data-page": "summary" },
      h("header", { class: "page-head" }, h("h1", { text: "Summary" }), this.fileEl),
      h("div", { class: "field-line" },
        h("label", { class: "strong", for: "cfg-name", text: "Configuration name" }),
        this.nameInput,
        h("span", { class: "muted small", text: this.nameInput.disabled ? "Name unavailable without $SCN." : "Syncs $SCN Reg Name, the page title and the save filename. No spaces, commas or @." })),
      stats,
      h("div", { class: "field-line" },
        h("button", { class: "btn", text: "Check configuration", onclick: () => app.checkDocument() }),
        h("button", { class: "btn", text: "Download original", onclick: () => app.backup() }),
        h("span", { class: "small muted", text: "Original files may contain passwords. Keep backups private." })),
      h("div", { class: "notes-head" },
        h("label", { class: "strong", for: "header-notes", text: "Header notes (saved with the file)" }),
        h("button", {
          class: "btn", onclick: () => this.generate(), text: "Generate New Summary",
          title: "Replace the notes with the config name, today's date, and every non-default field.",
        })),
      this.notes,
      h("footer", { class: "page-foot" }, this.applyBtn));
    this.nameInput.id = "cfg-name";
    this.setFile();
  }

  setFile() {
    const a = this.app;
    this.fileEl.textContent = a.fileName
      ? `File: ${a.fileName}${a.handle ? " - saves straight back to this file" : ""}`
      : "File: (not saved yet)";
  }

  onNameTyped() {
    // Reject spaces, commas and '@' at the keystroke, like the Qt validator.
    const clean = [...this.nameInput.value.replace(/[\s,@]/g, "")].slice(0, 18).join("");
    if (clean !== this.nameInput.value) {
      const pos = Math.max(0, (this.nameInput.selectionStart ?? clean.length) - (this.nameInput.value.length - clean.length));
      this.nameInput.value = clean;
      this.nameInput.setSelectionRange(pos, pos);
    }
    this.app.onSummaryNameEdited(clean);
    this.refresh();
  }

  setNameSilent(name) { this.nameInput.value = name; }

  refresh() {
    const sv = this.app.cf.svMultiplier;
    this.voltage.textContent = Number(this.app.cf.find("SCO")?.values[2]) > 0
      ? "×" + wc.pyG(sv) + " (" + wc.pyG(12 * sv) + " V)" : "Auto / unspecified (12 V reference)";
    this.applyBtn.disabled = !(this.notes.value !== this.headerInitial || this.app.hasUnsavedModel());
  }

  generate() {
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    this.notes.value = wc.generateSummary(this.app.cf, this.app.schemaMap, this.nameInput.value, today)
      .replace("\n", "\n# " + this.app.versions() + "\n");
    this.app.updateChrome();
    this.refresh();
  }

  apply() {
    return this.app.applyPage(this);
  }

  commitNotes(target = this.app.cf) {
    if (this.notes.value !== this.headerInitial) {
      const text = wc.canonicalizeHeader(this.notes.value.replace(/\r\n?/g, "\n"));
      target.setHeaderBlock(text);
      if (target !== this.app.cf) return;
      this.app.headerUnsaved = true;
      this.notes.value = text;
      this.headerInitial = text;
    }
  }
}

// ---------------------------------------------------------------------------
// PreviewPage
// ---------------------------------------------------------------------------

export class PreviewPage {
  constructor(app) {
    this.app = app;
    this.pre = h("pre", { class: "preview mono" });
    this.el = h("section", { class: "page", "data-page": "preview" },
      h("header", { class: "page-head" },
        h("h1", { text: "File Preview" }),
        h("p", { class: "muted", text: "The file as it will be written. Shows applied edits; pending edits on a page appear here once you click Apply." })),
      this.pre);
  }

  refresh() {
    try { this.pre.textContent = wc.renderForSave(this.app.cf); }
    catch (e) { this.pre.textContent = `<render error: ${e.message}>`; }
  }
}
