// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Paul (nfbr.net)
/**
 * WS500 Util - browser UI. Port of ws500_util.py (PySide6) to plain DOM.
 *
 * Browser components:
 *   FieldRow    - one schema field: Field | Current | New | Range | Default | Notes
 *   CommandPage - one $XXX line: rows + Apply
 *   SummaryPage - config name, header notes, Generate New Summary
 *   PreviewPage - the file as it will be written
 *   App         - open / save, sidebar, cross-page dependency fan-out
 *
 * Everything runs locally: the file is read with the File API and written
 * back with the File System Access API (Chrome / Edge) or as a download.
 * Nothing is uploaded anywhere.
 *
 * Security: schema text (desc, prefix maps) is trusted and rendered as HTML.
 * Anything read from a config file goes through textContent / escapeHtml.
 */
import { review } from "./review.js";
import { checkConfig } from "./checks.js";
import * as wc from "./ws_config.js";
import * as wt from "./ws_transfer.js";
import { APP } from "./version.js";

import { h, escapeHtml, cmdId, USER_GUIDE_URL, showDialog, confirmDialog, alertDialog, textDialog, copyText } from "./ui.js";
import { CommandPage } from "./command_page.js";
import { SummaryPage, PreviewPage } from "./summary_page.js";

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

const FSA_OPEN = "showOpenFilePicker" in window;
const FSA_SAVE = "showSaveFilePicker" in window;
const PICKER_TYPES = [{ description: "WS500 config", accept: { "text/plain": [".txt", ".cfg"] } }];

class App {
  constructor(schema, tmap) {
    this.schema = schema;
    this.schemaMap = wc.schemaByCode(schema);
    // ws_transfer_map.json; null if it failed to load (Import / Send then
    // stay disabled but editing still works).
    this.tmap = tmap;
    // The Wakespeed app file the current config was imported from, if any.
    // Export starts from it so settings this editor does not manage survive.
    this.appTemplate = null;
    this.cf = null;
    this.handle = null;      // FileSystemFileHandle when we can write in place
    this.fileName = "";
    this.headerUnsaved = false;
    this.pages = [];
    this.navItems = [];

    this.main = document.getElementById("main");
    this.nav = document.getElementById("nav");
    this.navSelect = document.getElementById("nav-select");
    this.statusEl = document.getElementById("status");
    this.saveBtn = document.getElementById("btn-save");
    this.saveAsBtn = document.getElementById("btn-save-as");

    document.getElementById("btn-open").addEventListener("click", () => this.openPicker());
    document.getElementById("btn-help").addEventListener("click", () => this.showHelp());
    document.getElementById("btn-disclaimer").addEventListener("click", () => this.showDisclaimer());
    this.saveBtn.addEventListener("click", () => this.save());
    this.saveAsBtn.addEventListener("click", () => this.save({ saveAs: true }));
    this.prevSection = document.getElementById("nav-prev");
    this.nextSection = document.getElementById("nav-next");
    this.prevSection.addEventListener("click", () => this.stepSection(-1));
    this.nextSection.addEventListener("click", () => this.stepSection(1));
    this.navSelect.addEventListener("change", () => this.showPage(this.navSelect.value));
    this.fileInput = h("input", { type: "file", accept: ".txt,.cfg,text/plain", hidden: true,
      onchange: () => { const f = this.fileInput.files[0]; this.fileInput.value = ""; if (f) this.openFile(f, null); } });
    document.body.append(this.fileInput);

    this.importBtn = document.getElementById("btn-import");
    this.sendBtn = document.getElementById("btn-send");
    this.importBtn.addEventListener("click", () => this.openImportMenu());
    this.sendBtn.addEventListener("click", () => this.openSendMenu());
    this.importBtn.disabled = !this.tmap;

    this.saveBtn.textContent = FSA_SAVE ? "Save" : "Download";
    this.setupDragDrop();
    window.addEventListener("beforeunload", (e) => {
      if (this.hasUnsavedWork()) { e.preventDefault(); e.returnValue = ""; }
    });
    this.renderWelcome();
    this.updateChrome();
  }

  // -- state ---------------------------------------------------------------

  hasUnsavedModel() {
    return !!this.cf && (this.headerUnsaved || this.cf.commands.some((c) => c.dirty));
  }

  hasPendingEdits() {
    return this.pages.some((p) => p.rows.some((r) => r.isDirty()))
      || (!!this.summary && this.summary.notes.value !== this.summary.headerInitial);
  }

  hasUnsavedWork() { return this.hasUnsavedModel() || this.hasPendingEdits(); }

  currentName() {
    const scn = this.cf?.find("SCN");
    return scn && scn.values.length > 1 ? scn.values[1] : "";
  }

  suggestedName() {
    const n = this.currentName();
    return n ? `${n}.txt` : (this.fileName || "config.txt");
  }

  setStatus(msg, cls = "") {
    this.statusEl.textContent = msg;
    this.statusEl.className = `status ${cls}`;
  }

  updateChrome() {
    const name = this.currentName() || this.fileName;
    document.title = name ? `${name} - ${APP.APP_NAME}` : `${APP.APP_NAME} ${APP.VERSION}`;
    document.getElementById("doc-name").textContent = name || "";
    const unsaved = this.hasUnsavedWork();
    if (this.cf && this.summary) this.highlightChanges();
    this.saveBtn.disabled = this.saveAsBtn.disabled = !this.cf || !!this.saving;
    this.sendBtn.disabled = !this.cf || !this.tmap;
    this.saveBtn.classList.toggle("attention", unsaved);
    document.getElementById("unsaved-dot").hidden = !unsaved;
  }

  // -- open ------------------------------------------------------------------

  async confirmDiscard() {
    if (!this.hasUnsavedWork()) return true;
    return confirmDialog("Discard changes?",
      "This config has edits that haven't been saved. Opening another file discards them.", "Discard", { danger: true });
  }

  async openPicker() {
    if (!(await this.confirmDiscard())) return;
    if (FSA_OPEN) {
      try {
        const [handle] = await window.showOpenFilePicker({ types: PICKER_TYPES, excludeAcceptAllOption: false });
        await this.openFile(await handle.getFile(), handle);
      } catch (e) {
        if (e.name !== "AbortError") this.setStatus(`Open failed: ${e.message}`, "err");
      }
    } else {
      this.fileInput.click();
    }
  }

  async openFile(file, handle) {
    let text;
    try {
      const buf = await file.arrayBuffer();
      // fatal: refuse non-UTF-8 like Python does; ignoreBOM: keep a BOM so it
      // is written back byte-for-byte.
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buf);
    } catch {
      await alertDialog("Can't read file", `${file.name} is not a UTF-8 text file.`);
      return;
    }
    this.load(text, file.name, handle);
  }

  async openSample() {
    if (!(await this.confirmDiscard())) return;
    for (const url of ["samples/ALT_APS160v14.txt"]) {
      try {
        const r = await fetch(url, { cache: "no-cache" });
        if (!r.ok) continue;
        const buf = await r.arrayBuffer();
        this.load(new TextDecoder("utf-8", { ignoreBOM: true }).decode(buf), "ALT_APS160v14.txt", null);
        this.setStatus("Loaded the bundled sample. Saving creates a new file - it never changes the sample.");
        return;
      } catch { /* try next */ }
    }
    this.setStatus("Couldn't load the sample file.", "err");
  }

  backup() {
    this.download(this.original.data, "original-" + this.original.name);
  }

  load(text, fileName, handle, source = null) {
    let cf;
    try { cf = wc.parseText(text); }
    catch (e) { alertDialog("Parse error", e.message); return; }
    this.original = source ?? { data: text, name: fileName };
    this.newImport = !!source;
    this.baseline = wc.parseText(text);
    this.savedNotes = cf.headerComments().join("\n");
    this.lastText = text;
    this.cf = cf;
    this.fileName = fileName;
    this.handle = handle;
    this.headerUnsaved = false;
    this.appTemplate = null;
    this.buildPages();
    this.updateChrome();
    const known = cf.commands.filter((c) => this.schemaMap[c.code]).length;
    this.setStatus(`Loaded ${fileName}: ${cf.commands.length} command lines (${known} known), system voltage x${wc.pyG(cf.svMultiplier)}.`);
    if (!cf.commands.length) {
      alertDialog("No commands found", `${fileName} has no $XXX: command lines. Is this a WS500 config file?`);
    }
  }

  setupDragDrop() {
    const body = document.body;
    let depth = 0;
    body.addEventListener("dragenter", (e) => { if (e.dataTransfer?.types.includes("Files")) { depth++; body.classList.add("dragging"); } });
    body.addEventListener("dragleave", () => { if (--depth <= 0) { depth = 0; body.classList.remove("dragging"); } });
    body.addEventListener("dragover", (e) => { if (e.dataTransfer?.types.includes("Files")) e.preventDefault(); });
    body.addEventListener("drop", async (e) => {
      e.preventDefault();
      depth = 0;
      body.classList.remove("dragging");
      const item = [...(e.dataTransfer?.items ?? [])].find((i) => i.kind === "file");
      if (!item) return;
      // Start getAsFileSystemHandle before any await - the item list expires.
      const handlePromise = item.getAsFileSystemHandle ? item.getAsFileSystemHandle().catch(() => null) : Promise.resolve(null);
      const file = item.getAsFile();
      if (!(await this.confirmDiscard())) return;
      const handle = await handlePromise;
      await this.openFile(file, handle && handle.kind === "file" ? handle : null);
    });
  }

  // -- import / send (files and text only - nothing here opens a port) -------

  pickFile(accept) {
    return new Promise((resolve) => {
      const input = h("input", { type: "file", accept, hidden: true });
      const done = (f) => { input.remove(); resolve(f); };
      input.addEventListener("change", () => done(input.files[0] ?? null));
      input.addEventListener("cancel", () => done(null));
      document.body.append(input);
      input.click();
    });
  }

  /** Lenient UTF-8 (odd bytes become U+FFFD): terminal logs are not always clean. */
  async readTextFile(file) {
    return new TextDecoder("utf-8").decode(await file.arrayBuffer());
  }

  pendingNote() {
    return this.hasPendingEdits()
      ? "Some pages have edits that are not applied yet. This uses the applied values only - click Apply on those pages first if you want them included."
      : null;
  }

  async openImportMenu() {
    const choice = await showDialog({
      title: "Import",
      body: h("div", { class: "modal-body" },
        h("p", {}, h("b", { text: "Regulator readout: " }),
          "the PuTTY (or terminal app) log of $RAS:@, $RCP:7@ and $RCP:8@. Turns what the regulator holds into a config file."),
        h("p", {}, h("b", { text: "Wakespeed app file: " }),
          "a configuration shared from the Wakespeed app (.json)."),
        h("p", { class: "muted small" }, "Both open as a new, unsaved config. Nothing is sent anywhere. Step-by-step: ",
          h("a", { href: USER_GUIDE_URL, target: "_blank", rel: "noopener", text: "user guide" }), ".")),
      buttons: [
        { label: "How to read a regulator", value: "help" },
        { label: "Cancel", value: null, cancel: true },
        { label: "Wakespeed app file", value: "app" },
        { label: "Regulator readout", value: "readout", primary: true },
      ],
    });
    if (choice === "help") return this.showReadHelp();
    if (choice) return this.importFrom(choice);
  }

  async importFrom(kind) {
    if (!this.tmap || !(await this.confirmDiscard())) return;
    const isApp = kind === "app";
    const file = await this.pickFile(isApp ? ".json,application/json" : ".log,.txt,text/plain");
    if (!file) return;
    let res, source, data = null;
    try {
      source = await file.arrayBuffer();
      const text = new TextDecoder("utf-8").decode(source);
      if (isApp) {
        data = JSON.parse(text);
        res = wt.appJsonToConfig(data, this.schema, this.tmap, file.name);
      } else {
        res = wt.readoutToConfig(text, this.schema, this.tmap, file.name);
      }
    } catch (e) {
      await alertDialog("Import failed", `Could not read ${file.name}${isApp ? " as a Wakespeed app file" : ""}. ${e.message}`);
      return;
    }
    const built = wc.parseText(res.text);
    const count = (lvl) => res.notes.filter((n) => n.level === lvl).length;
    const report = res.report();
    const ok = await textDialog({
      title: isApp ? "Import Wakespeed app file" : "Import regulator readout",
      intro: [
        `${file.name}: ${built.commands.length} command lines built. ${count("error")} problem(s) that stopped values ` +
        `being used, ${count("warn")} thing(s) to check.`,
        "The new config opens unsaved. Check it, then Save / Download it.",
      ],
      text: report,
      tools: [{ label: "Copy report", onClick: async () => ((await copyText(report)) ? "Copied." : "Copy failed - select the text instead.") }],
      buttons: [
        { label: "Cancel", value: false, cancel: true },
        { label: "Open in editor", value: true, primary: true },
      ],
    });
    if (!ok) return;
    if (!built.commands.length) {
      await alertDialog("Nothing to open", "No command lines could be built from that file.");
      return;
    }
    const base = built.find("SCN")?.values[1] || file.name.replace(/\.[^.]+$/, "");
    this.load(res.text, `${base}.txt`, null, { data: source, name: file.name });
    this.headerUnsaved = true;          // a new document: nothing on disk yet
    if (isApp && data.configuration?.system && typeof data.configuration.system === "object")
      delete data.configuration.system.DEVICE_PSWD;
    this.appTemplate = isApp ? data : null;
    this.updateChrome();
    this.setStatus(`Imported from ${file.name} - not saved yet.`, "warn");
  }

  async checkDocument(transfer = false) {
    const findings = checkConfig(this.cf, this.schema, this.tmap);
    for (const page of this.pages) {
      if (page.rows.some(r => r.isDirty()))
        findings.push({ cmd: page.cmd, message: "Apply or revert pending edits.", level: "error" });
    }
    if (this.summary.notes.value !== this.summary.headerInitial)
      findings.push({ message: "Apply pending header notes.", level: "error" });
    const blocked = findings.some(f => f.level === "error");
    const lock = findings.some(f => f.level === "lock");
    const password = findings.some(f => f.level === "password");
    if (transfer && !findings.length) return true;
    const review = findings.length ? "Review the findings below." : "No issues found in the applied configuration.";
    const items = findings.map(({ cmd, message, level }) => {
      const nav = cmd && this.navItems.find(i => i.page?.cmd === cmd);
      const label = cmd ? cmdId(cmd) + " (line " + (cmd.lineIndex + 1) + ")" : "Summary";
      const link = h("button", { class: "btn", text: label, onclick: () => {
        this.showPage(nav?.key ?? (cmd ? "preview" : "summary"));
        link.closest("dialog").close();
      } });
      return h("p", { class: level === "warn" ? "warn" : "err" }, link, " " + message);
    });
    const buttons = [{ label: "Close", value: false, cancel: true }];
    const label = lock && password ? "Accept lockout and include password"
      : lock ? "I accept the lockout" : password ? "Include password" : "Continue";
    if (transfer && !blocked) buttons.push({ label, value: true, danger: lock || password });
    return showDialog({ title: blocked ? "Resolve before sending" : "Configuration check",
      body: h("div", { class: "modal-body" }, h("p", { text: review }), ...items,
        h("p", { text: "Check voltage and limits against your installation. This check cannot verify hardware compatibility." })),
      buttons });
  }

  async openSendMenu() {
    if (!this.cf || !this.tmap || !await this.checkDocument(true)) return;
    const choice = await showDialog({
      title: "Send to a regulator",
      body: h("div", { class: "modal-body" },
        h("p", { text: "This page never talks to the regulator. Pick how you will send the config:" }),
        h("p", {}, h("b", { text: "PuTTY / terminal: " }),
          "step-by-step instructions and the exact lines to paste. Works over USB for both the Standard WS500 and the WS500 Pro (PC, Mac, Android)."),
        h("p", {}, h("b", { text: "Wakespeed app (experimental): " }),
          "a .json file to share to the Wakespeed app, which sends it over Bluetooth (WS500 Pro) or USB OTG (Android).")),
      buttons: [
        { label: "Cancel", value: null, cancel: true },
        { label: "Wakespeed app file", value: "app" },
        { label: "PuTTY instructions", value: "putty", primary: true },
      ],
    });
    if (choice === "putty") return this.showSendInstructions();
    if (choice === "app") return this.exportAppJson();
  }

  async showSendInstructions() {
    const name = this.currentName() || this.fileName.replace(/\.[^.]+$/, "") || "config";
    const text = wt.sendInstructions(this.cf, this.schema, this.tmap, name);
    const lines = wt.pasteBlock(this.cf, this.schema);
    const copied = (ok) => (ok ? "Copied." : "Copy failed - select the text instead.");
    await textDialog({
      title: "Send to a WS500 - instructions",
      intro: [this.pendingNote(),
        "Follow these steps in PuTTY or a terminal app. “Copy lines” copies just the command lines, with $RBT:@ last."].filter(Boolean),
      text,
      tools: [
        { label: "Copy lines", onClick: async () => copied(await copyText(lines)) },
        { label: "Copy all", onClick: async () => copied(await copyText(text)) },
        { label: "Download .txt", onClick: () => { this.download(text, `${name}-send-instructions.txt`); return "Downloaded."; } },
      ],
      buttons: [{ label: "Close", value: true, primary: true, cancel: true }],
    });
  }

  async exportAppJson() {
    let template = this.appTemplate;
    if (!template) {
      const choice = await showDialog({
        title: "Export Wakespeed app file",
        body: h("div", { class: "modal-body" },
          h("p", { text: "Start from an existing Wakespeed app file? Its battery / alternator / BMS choices, DC-DC settings and notes are kept, and this config's values are written over the settings this editor manages." }),
          h("p", { class: "muted small", text: "Experimental: the mapping has not yet been checked against a file made by the app." })),
        buttons: [
          { label: "Cancel", value: null, cancel: true },
          { label: "Start from an app file", value: "template" },
          { label: "New file", value: "new", primary: true },
        ],
      });
      if (!choice) return;
      if (choice === "template") {
        const f = await this.pickFile(".json,application/json");
        if (!f) return;
        try {
          template = JSON.parse(await this.readTextFile(f));
          if (!template || typeof template !== "object" || Array.isArray(template)) throw new Error("not a JSON object");
        } catch (e) {
          await alertDialog("Export", `Could not read ${f.name}: ${e.message}`);
          return;
        }
      }
    }
    let data, notes;
    try {
      [data, notes] = wt.configToAppJson(this.cf, this.schema, this.tmap, template);
    } catch (e) {
      return alertDialog("Export failed", e.message);
    }
    const report = notes.map((n) => n.render()).join("\n") + "\n\n" + wt.fillTemplate(this.tmap.instructions.app_export, {});
    const ok = await textDialog({
      title: "Export Wakespeed app file",
      intro: [this.pendingNote(), "Read the notes, then download the .json file."].filter(Boolean),
      text: report,
      buttons: [
        { label: "Cancel", value: false, cancel: true },
        { label: "Download .json", value: true, primary: true },
      ],
    });
    if (!ok) return;
    const name = `${this.currentName() || "config"}.json`;
    this.download(wt.dumpAppJson(data), name);
    this.setStatus(`Downloaded ${name}.`, "ok");
  }

  async showReadHelp() {
    if (!this.tmap) return;
    const text = wt.readInstructions(this.tmap);
    const lines = wt.READ_ONLY_COMMANDS.join("\n");
    await textDialog({
      title: "How to read the config from a WS500",
      text,
      tools: [
        { label: "Copy the 3 commands", onClick: async () => ((await copyText(lines)) ? "Copied." : "Copy failed.") },
        { label: "Download .txt", onClick: () => { this.download(text, "ws500-how-to-read.txt"); return "Downloaded."; } },
      ],
      buttons: [
        { label: "Using the Wakespeed app", value: "app" },
        { label: "Close", value: null, primary: true, cancel: true },
      ],
    }).then((v) => (v === "app" ? this.showAppHelp() : null));
  }

  showAppHelp() {
    if (!this.tmap) return null;
    const ins = this.tmap.instructions;
    return textDialog({
      title: "Using the Wakespeed app",
      text: wt.fillTemplate(ins.app_import, {}) + "\n\n\n" + wt.fillTemplate(ins.app_export, {}),
      buttons: [{ label: "Close", value: true, primary: true, cancel: true }],
    });
  }

  /** Generic sending help, for when no config is open yet. */
  showSendHelp() {
    if (this.cf) return this.showSendInstructions();
    return alertDialog("How to send a config", h("div", { class: "modal-body" },
      h("p", { text: "Open (or import) the config first. Then Send > PuTTY instructions gives the exact lines to paste for that file, in a safe order, with warnings for anything risky." }),
      h("p", { text: "In short: read the current config off the regulator first, paste one line at a time and wait for AOK; after each, stop on NAK;, and finish with $RBT:@ to restart the regulator." }),
      h("p", {}, "Step-by-step: ", h("a", { href: USER_GUIDE_URL, target: "_blank", rel: "noopener", text: "user guide" }), ".")));
  }

  async showHelp() {
    const choice = await showDialog({
      title: "Help",
      body: h("div", { class: "modal-body" },
        h("p", { text: "This editor works with config files. It never connects to the regulator: you read and send with PuTTY (any WS500, from a PC, Mac or Android) or with the Wakespeed app (WS500 Pro over Bluetooth, or Android over USB)." }),
        h("p", {}, "Step-by-step for every route: ",
          h("a", { href: USER_GUIDE_URL, target: "_blank", rel: "noopener", text: "user guide" }), "."),
        h("p", { class: "muted small", text: "If a button does nothing after the site was updated, reload with Ctrl+F5 (Mac: Cmd+Shift+R)." })),
      buttons: [
        { label: "About", value: "about" },
        { label: "Wakespeed app", value: "app", disabled: !this.tmap },
        { label: "How to send", value: "send" },
        { label: "How to read a regulator", value: "read", primary: true },
        { label: "Close", value: null, cancel: true },
      ],
    });
    if (choice === "read") return this.showReadHelp();
    if (choice === "send") return this.showSendHelp();
    if (choice === "app") return this.showAppHelp();
    if (choice === "about") return this.showAbout();
  }

  // -- save ------------------------------------------------------------------

  highlightChanges() {
    for (const page of this.pages) {
      const saved = this.baseline.commands[this.cf.commands.indexOf(page.cmd)];
      page.rows.forEach((row, i) => {
        const changed = row.isDirty() || (page.cmd.values[i] ?? "") !== (saved.values[i] ?? "");
        row.el.classList.toggle("modified", changed);
        const label = row.spec.name + (changed ? " · Modified" : "");
        if (row.nameEl.textContent !== label) row.nameEl.textContent = label;
      });
    }
    const summary = this.summary;
    summary.nameInput.classList.toggle("modified", this.currentName() !== (this.baseline.find("SCN")?.values[1] ?? ""));
    summary.notes.classList.toggle("modified", summary.notes.value !== this.savedNotes);
  }

  async preparePending() {
    const commits = [];
    for (const page of this.pages) {
      if (!page.rows.some(r => r.isDirty())) continue;
      const commit = await page.prepare();
      if (!commit) {
        this.showPage(this.navItems.find(i => i.page === page).key);
        return false;
      }
      commits.push({ page, commit });
    }
    return commits;
  }

  async save({ saveAs = false, page = null, commit = null } = {}) {
    if (!this.cf) return false;
    if (this.saving) {
      this.setStatus("Save in progress. Save newer edits again when it finishes.", "warn");
      return false;
    }
    this.saving = true;
    this.updateChrome();
    try {
      let commits = commit ? [{ page, commit }] : [];
      let notes = page === this.summary;
      if (!page && this.hasPendingEdits()) {
        const action = await showDialog({
          title: "Include pending edits?",
          body: "Applied changes only leaves pending edits in the editor, outside the file.",
          buttons: [
            { label: "Cancel", value: null, cancel: true },
            { label: "Applied changes only", value: "applied" },
            { label: "Apply all and save", value: "all", primary: true },
          ],
        });
        if (!action) return false;
        if (action === "all") {
          commits = await this.preparePending();
          if (!commits) return false;
          notes = true;
        }
      }
      // Stage the exact output separately so cancelling review leaves Revert available.
      const current = this.cf;
      const draft = wc.parseText(wc.renderFile(current));
      for (const item of commits) item.commit(draft.commands[current.commands.indexOf(item.page.cmd)]);
      if (notes) this.summary.commitNotes(draft);
      const text = wc.renderForSave(draft);
      const excluded = (!notes && this.summary.notes.value !== this.summary.headerInitial) ||
        this.pages.some(p => !commits.some(item => item.page === p) && p.rows.some(r => r.isDirty()));
      const action = !FSA_SAVE ? "Download" : this.handle && !saveAs ? "Save" : "Save as";
      if ((text !== this.lastText || this.newImport || excluded) &&
          !await review(this, text, action, excluded)) return false;
      if (current !== this.cf) return false;
      for (const item of commits) item.commit();
      if (notes) this.summary.commitNotes();
      if (commits.length || notes) this.syncEditors();
      if (wc.renderForSave(current) !== text) {
        this.setStatus("Configuration changed during review. Review again before saving.", "warn");
        return false;
      }
      return await this.writeDocument(saveAs);
    } finally {
      this.saving = false;
      this.updateChrome();
    }
  }

  async writeDocument(saveAs) {
    const snapshot = this.cf;
    const text = wc.renderForSave(snapshot);
    try {
      if (this.handle && !saveAs) {
        await this.writeHandle(this.handle, text);
      } else if (FSA_SAVE) {
        const handle = await window.showSaveFilePicker({ suggestedName: this.suggestedName(), types: PICKER_TYPES });
        await this.writeHandle(handle, text);
        if (snapshot !== this.cf) return false;
        this.handle = handle;
        this.fileName = handle.name;
      } else {
        this.download(text, this.suggestedName());
        this.fileName = this.suggestedName();
      }
    } catch (e) {
      if (e.name === "AbortError") { this.setStatus("Save cancelled - changes are applied but not saved yet.", "warn"); }
      else { this.setStatus(`Save failed: ${e.message}`, "err"); await alertDialog("Save failed", e.message); }
      this.updateChrome();
      return false;
    }
    if (snapshot !== this.cf) return false;
    this.lastText = text;
    this.baseline = wc.parseText(text);
    this.newImport = false;
    if (text !== wc.renderForSave(snapshot)) {
      this.summary.setFile();
      this.setStatus("Earlier version saved. Newer changes still need saving.", "warn");
      return false;
    }
    wc.markSaved(snapshot);
    this.savedNotes = this.summary.headerInitial;
    this.headerUnsaved = false;
    for (const p of this.pages) p.renderRaw();
    this.summary?.setFile();
    this.summary?.refresh();
    this.preview?.refresh();
    this.updateChrome();
    const where = this.handle ? `Saved to ${this.fileName}` : `Download requested for ${this.fileName}`;
    if (this.hasPendingEdits()) this.setStatus(where + ". Pending edits were excluded.", "warn");
    else this.setStatus(`${where} at ${new Date().toLocaleTimeString()}.`, "ok");
    return true;
  }

  async writeHandle(handle, text) {
    if (handle.queryPermission && (await handle.queryPermission({ mode: "readwrite" })) !== "granted") {
      if ((await handle.requestPermission({ mode: "readwrite" })) !== "granted") {
        throw Object.assign(new Error("Permission to write the file was not granted."), { name: "NotAllowedError" });
      }
    }
    const w = await handle.createWritable();
    await w.write(new Blob([text], { type: "text/plain" }));
    await w.close();
  }

  download(text, name) {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const a = h("a", { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  async applyPage(page, commit = null) {
    if (FSA_SAVE) return this.save({ page, commit });
    if (commit) commit();
    else this.summary.commitNotes();
    this.syncEditors();
    this.setStatus("Applied. Click Download to review and save the file.", "warn");
  }

  syncEditors() {
    const sv = this.cf.svMultiplier;
    for (const page of this.pages) {
      for (const row of page.rows) {
        if (row.spec.scale !== "V" || row.sv === sv) continue;
        row.sv = sv;
        row.rangeEl.textContent = row.rangeText();
        row.defaultEl.textContent = row.defaultText();
        row.resetTo(row.sourceValue);
      }
      page.renderRaw();
    }
    this.summary.setNameSilent(this.currentName());
    this.summary.refresh();
    this.preview.refresh();
    this.onAnyRowChanged();
  }

  onSummaryNameEdited(name) {
    const scn = this.cf?.find("SCN");
    if (!scn) return;
    while (scn.values.length < 3) scn.values.push(scn.values.length ? "" : "1");
    scn.values[1] = name;
    scn.dirty = true;
    const page = this.pages.find((p) => p.cmd === scn);
    page?.rowByName.get("Reg Name")?.resetTo(name);
    this.refreshAll();
    this.updateChrome();
  }

  // -- cross-page plumbing --------------------------------------------------

  globalLookup(cmdCode, fieldName) {
    const page = this.pages.find((p) => p.cmd.code === cmdCode);
    if (page) {
      const row = page.rowByName.get(fieldName);
      return row ? [row.value()[0], row.spec] : [null, null];
    }
    const cmd = this.cf?.find(cmdCode);
    const spec = cmd ? this.schemaMap[cmdCode] : null;
    if (cmd && spec) {
      const i = spec.fields.findIndex((f) => f.name === fieldName);
      if (i >= 0) return [i < cmd.values.length ? cmd.values[i] : wc.defaultStr(spec.fields[i]), spec.fields[i]];
    }
    return [null, null];
  }

  refreshAll() { for (const p of this.pages) p.refresh(); }

  onAnyRowChanged() {
    this.refreshAll();
    this.markNavDirty();
    this.updateChrome();
  }

  markNavDirty() {
    for (const item of this.navItems) {
      if (!item.page) continue;
      item.el.classList.toggle("dirty", item.page.rows.some((r) => r.isDirty()));
    }
  }

  // -- pages / nav ------------------------------------------------------------

  renderWelcome() {
    const openBtn = h("button", { class: "btn primary big", onclick: () => this.openPicker(), text: "Open a config file" });
    const sampleBtn = h("button", { class: "btn big", onclick: () => this.openSample(), text: "Try the sample config" });
    this.main.replaceChildren(h("section", { class: "welcome" },
      h("h1", { text: "Edit a WS500 config" }),
      h("p", { class: "lead", text: "View and edit Wakespeed WS500 / WS500-Pro configuration .txt files, field by field, with valid ranges, defaults and dependency checks." }),
      h("div", { class: "welcome-actions" }, openBtn, sampleBtn),
      h("p", { class: "drop-hint muted", text: "or drop a .txt file anywhere on this page" }),
      this.tmap ? h("section", { class: "get-config" },
        h("h2", { text: "No config file yet?" }),
        h("p", { class: "muted", text: "Read one from your regulator with PuTTY, or bring one over from the Wakespeed app. Sending works the same way, in reverse, from the Send button." }),
        h("div", { class: "welcome-actions" },
          h("button", { class: "btn", onclick: () => this.importFrom("readout"), text: "Import a PuTTY readout" }),
          h("button", { class: "btn", onclick: () => this.importFrom("app"), text: "Import a Wakespeed app file" }),
          h("button", { class: "btn ghost", onclick: () => this.showReadHelp(), text: "How to read a regulator" })),
        h("p", { class: "muted small" }, "Step-by-step for PuTTY and the Wakespeed app, both directions: ",
          h("a", { href: USER_GUIDE_URL, target: "_blank", rel: "noopener", text: "user guide" }), ".")) : null,
      h("ul", { class: "points" },
        h("li", {}, h("b", { text: "Private. " }), "Your file is read and written by your browser. Nothing is uploaded."),
        h("li", {}, h("b", { text: "Round-trip safe. " }), "Comments, blank lines, line endings and untouched values are kept exactly as they were."),
        h("li", {}, h("b", { text: "Saving. " }), FSA_SAVE
          ? "In this browser, Apply saves straight back to the file you opened."
          : "In this browser, Apply keeps your changes and Download saves the file. (Chrome and Edge can save in place.)")),
      h("p", { class: "muted small", html: `Schema targets the ${escapeHtml(APP.GUIDE_TITLE)} v${APP.GUIDE_VERSION}. Treat the app as advisory if your firmware differs.` }),
      h("div", { class: "legal-box" }, ...legalNotice())));
    this.nav.replaceChildren();
    this.navSelect.replaceChildren();
    document.getElementById("sidebar").hidden = true;
  }

  buildPages() {
    const cf = this.cf;
    const sv = cf.svMultiplier;
    this.pages = [];
    this.navItems = [];
    this.nav.replaceChildren();
    this.navSelect.replaceChildren();
    const container = h("div", { class: "pages" });

    const addNav = (key, label, page, el, group) => {
      const btn = h("button", { class: "nav-item", "data-key": key, title: label, onclick: () => this.showPage(key), text: label.replace("Charge Profile - ", "") });
      this.nav.append(btn);
      (group ?? this.navSelect).append(h("option", { value: key, text: label }));
      this.navItems.push({ key, el: btn, page, pageEl: el });
      container.append(el);
    };
    const addHeader = (title) => {
      this.nav.append(h("div", { class: "nav-group", text: title }));
      const og = h("optgroup", { label: title });
      this.navSelect.append(og);
      return og;
    };

    this.summary = new SummaryPage(this);
    addNav("summary", "Summary", null, this.summary.el);

    const byCode = new Map();
    for (const c of cf.commands) {
      if (!byCode.has(c.code)) byCode.set(c.code, []);
      byCode.get(c.code).push(c);
    }
    const placed = new Set(wc.HIDDEN_CODES);
    const addGroup = (title, codes) => {
      const present = codes.filter((c) => byCode.has(c));
      if (!present.length) return;
      const og = addHeader(title);
      for (const code of present) {
        for (const c of byCode.get(code)) {
          const spec = this.schemaMap[c.code] ?? { code: c.code, title: c.code, summary: "(not in schema)", fields: [] };
          const page = new CommandPage(this, c, spec, sv);
          this.pages.push(page);
          const duplicate = byCode.get(code).filter(other => other.profile === c.profile).length > 1;
          const id = duplicate ? cmdId(c) + " #" + (byCode.get(code).indexOf(c) + 1) : cmdId(c);
          addNav(id, (id + "  " + (spec.title ?? "")).trim(), page, page.el, og);
        }
        placed.add(code);
      }
    };
    for (const [title, codes] of wc.SIDEBAR_GROUPS) addGroup(title, codes);
    const leftover = [...byCode.keys()].filter((c) => !placed.has(c));
    if (leftover.length) addGroup("Other", leftover);

    this.nav.append(h("div", { class: "nav-group", text: "" }));
    this.preview = new PreviewPage(this);
    addNav("preview", "File Preview", null, this.preview.el);

    // Every page exists now, so cross-command rules can see live values.
    this.refreshAll();
    this.preview.refresh();
    this.summary.refresh();
    this.main.replaceChildren(container);
    document.getElementById("sidebar").hidden = false;
    this.showPage("summary");
  }

  stepSection(delta) {
    const target = this.navItems[this.navSelect.selectedIndex + delta];
    if (!target) return;
    // Keep the arrows in reach without bringing the file toolbar back into view.
    this.showPage(target.key, this.main.parentElement.offsetTop);
  }

  showPage(key, top = 0) {
    for (const item of this.navItems) {
      const on = item.key === key;
      item.pageEl.hidden = !on;
      item.el.classList.toggle("active", on);
      if (on) item.el.setAttribute("aria-current", "page"); else item.el.removeAttribute("aria-current");
    }
    this.navSelect.value = key;
    this.prevSection.disabled = this.navSelect.selectedIndex <= 0;
    this.nextSection.disabled = this.navSelect.selectedIndex >= this.navItems.length - 1;
    if (key === "preview") this.preview.refresh();
    this.main.scrollTop = 0;
    window.scrollTo({ top });
  }

  versions() {
    return "Web " + APP.VERSION + " · Guide " + APP.GUIDE_VERSION +
      " · Schema " + this.schema.revision + " · Transfer map " + (this.tmap?.revision ?? "unavailable");
  }

  showAbout() {
    alertDialog(`About ${APP.APP_NAME}`, h("div", {},
      h("p", {}, h("b", { text: `${APP.APP_NAME} ${APP.VERSION}` }), " (web)"),
      h("p", { text: this.versions() }),
      h("p", { text: "Editor for Wakespeed WS500 / WS500-Pro configuration files." }),
      h("p", {}, h("b", { text: "Targets: " }), `${APP.GUIDE_TITLE} v${APP.GUIDE_VERSION}. `,
        "Schema and field semantics are derived from this guide. If your firmware or guide version differs, treat this app as advisory and cross-check against the Wakespeed docs."),
      ...legalNotice()));
  }

  showDisclaimer() {
    alertDialog("Disclaimer", h("div", {}, ...legalNotice()));
  }
}

// ---------------------------------------------------------------------------
// Legal notice (welcome screen, About and the status-bar Disclaimer link)
// ---------------------------------------------------------------------------

function legalNotice() {
  return [
    h("p", {}, h("b", { text: "Use at your own risk. " }),
      "Wrong regulator settings can overcharge or damage batteries, alternators and wiring, and can cause a fire. " +
      "Check every value against your battery and alternator makers' specifications and the Wakespeed documentation " +
      "before you load a config onto a regulator. You are responsible for the settings you use."),
    h("p", {}, h("b", { text: "No warranty. " }),
      "This software is provided “as is”, without warranty of any kind, and the author is not liable for any " +
      "damage or loss arising from its use, to the extent permitted by law (GPL-3.0, sections 15 and 16)."),
    h("p", {}, h("b", { text: "Not affiliated. " }),
      "This is an independent project, not made, endorsed or supported by Wakespeed or Dragonfly Energy. " +
      "Wakespeed, WS500 and other product names are trademarks of their respective owners and are used only to " +
      "identify compatible files."),
    h("p", {}, h("b", { text: "Interoperability. " }),
      "This editor implements the published ASCII interface. App JSON mappings are inferred. " +
      "The manual and manufacturer software are not included. Third-party materials retain their own terms. ",
      h("a", { href: "NOTICE.txt", target: "_blank", rel: "noopener", text: "Technical sources and project notices" }), "."),
    h("p", {}, "© 2026 NFBR. ",
      h("a", { href: "https://nfbr.net/about/", target: "_blank", rel: "noopener", text: "An NFBR Project" }),
      ". Free software under the ",
      h("a", { href: "LICENSE.txt", target: "_blank", rel: "noopener", text: "GNU GPL v3 or later" }),
      ". ",
      h("a", { href: "ws500-source.zip", download: "ws500-source.zip", text: "Download matching web source (ZIP)" }),
      "."),
  ];
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

async function loadJson(name) {
  const r = await fetch(name, { cache: "no-cache" });
  if (!r.ok) throw new Error(`${name} not found`);
  const bytes = await r.arrayBuffer();
  const data = JSON.parse(new TextDecoder().decode(bytes));
  // The bundled JSON files have no independent release numbers.
  data.revision = data._meta?.guide ?? "unversioned";
  if (globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    data.revision = Array.from(new Uint8Array(digest, 0, 6), b => b.toString(16).padStart(2, "0")).join("");
  }
  return data;
}

async function boot() {
  const [schema, tmap] = await Promise.all([
    loadJson("ws_schema.json"),
    // Import / Send need the map; editing does not, so start without it.
    loadJson("ws_transfer_map.json").catch((e) => { console.warn(e); return null; }),
  ]);
  return new App(schema, tmap);
}

document.getElementById("app-version").textContent = `v${APP.VERSION}`;
boot().then(
  (app) => { window.ws500 = app; },
  (e) => {
    document.getElementById("main").replaceChildren(
      h("section", { class: "welcome" }, h("h1", { text: "Couldn't start" }), h("p", { class: "err", text: e.message })));
  });
