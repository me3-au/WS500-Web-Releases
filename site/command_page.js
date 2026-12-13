// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Paul (nfbr.net)
import * as wc from "./ws_config.js";
import { APP } from "./version.js";
import { h, escapeHtml, cmdId, alertDialog, confirmDialog } from "./ui.js";
import { FieldRow } from "./field_row.js";
import { limitIssue } from "./checks.js";

// ---------------------------------------------------------------------------
// CommandPage
// ---------------------------------------------------------------------------

export class CommandPage {
  constructor(app, cmd, spec, sv) {
    this.app = app;
    this.cmd = cmd;
    this.spec = spec;
    this.rows = [];
    this.rowByName = new Map();

    const fields = spec.fields ?? [];
    const list = h("div", { class: "rows" },
      h("div", { class: "row head", "aria-hidden": "true" },
        ...["Field", "Current", "New", "Valid range", "Default", "Notes"].map((t) => h("div", { class: "cell", text: t }))));

    fields.forEach((fspec, i) => {
      const fv = i < cmd.values.length ? cmd.values[i] : wc.defaultStr(fspec);
      const row = new FieldRow(fspec, fv, sv, () => app.onAnyRowChanged());
      this.rows.push(row);
      this.rowByName.set(fspec.name, row);
      list.append(row.el);
    });

    this.rpmBuckets = this.rows.filter(row => row.spec.rpm_bucket);
    if (this.rpmBuckets.length) {
      this.rpmRow = this.rowByName.get(this.rpmBuckets[0].spec.rpm_bucket.field);
      this.rpmRanges = h("div", { class: "rpm-ranges", hidden: true, role: "group", "aria-label": "RPM ranges", "aria-live": "polite" });
      this.rpmRow.descEl.before(this.rpmRanges);
    }

    const extra = cmd.values.length - fields.length;
    let extraEl = null;
    if (extra > 0) {
      extraEl = h("div", { class: "extra" },
        h("p", { class: "warn", text: `Note: file has ${extra} additional value(s) not described in the schema (kept on save):` }),
        h("ul", {}, cmd.values.slice(fields.length).map((v, j) => h("li", { class: "mono", text: `[${fields.length + j}] = ${v}` }))));
    }

    this.applyBtn = h("button", { class: "btn primary", disabled: true, onclick: () => this.apply(), text: "Apply to file" });
    this.revertBtn = h("button", { class: "btn", disabled: true, onclick: () => this.revert(), text: "Revert" });
    this.rawEl = h("p", { class: "raw mono dim" });
    this.renderRaw();

    // Link to the command's page in the manufacturer's guide PDF.
    const guide = wc.guideLink(app.schema, spec);
    const guideEl = guide && h("a", {
      class: "guide-link", href: guide[0], target: "_blank", rel: "noopener",
      title: `Open the ${APP.GUIDE_TITLE} v${APP.GUIDE_VERSION} at page ${guide[1]} (Safari opens page 1)`,
      text: `Guide p.${guide[1]} ↗`,
    });

    this.el = h("section", { class: "page", "data-page": cmdId(cmd) },
      h("header", { class: "page-head" },
        h("div", { class: "page-title" },
          h("h1", {}, h("span", { class: "mono", text: cmdId(cmd) }), ` ${spec.title ?? cmd.code}`),
          guideEl),
        spec.summary ? h("p", { class: "muted", text: spec.summary }) : null,
        this.rawEl),
      list,
      extraEl,
      h("footer", { class: "page-foot" }, this.revertBtn, this.applyBtn));
  }

  renderRaw() {
    const raw = this.cmd.dirty ? this.cmd.render() : wc.pyStrip(this.cmd.rawOriginal);
    this.rawEl.textContent = this.cmd.code === "SCN" && this.cmd.values[2]
      ? "Raw line hidden because it contains a password." : "Raw line: " + raw;
  }

  lookup(cmdCode, fieldName) {
    if (cmdCode === this.cmd.code) {
      const row = this.rowByName.get(fieldName);
      return row ? [row.value()[0], row.spec] : [null, null];
    }
    return this.app.globalLookup(cmdCode, fieldName);
  }

  refresh() {
    this.refreshDependencies();
    this.refreshConstraints();
    this.refreshPrefixes();
    const dirty = this.rows.some((r) => r.isDirty());
    this.applyBtn.disabled = !dirty;
    this.revertBtn.disabled = !(dirty || this.rows.some((r) => r.touched));
  }

  refreshPrefixes() {
    if (this.rpmRow) {
      const [value, valid] = this.rpmRow.value();
      const rpm = valid && Number(value) !== 0 ? value : "";
      if (rpm !== this.lastRpm) {
        this.lastRpm = rpm;
        this.rpmRanges.hidden = !rpm;
        this.rpmRanges.replaceChildren(...this.rpmBuckets.map(({ spec }) =>
          h("div", {}, h("b", { text: spec.name }), " ", wc.rpmBucketRange(rpm, spec.rpm_bucket.index))));
      }
    }
    for (const row of this.rows) {
      let prefix = "";
      const pf = row.spec.prefix_from;
      if (pf) {
        const [val] = this.lookup(pf.command ?? this.cmd.code, pf.field);
        if (val !== null) prefix = pf.map?.[String(val)] ?? "";
      }
      const rb = row.spec.rpm_bucket;
      if (rb) {
        prefix = escapeHtml(wc.rpmBucketPrefix(this.lastRpm, rb.index)) + prefix;
      }
      row.setDescPrefix(prefix);
    }
  }

  refreshConstraints() {
    for (const row of this.rows) {
      const mf = row.spec.max_field;
      if (!mf) continue;
      const ctrl = this.rowByName.get(mf);
      if (!ctrl) continue;
      const rv = wc.pyFloat(row.value()[0]);
      const cv = wc.pyFloat(ctrl.value()[0]);
      if (rv === null || cv === null) { row.setConstraintError(""); continue; }
      row.setConstraintError(limitIssue(row.spec, rv, cv));
    }
  }

  refreshDependencies() {
    for (const row of this.rows) {
      const dep = row.spec.disabled_when;
      if (!dep) continue;
      let res;
      if (dep.all_of) res = this.evalConditions(dep.all_of, "all");
      else if (dep.any_of) res = this.evalConditions(dep.any_of, "any");
      else res = this.evalConditions([dep], "any");
      const [match, reasons, active] = res;
      row.setDisabledByDep(match, reasons.join(" AND "));
      row.setInfoText(!row.spec.rpm_bucket && !match && active.length ? `Active: ${active.join(", ")}` : "");
    }
  }

  evalConditions(conditions, mode) {
    const reasons = [], active = [], per = [];
    for (const cond of conditions) {
      const field = cond.field;
      const [val, spec] = this.lookup(cond.command ?? this.cmd.code, field);
      const check = spec ?? { type: "string" };
      let matched = false;
      if (val !== null) {
        if ("not_values" in cond) matched = !cond.not_values.some((v) => wc.valuesEqual(val, v, check));
        else if ("values" in cond) matched = cond.values.some((v) => wc.valuesEqual(val, v, check));
        else if (["gt", "gte", "lt", "lte"].some((k) => k in cond)) matched = wc.compareNumeric(val, cond);
      }
      per.push(matched);
      const label = cond.active_label ?? field;
      if (matched) reasons.push(`${field}=${val}`);
      else active.push(val !== null ? `${label}=${val}` : label);
    }
    const overall = mode === "all" ? per.length > 0 && per.every(Boolean) : per.some(Boolean);
    return [overall, reasons, active];
  }

  revert() {
    for (const r of this.rows) r.resetTo(r.sourceValue);
    this.app.onAnyRowChanged();
    this.app.setStatus(`${cmdId(this.cmd)}: pending edits discarded.`);
  }

  async apply() {
    const commit = await this.prepare();
    if (!commit) return;
    return this.app.applyPage(this, commit);
  }

  // Staging lets Save validate every page before changing any baseline.
  async prepare() {
    const newValues = [];
    const bad = [];
    let length = this.cmd.values.length;
    for (const r of this.rows) {
      const [v, ok] = r.value();
      if (!ok || !wc.validate(v, r.spec)[0]) bad.push(r.spec.name);
      const index = newValues.length;
      const changed = r.isDirty();
      if (changed) length = Math.max(length, index + 1);
      newValues.push(changed ? v : (this.cmd.values[index] ?? v));
    }
    const byName = new Map(this.rows.map((r, i) => [r.spec.name, newValues[i]]));
    for (const r of this.rows) {
      const mf = r.spec.max_field;
      if (mf && byName.has(mf)) {
        const a = wc.pyFloat(byName.get(r.spec.name)), b = wc.pyFloat(byName.get(mf));
        const issue = limitIssue(r.spec, a, b);
        if (issue) bad.push(r.spec.name + " " + issue);
      }
    }
    if (bad.length) {
      await alertDialog("Validation errors",
        h("div", {}, h("p", { text: "Fix these fields before applying:" }), h("ul", {}, bad.map((b) => h("li", { text: b })))));
      return;
    }
    const pw = this.rows.find((r) => r.isPassword && r.touched);
    if (pw) {
      const newPw = pw.input.value;
      const body = newPw
        ? h("div", {},
          h("p", { text: "You are about to write a password value into the config file." }),
          h("p", { text: "When this file is loaded onto a regulator, the device's password will be set to:" }),
          h("p", { class: "mono big", text: newPw }),
          h("p", { text: "To leave the existing device password unchanged, clear the field instead." }))
        : h("div", {},
          h("p", { text: "You are about to clear the password value in this file." }),
          h("p", { text: `The current file password will be removed. On the device, the existing password will NOT be changed (per the v2.6.1 guide).` }));
      if (!(await confirmDialog("Confirm password change", body, "Write password", { danger: !!newPw }))) return;
    }
    if (this.cmd.values.length > newValues.length) newValues.push(...this.cmd.values.slice(newValues.length));
    if (this.cmd === this.app.cf.find("SCO") && Number(newValues[2]) !== Number(this.cmd.values[2]) &&
        this.app.pages.some(p => p.rows.some(r => r.spec.scale === "V" && r.touched && r.isDirty()))) {
      await alertDialog("Voltage edits pending", "Apply or revert pending voltage edits before changing system voltage.");
      return;
    }
    // Keep the explicit password slot when clearing it.
    if (this.cmd.code === "SCN") length = Math.max(length, 3);
    newValues.length = length;
    return (target = this.cmd) => {
      target.values = newValues;
      target.dirty = true;
      if (target === this.cmd)
        this.rows.forEach((r, i) => r.resetTo(newValues[i] ?? wc.defaultStr(r.spec)));
    };
  }
}
