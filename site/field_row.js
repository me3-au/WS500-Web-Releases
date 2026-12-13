// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Paul (nfbr.net)
import * as wc from "./ws_config.js";
import { h, escapeHtml, guardWheel, nextId } from "./ui.js";

// ---------------------------------------------------------------------------
// FieldRow
// ---------------------------------------------------------------------------

const DIRECTION_CLASS = { Tx: "tx", Rx: "rx", "Rx/Tx": "rxtx", Internal: "internal" };

function directionBadge(direction) {
  const cls = DIRECTION_CLASS[direction];
  return cls ? `<span class="badge ${cls}">[${direction}]</span> ` : "";
}

function resolveKind(spec) {
  if (spec.sensitive === "password") return "password";
  if (spec.as === "text") return "text";
  if (spec.as === "choices" && spec.choices?.length) return "choices";
  if (spec.as === "dropdown" && spec.choices?.length) return "dropdown";
  if (spec.bits?.length) return "bitmask";
  const t = spec.type ?? "string";
  if (t === "int" && spec.min === 0 && spec.max === 1) return "checkbox";
  if (t === "int") return "int";
  if (t === "float") return "float";
  return "string";
}

export class FieldRow {
  constructor(spec, fileValue, sv, onChange) {
    this.spec = spec;
    this.sv = sv;
    this.onChange = onChange;
    this.kind = resolveKind(spec);
    this.isPassword = this.kind === "password";
    this.preserve = !!spec.preserve_when_disabled;
    // Editors stay "clean" until the user interacts, so the literal file
    // value (e.g. '-0.00') is written back untouched.
    this.touched = false;
    this.depDisabled = false;
    this.unknownBits = 0;
    // Notes column state, priority top-down (see renderNote).
    this.noteEdit = "";
    this.noteEditClass = "";
    this.noteConstraint = "";
    this.noteDisabled = "";
    this.noteInfo = "";
    this.descPrefix = "";
    this.sourceValue = fileValue;
    this.fileValue = wc.normalizeFileString(fileValue, spec);

    this.nameEl = h("div", { class: "cell name", text: spec.name });
    this.currentEl = h("div", { class: "cell current", "data-label": "Current" });
    this.editorEl = h("div", { class: "cell editor", "data-label": "New" });
    this.rangeEl = h("div", { class: "cell range muted", "data-label": "Valid range", text: this.rangeText() });
    this.defaultEl = h("div", { class: "cell default muted", "data-label": "Default", text: this.defaultText() });
    this.noteEl = h("div", { class: "cell note", "data-label": "Notes", "aria-live": "polite" });
    this.descBase = directionBadge(spec.direction ?? "") + (spec.name === "SV_Override"
      ? "Apply to refresh all voltage editors. Auto uses a 12 V reference until the system voltage is known."
      : (spec.desc ?? ""));
    this.descEl = h("div", { class: "desc", html: this.descBase });

    this.buildEditor();
    this.el = h("div", { class: "row" },
      this.nameEl, this.currentEl, this.editorEl, this.rangeEl, this.defaultEl, this.noteEl, this.descEl);
    this.renderCurrent();
    this.renderNote();
    this.refreshVFileLabel();
  }

  // -- editors -----------------------------------------------------------

  buildEditor() {
    const spec = this.spec;
    const label = spec.name;
    const fv = this.fileValue;
    const onEdit = () => this.handleEdit();
    switch (this.kind) {
      case "password": {
        this.input = h("input", {
          type: "password", autocomplete: "new-password", "aria-label": label,
          placeholder: "(blank = keep device password)", maxlength: spec.max_len,
          oninput: onEdit,
        });
        this.editorEl.append(this.input);
        break;
      }
      case "checkbox": {
        this.input = h("input", { type: "checkbox", "aria-label": label, onchange: onEdit });
        this.editorEl.append(h("label", { class: "check" }, this.input, h("span", { class: "sr-only", text: label })));
        break;
      }
      case "bitmask": {
        this.bitChecks = [];
        const wrap = h("div", { class: "flow" });
        for (const bit of spec.bits) {
          const v = Number(bit.value);
          const cb = h("input", { type: "checkbox", onchange: onEdit });
          this.bitChecks.push([v, cb]);
          wrap.append(h("label", { class: "check", title: `bit value: ${v}` }, cb, ` ${bit.label}`));
        }
        this.bitValueEl = h("span", { class: "computed" });
        wrap.append(this.bitValueEl);
        this.editorEl.append(wrap);
        break;
      }
      case "choices": {
        this.choiceRadios = [];
        const name = nextId("choice");
        const wrap = h("div", { class: "flow", role: "radiogroup", "aria-label": label });
        const dec = wc.specDecimals(spec);
        for (const c of spec.choices) {
          const cv = Number(c.value);
          const valueStr = spec.type === "int" ? String(Math.trunc(cv)) : wc.pyFixed(cv, dec);
          const rb = h("input", { type: "radio", name, onchange: onEdit });
          this.choiceRadios.push([cv, rb]);
          wrap.append(h("label", { class: "check" }, rb, ` ${c.label} `, h("span", { class: "dim", text: `(${valueStr})` })));
        }
        this.editorEl.append(wrap);
        break;
      }
      case "dropdown": {
        this.input = h("select", { "aria-label": label, onchange: onEdit });
        for (const c of spec.choices) {
          const cv = Math.trunc(Number(c.value));
          this.input.append(h("option", { value: String(cv), text: `${cv} - ${c.label}` }));
        }
        this.editorEl.append(this.input);
        break;
      }
      case "int": {
        this.input = h("input", { type: "number", step: "1", inputmode: spec.min < 0 ? "text" : "numeric", "aria-label": label, oninput: onEdit });
        guardWheel(this.input);
        this.editorEl.append(this.input);
        break;
      }
      case "float": {
        const dec = wc.specDecimals(spec);
        this.input = h("input", {
          type: "number", step: String(10 ** -dec), inputmode: spec.min < 0 ? "text" : "decimal", "aria-label": label,
          oninput: onEdit,
          onchange: () => {   // tidy to the field's precision, as the Qt spinbox does
            const v = wc.pyFloat(this.input.value);
            if (v !== null && Number.isFinite(v)) this.input.value = wc.pyFixed(v, dec);
          },
        });
        guardWheel(this.input);
        this.editorEl.append(this.input);
        if (spec.scale === "V") {
          this.vFileEl = h("span", { class: "vfile dim" });
          this.editorEl.append(this.vFileEl);
        }
        break;
      }
      default: {   // text, string, csv_strings
        this.input = h("input", {
          type: "text", "aria-label": label, spellcheck: "false", autocomplete: "off",
          maxlength: this.kind === "string" ? spec.max_len : undefined, oninput: onEdit,
        });
        this.editorEl.append(this.input);
      }
    }
    this.setEditorValue(fv);
  }

  /** Set the editor to a file-form value (never marks the row touched). */
  setEditorValue(value) {
    const spec = this.spec;
    const def = wc.defaultStr(spec);
    switch (this.kind) {
      case "password":
        this.input.value = "";
        break;
      case "checkbox": {
        const n = wc.pyInt(value) ?? wc.pyInt(def) ?? 0;
        this.input.checked = !!n;
        break;
      }
      case "bitmask": {
        const fi = wc.pyInt(value) ?? wc.pyInt(def) ?? 0;
        let known = 0;
        for (const [v, cb] of this.bitChecks) { known |= v; cb.checked = !!(fi & v); }
        this.unknownBits = fi & ~known;
        this.refreshBitmaskLabel();
        break;
      }
      case "choices": {
        const target = wc.pyFloat(value) ?? wc.pyFloat(def) ?? 0;
        let matched = false;
        for (const [cv, rb] of this.choiceRadios) {
          const hit = !matched && Math.abs(cv - target) < 1e-6;
          rb.checked = hit;
          if (hit) matched = true;
        }
        break;
      }
      case "dropdown": {
        const target = wc.pyInt(value) ?? wc.pyInt(def) ?? 0;
        const key = String(target);
        if (![...this.input.options].some((o) => o.value === key)) {
          this.input.append(h("option", { value: key, text: `(custom: ${target})` }));
        }
        this.input.value = key;
        break;
      }
      case "int": {
        const n = wc.pyInt(value) ?? wc.pyInt(def) ?? 0;
        this.input.value = String(n);
        const lo = this.spec.min ?? -2147483648, hi = this.spec.max ?? 2147483647;
        this.intRange = [Math.min(lo, n), Math.max(hi, n)];
        this.input.min = String(this.intRange[0]);
        this.input.max = String(this.intRange[1]);
        break;
      }
      case "float": {
        const dec = wc.specDecimals(spec);
        let v = wc.pyFloat(value);
        if (v === null || !Number.isFinite(v)) v = wc.pyFloat(def) ?? 0;
        const isV = spec.scale === "V";
        if (isV) v *= this.sv;
        let lo = isV ? (spec.min ?? 0) * this.sv : (spec.min ?? -1e9);
        let hi = isV ? (spec.max ?? 0) * this.sv : (spec.max ?? 1e9);
        lo = Math.min(lo, v); hi = Math.max(hi, v);
        this.floatRange = [lo, hi];
        this.input.min = wc.pyFixed(lo, dec);
        this.input.max = wc.pyFixed(hi, dec);
        this.input.value = wc.pyFixed(v, dec);
        this.refreshVFileLabel();
        break;
      }
      default:
        this.input.value = String(value);
    }
  }

  handleEdit() {
    // Locked rows can't fire events, but a preserve_when_disabled row stays
    // editable on purpose (safety-critical fields) and must record edits.
    if (this.depDisabled && !this.preserve) return;
    this.touched = true;
    this.noteEdit = "";
    if (this.kind === "password") {
      const txt = this.input.value;
      const [ok, msg] = wc.validate(txt, this.spec);
      if (!ok) this.setEditNote(msg, "err");
      else if (txt) this.setEditNote("WILL SET DEVICE PASSWORD", "warn");
      else this.setEditNote("Will clear password slot in file.", "warn");
    } else {
      if (this.kind === "bitmask") this.refreshBitmaskLabel();
      if (this.kind === "float") this.refreshVFileLabel();
      const [, ok, msg] = this.readEditor();
      if (!ok) this.setEditNote(msg, "err");
      else this.setInvalid(false);
    }
    this.renderNote();
    this.onChange();
  }

  setEditNote(msg, cls) {
    this.noteEdit = msg;
    this.noteEditClass = cls;
    this.setInvalid(cls === "err", cls === "warn");
  }

  setInvalid(invalid, warn = false) {
    const target = this.input ?? this.editorEl;
    target.classList.toggle("invalid", invalid);
    target.classList.toggle("warn", warn);
  }

  /** Read the editor: [fileFormValue, ok, message]. */
  readEditor() {
    const spec = this.spec;
    switch (this.kind) {
      case "password": {
        const [ok, msg] = wc.validate(this.input.value, spec);
        return [this.input.value, ok, msg];
      }
      case "checkbox":
        return [this.input.checked ? "1" : "0", true, ""];
      case "bitmask": {
        let val = this.unknownBits;
        for (const [v, cb] of this.bitChecks) if (cb.checked) val |= v;
        return [String(val), true, ""];
      }
      case "choices": {
        const hit = this.choiceRadios.find(([, rb]) => rb.checked);
        return [hit ? wc.formatFileNumber(hit[0], spec) : this.fileValue, true, ""];
      }
      case "dropdown":
        return [String(wc.pyInt(this.input.value)), true, ""];
      case "int": {
        const raw = this.input.value;
        if (wc.pyStrip(raw) === "") return [raw, false, "required"];
        const n = wc.pyInt(raw);
        if (n === null) return [raw, false, "not a whole number"];
        const [lo, hi] = this.intRange;
        if (spec.min_abs) return [raw, ...wc.validate(raw, spec)];
        if (n < lo) return [raw, false, `< min (${lo})`];
        if (n > hi) return [raw, false, `> max (${hi})`];
        return [String(n), true, ""];
      }
      case "float": {
        const raw = this.input.value;
        const dec = wc.specDecimals(spec);
        if (wc.pyStrip(raw) === "") return [raw, false, "required"];
        const parsed = wc.pyFloat(raw);
        if (parsed === null || !Number.isFinite(parsed)) return [raw, false, "not a number"];
        // QDoubleSpinBox rounds its value to `decimals` before we read it.
        const v = Number(wc.pyFixed(parsed, dec));
        const [lo, hi] = this.floatRange;
        const unit = spec.scale === "V" ? " V" : "";
        if (v < Number(wc.pyFixed(lo, dec))) return [raw, false, `< min (${wc.pyG(lo)}${unit})`];
        if (v > Number(wc.pyFixed(hi, dec))) return [raw, false, `> max (${wc.pyG(hi)}${unit})`];
        const fileV = spec.scale === "V" && this.sv ? v / this.sv : v;
        return [wc.formatFileNumber(fileV, spec), true, ""];
      }
      case "text": {
        const [ok, msg] = wc.validateNumericText(this.input.value, spec);
        return [this.input.value, ok, msg];
      }
      default: {
        const [ok, msg] = wc.validate(this.input.value, spec);
        return [this.input.value, ok, msg];
      }
    }
  }

  /** [fileFormValue, ok] - what Apply would write for this row. */
  value() {
    if (this.depDisabled && !this.preserve) {
      return [wc.normalizeFileString(wc.defaultStr(this.spec), this.spec), true];
    }
    if (!this.touched && this.kind !== "string" && this.kind !== "text") {
      // Validate before display rounding, which could hide an out-of-range source value.
      return [this.fileValue, wc.validate(this.sourceValue, this.spec)[0]];
    }
    const [v, ok] = this.readEditor();
    return [v, ok];
  }

  isDirty() { return this.value()[0] !== this.fileValue; }

  // -- labels --------------------------------------------------------------

  rangeText() {
    if (this.spec.min_abs) return this.spec.min + " .. -" + this.spec.min_abs + " or " + this.spec.min_abs + " .. " + this.spec.max;
    const s = this.spec;
    if (this.kind === "checkbox") return "0 or 1 (checkbox)";
    if (this.kind === "bitmask") return `bitmask 0..${s.max ?? 255}`;
    if (this.kind === "dropdown") return `enum (${(s.choices ?? []).length} options)`;
    const t = s.type ?? "string";
    if (t === "string" || t === "csv_strings") return s.max_len ? `string (<= ${s.max_len} chars)` : "string";
    if (s.scale === "V" && this.sv && typeof s.min === "number" && typeof s.max === "number") {
      return `${wc.pyG(s.min * this.sv)} .. ${wc.pyG(s.max * this.sv)} V`;
    }
    return `${wc.pyStr(s.min, t)} .. ${wc.pyStr(s.max, t)}`;
  }

  defaultText() {
    const s = this.spec;
    const def = wc.defaultStr(s);
    if (this.kind === "checkbox") return def === "1" ? "On" : "Off";
    if (s.scale === "V" && this.sv) {
      const d = wc.pyFloat(def);
      if (d !== null) return wc.pyFixed(d * this.sv, wc.specDecimals(s));
    }
    if (this.kind === "dropdown" || this.kind === "choices") {
      const c = (s.choices ?? []).find((ch) => Math.abs(Number(ch.value) - Number(s.default)) < 1e-6);
      if (c) return `${def} (${c.label})`;
    }
    return def === "" ? "(empty)" : def;
  }

  renderCurrent() {
    const fv = this.fileValue;
    const s = this.spec;
    let html = escapeHtml(fv);
    let title = `file: ${fv}`;
    switch (this.kind) {
      case "password":
        html = !fv ? '<span class="dim">(empty)</span>' : fv.startsWith(".") ? "****" : escapeHtml(fv);
        title = "file value";
        break;
      case "checkbox": {
        const n = wc.pyInt(fv);
        if (n !== null) html = n ? "On" : "Off";
        break;
      }
      case "bitmask": {
        const fi = wc.pyInt(fv);
        if (fi !== null) {
          const labels = s.bits.filter((b) => fi & Number(b.value)).map((b) => b.label);
          html = labels.length ? `${fi} <span class="dim">(${escapeHtml(labels.join(", "))})</span>` : String(fi);
        }
        title = `file integer: ${fv}`;
        break;
      }
      case "choices":
      case "dropdown": {
        const f = this.kind === "choices" ? wc.pyFloat(fv) : wc.pyInt(fv);
        if (f !== null) {
          const c = s.choices.find((ch) => Math.abs(Number(ch.value) - f) < 1e-6);
          html = `${escapeHtml(fv)} <span class="dim">(${escapeHtml(c ? c.label : "custom")})</span>`;
        }
        break;
      }
      default:
        if (s.scale === "V") {
          const f = wc.pyFloat(fv);
          if (f !== null) {
            html = `<b>${wc.pyFixed(f * this.sv, wc.specDecimals(s))}</b> V <span class="dim">(system)</span>`
              + `<br><span class="dim mono">file: ${escapeHtml(fv)}</span>`;
          }
          title = `file (12V-norm): ${fv} x SV ${wc.pyG(this.sv)}`;
        } else if (s.scale === "A") {
          title = `file (500Ah-norm): ${fv}`;
        }
    }
    this.currentEl.innerHTML = html;
    this.currentEl.title = title;
  }

  refreshVFileLabel() {
    if (!this.vFileEl) return;
    let v;
    if (this.touched) {
      const p = wc.pyFloat(this.input.value);
      v = p === null ? null : (this.sv ? p / this.sv : p);
    } else {
      v = wc.pyFloat(this.fileValue);
    }
    this.vFileEl.textContent = v === null || !Number.isFinite(v)
      ? "" : `-> file: ${wc.pyFixed(v, wc.specDecimals(this.spec))}`;
  }

  refreshBitmaskLabel() {
    if (!this.bitValueEl) return;
    let val = this.unknownBits;
    for (const [v, cb] of this.bitChecks) if (cb.checked) val |= v;
    this.bitValueEl.textContent = `= ${val}`;
  }

  passwordStatus() {
    if (!this.fileValue) return ["File has no password", "dim"];
    if (this.fileValue === "1234") return ["File has default password (1234)", "err"];
    return ["File has custom password", "warn"];
  }

  renderNote() {
    let text = "", cls = "";
    if (this.noteEdit) { text = this.noteEdit; cls = this.noteEditClass; }
    else if (this.noteConstraint) { text = this.noteConstraint; cls = "err"; }
    else if (this.noteDisabled) { text = this.noteDisabled; cls = "dim italic"; }
    else if (this.noteInfo) { text = this.noteInfo; cls = "muted italic"; }
    else if (this.isPassword) { [text, cls] = this.passwordStatus(); }
    this.noteEl.textContent = text;
    this.noteEl.className = `cell note ${cls}`;
  }

  // -- page API ------------------------------------------------------------

  setDisabledByDep(disabled, reason = "") {
    if (disabled === this.depDisabled) {
      if (disabled && !this.preserve) this.setEditorValue(wc.defaultStr(this.spec));
      return;
    }
    this.depDisabled = disabled;
    const lock = disabled && !this.preserve;
    this.el.querySelectorAll(".editor input, .editor select").forEach((n) => { n.disabled = lock; });
    this.el.classList.toggle("dep-disabled", disabled);
    if (disabled) {
      if (!this.preserve) {
        this.setEditorValue(wc.defaultStr(this.spec));
        this.noteEdit = "";
        this.setInvalid(false);
        this.noteDisabled = this.spec.rpm_bucket ? "" : (reason ? `disabled by ${reason}` : "disabled");
      } else {
        this.noteDisabled = reason
          ? `not in use (${reason}) - kept editable for safety`
          : "not in use - kept editable for safety";
      }
    } else {
      this.noteDisabled = "";
    }
    this.renderNote();
  }

  setDescPrefix(prefix) {
    if (prefix === this.descPrefix) return;
    this.descPrefix = prefix;
    this.descEl.innerHTML = (prefix ? `<span class="dynamic">${prefix}</span>` : "") + this.descBase;
  }

  setConstraintError(msg) {
    if (this.depDisabled && !this.preserve) return;
    this.noteConstraint = msg;
    this.renderNote();
  }

  setInfoText(text) {
    this.noteInfo = text;
    this.renderNote();
  }

  /** Re-baseline after Apply or an external edit (Summary name sync). */
  resetTo(newFileValue) {
    this.sourceValue = newFileValue;
    this.fileValue = wc.normalizeFileString(newFileValue, this.spec);
    this.touched = false;
    this.noteEdit = "";
    this.setInvalid(false);
    this.setEditorValue(this.fileValue);
    this.renderCurrent();
    this.renderNote();
  }
}
