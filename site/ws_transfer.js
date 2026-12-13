// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Paul (nfbr.net)
/**
 * Browser port of ws_transfer.py: file and text routes between a config
 * file, a WS500 regulator and the Wakespeed app. No DOM, no serial port.
 *
 *   readoutToConfig()   PuTTY log of $RAS: / $RCP:n replies  -> config text
 *   sendPlan()          config -> ordered $ lines to paste, plus warnings
 *   sendInstructions()  config -> step-by-step text for PuTTY / a terminal app
 *   readInstructions()  how to capture a readout
 *   appJsonToConfig()   Wakespeed app configuration JSON -> config text
 *   configToAppJson()   config -> Wakespeed app configuration JSON
 *
 * The bundled map defines conversions. Regression fixtures live in test/fixtures.
 */
import {
  NO_WARRANTY, CommandLine, schemaByCode, validate, pyFloat, pyInt, pyFixed, pyRound, pyStrip,
  pySplitlines, pyStr,
} from "./ws_config.js";
import { APP } from "./version.js";

export const READ_ONLY_COMMANDS = ["$RAS:@", "$RCP:7@", "$RCP:8@"];
export const REBOOT_LINE = "$RBT:@";
const MAX_LINE = 70;
const WRITABLE_PROFILES = [7, 8];
const REPORT_KEY = "(STOP = values were not used.  Check = look at this before you send.  Note = for information.)";
const isWritable = (n) => WRITABLE_PROFILES.includes(n);

const STATUS_RE = /(?<![A-Za-z])([A-Z]{3});,(.*)$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// ---------------------------------------------------------------------------
// Shared model
// ---------------------------------------------------------------------------

export class Note {
  constructor(level, text, where = "") {
    this.level = level;   // "info" | "warn" | "error"
    this.text = text;
    this.where = where;
  }

  render() {
    const tag = { info: "Note", warn: "Check", error: "STOP" }[this.level] ?? this.level;
    return `[${tag}] ${this.where ? this.where + ": " : ""}${this.text}`;
  }
}

const cpLen = (s) => [...s].length;
const padEnd = (s, n) => s + " ".repeat(Math.max(0, n - cpLen(s)));

export class ImportResult {
  constructor(text, notes = [], rows = []) {
    this.text = text;     // complete config file text
    this.notes = notes;
    this.rows = rows;     // {where, value, source}
  }

  report() {
    const out = [];
    if (this.notes.length) {
      out.push("Things to check", "---------------", REPORT_KEY, ...this.notes.map((n) => n.render()), "");
    }
    out.push("Where each value came from", "--------------------------");
    const width = this.rows.length ? Math.max(...this.rows.map((r) => cpLen(r.where))) : 10;
    for (const r of this.rows) out.push(`${padEnd(r.where, width)}  ${padEnd(r.value, 12)} ${r.source}`);
    return out.join("\n");
  }
}

export const isoDate = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const appDate = (d) => `${MONTHS[d.getMonth()]} ${String(d.getDate()).padStart(2, "0")}, ${d.getFullYear()}`;
const appVersion = () => `${APP.APP_NAME} ${APP.VERSION}`;

function where(code, profile, name) {
  return `$${code}` + (profile !== null && profile !== undefined ? `:${profile}` : "") + ` ${name}`;
}

const pyStrRaw = (v) => (v === null || v === undefined ? "None" : String(v));

/**
 * A readout token or JSON value -> the file string for `spec`.
 * Returns [value, problem]; problem is "" when the value is clean.
 */
export function formatValue(raw, spec) {
  const t = spec.type ?? "string";
  if (typeof raw === "boolean") raw = raw ? 1 : 0;
  if (t === "string" || t === "csv_strings") return [pyStrip(raw === null || raw === undefined ? "" : String(raw)), ""];
  const s = typeof raw === "number" ? null : pyStrip(pyStrRaw(raw));
  const shown = s ?? String(raw);
  const num = typeof raw === "number" ? raw : pyFloat(s);
  if (num === null) return [shown, `'${shown}' is not a number`];
  if (!Number.isFinite(num)) return [shown, `'${shown}' is not a usable number`];
  if (t === "int") {
    const r = pyRound(num);
    return [String(r), Math.abs(num - r) < 1e-9 ? "" : `${shown} rounded to ${r} (whole number expected)`];
  }
  if (spec.as === "text" && typeof raw === "string") return [s, ""];
  return [pyFixed(num, Math.trunc(Number(spec.decimals ?? 2))), ""];
}

function rangeProblem(value, spec) {
  const [ok, msg] = validate(value, spec);
  return ok ? "" : `${value} is outside the valid range (${msg})`;
}

const renderLine = (code, profile, values) =>
  new CommandLine({ code, profile, values, rawOriginal: "", lineIndex: 0 }).render();

function commentLines(text) {
  return String(text).replace(/\r/g, "").split("\n").map((l) => pyStrip(l)).filter(Boolean).map((l) => "#     " + l);
}

// ---------------------------------------------------------------------------
// Readout (PuTTY log) -> config
// ---------------------------------------------------------------------------

export function parseReadout(text, tmap) {
  const layouts = tmap.layouts;
  const strings = new Map();   // tag -> tokens
  const cpe = new Map();       // n -> tokens
  const notes = [];
  const seen = new Map();
  for (const line of pySplitlines(text)) {
    const m = STATUS_RE.exec(line);
    if (!m || !(m[1] in layouts)) continue;
    const tag = m[1];
    const tokens = m[2].replace(/[\r\n]+$/, "").split(",");
    if (tag === "CPE") {
      const f = pyFloat(tokens[0]);
      if (f === null || !Number.isFinite(f)) {
        notes.push(new Note("warn", `Skipped a CPE; line with no profile number: ${[...pyStrip(line)].slice(0, 60).join("")}`));
        continue;
      }
      const n = Math.trunc(f);
      cpe.delete(n);
      cpe.set(n, tokens);
      continue;
    }
    if (!seen.has(tag)) seen.set(tag, []);
    seen.get(tag).push(tokens);
    strings.set(tag, tokens);
  }
  for (const [tag, copies] of seen) {
    const distinct = new Set(copies.map((t) => pyStrip(t.join(","))));
    if (distinct.size > 1 && ["SCV", "CST", "ENG", "NPC"].includes(tag)) {
      notes.push(new Note("warn", `The log has ${copies.length} different ${tag}; lines. The last one was used. ` +
        "If you changed settings during the capture, read again."));
    }
  }
  return { strings, cpe, notes };
}

function checkLayout(tag, tokens, layout) {
  const notes = [];
  for (let i = 0; i < layout.length; i++) {
    if (layout[i] === "" && i < tokens.length && pyStrip(tokens[i]) !== "") {
      notes.push(new Note("error", `${tag}; does not match the guide's layout (expected a blank at position ` +
        `${i + 1}, found '${pyStrip(tokens[i])}'). Values from ${tag}; were NOT used; ` +
        "defaults were filled in instead. Please send the log to the developer."));
      return [false, notes];
    }
  }
  if (tokens.length < layout.length) {
    const missing = layout.slice(tokens.length).filter(Boolean);
    if (missing.length) {
      notes.push(new Note("info", `${tag}; is shorter than the v2.6.1 layout (older firmware?). ` +
        `Not reported: ${missing.join(", ")}.`));
    }
  } else if (tokens.length > layout.length) {
    notes.push(new Note("info", `${tag}; has ${tokens.length - layout.length} more value(s) than the v2.6.1 layout ` +
      "(newer firmware?). The extra values were ignored."));
  }
  return [true, notes];
}

function readoutNoteLevel(fieldName, value) {
  if (fieldName === "Alt Amp Cap") return value === "1000" ? "warn" : "";
  if (fieldName === "System Watts Cap") return value === "15000" ? "warn" : "";
  return "info";
}

/** System commands in the usual order, then each profile's commands together. */
function lineOrder(tmap, byCode, profiles) {
  const order = tmap.command_order;
  const system = order.filter((c) => byCode[c] && !byCode[c].profile).map((c) => [c, null]);
  const prof = [];
  for (const n of profiles) for (const c of order) if (byCode[c] && byCode[c].profile) prof.push([c, n]);
  return system.concat(prof);
}

const numSort = (a, b) => a - b;

export function readoutToConfig(text, schema, tmap, sourceName = "", today = new Date(), app = "") {
  app = app || appVersion();
  const byCode = schemaByCode(schema);
  const layouts = tmap.layouts;
  const ro = parseReadout(text, tmap);
  const notes = [...ro.notes];
  const rows = [];

  const usable = new Map();
  for (const [tag, tokens] of ro.strings) {
    const [ok, n] = checkLayout(tag, tokens, layouts[tag]);
    notes.push(...n);
    usable.set(tag, ok ? tokens : null);
  }
  const cpeUsable = new Map();
  for (const n of [...ro.cpe.keys()].sort(numSort)) {
    const tokens = ro.cpe.get(n);
    const [ok, nn] = checkLayout(`CPE (profile ${n})`, tokens, layouts.CPE);
    notes.push(...nn);
    cpeUsable.set(n, ok ? tokens : null);
  }

  if (!ro.strings.size && !ro.cpe.size) {
    notes.unshift(new Note("error", "No status lines (SCV;, CST;, CPE; ...) were found. Is this the log of a " +
      "$RAS:@ session? See 'How to read the config'."));
  }

  const cpeKeys = [...cpeUsable.keys()].sort(numSort);
  const profiles = cpeKeys.filter(isWritable);
  const other = cpeKeys.filter((n) => !isWritable(n));
  if (other.length) {
    notes.push(new Note("info", `Profiles ${other.join(", ")} were read but not imported: only ` +
      "profiles 7 and 8 can be changed by command (1-6 are factory profiles)."));
  }
  if (!profiles.length) {
    notes.push(new Note("info", "No CPE; line for profile 7 or 8, so the file has no $CPx lines. " +
      "Send $RCP:7@ and $RCP:8@ during the capture to include them."));
  }

  const lookup = (ref, profile) => {
    const dot = ref.indexOf(".");
    const tag = ref.slice(0, dot), name = ref.slice(dot + 1);
    let tokens, label;
    if (tag === "CPE") {
      tokens = cpeUsable.has(profile) ? cpeUsable.get(profile) : null;
      label = `CPE;${profile} ${name}`;
    } else {
      tokens = usable.has(tag) ? usable.get(tag) : null;
      label = `${tag}; ${name}`;
    }
    if (tokens === null) return [null, label];
    const idx = layouts[tag].indexOf(name);
    if (idx >= tokens.length || pyStrip(tokens[idx]) === "") return [null, label];
    return [tokens[idx], label];
  };

  const outLines = [];
  for (const [code, profile] of lineOrder(tmap, byCode, profiles)) {
    const specCmd = byCode[code];
    const fmap = tmap.fields[code];
    if (!fmap) continue;
    const values = [], cmdRows = [], cmdNotes = [];
    let sourced = 0;
    specCmd.fields.forEach((fspec, i) => {
      const m = fmap[i];
      if (!m) return;
      const w = where(code, profile, fspec.name);
      const [def] = formatValue(fspec.default ?? "", fspec);
      if (fspec.sensitive === "password") {
        values.push("");
        cmdRows.push({ where: w, value: "(empty)", source: "never imported - leaves the device password unchanged" });
        return;
      }
      const ref = m.readout ?? "";
      const [token, label] = ref ? lookup(ref, profile) : [null, ""];
      if (token === null) {
        values.push(def);
        cmdRows.push({ where: w, value: def, source: label ? `default (not in readout: ${label})` : "default" });
        if (fspec.name === "Enable Wireless") cmdNotes.push(new Note("info", m.readout_note ?? "", w));
        else if (label) cmdNotes.push(new Note("warn", `not in the readout; default ${def} used.`, w));
        return;
      }
      sourced += 1;
      const [val, problem] = formatValue(token, fspec);
      if (problem) cmdNotes.push(new Note("warn", problem, w));
      const rp = rangeProblem(val, fspec);
      if (rp) cmdNotes.push(new Note("warn", rp + " - kept as read; check it.", w));
      if (m.readout_note) {
        const level = readoutNoteLevel(fspec.name, val);
        if (level) cmdNotes.push(new Note(level, m.readout_note, w));
      }
      values.push(val);
      cmdRows.push({ where: w, value: val, source: label });
    });
    const lineName = `$${code}` + (profile !== null ? `:${profile}` : "");
    if (sourced === 0) {
      const srcs = [...new Set(fmap.filter((m) => m.readout).map((m) => m.readout.split(".")[0]))].sort();
      notes.push(new Note("warn", `left out: the log has no usable ${srcs.map((s) => s + ";").join("/")} line, ` +
        "so none of its values were read.", lineName));
      continue;
    }
    notes.push(...cmdNotes);
    rows.push(...cmdRows);
    outLines.push(renderLine(code, profile, values));
  }

  const sst = usable.get("SST") || [];
  const npc = usable.get("NPC") || [];
  const fw = sst.length ? pyStrip(sst[0]) : "";
  const devId = npc.length > 4 ? pyStrip(npc[4]) : "";
  const dom = npc.length > 5 ? pyStrip(npc[5]) : "";
  const got = ["SCV", "CST", "ENG", "NPC", "SST"].filter((t) => usable.get(t)).concat(profiles.map((n) => `CPE ${n}`));
  const header = [
    "# Configuration read back from a WS500 regulator",
    NO_WARRANTY,
    "#",
    `#     Imported ${isoDate(today)} by ${app}` + (sourceName ? ` from ${sourceName}` : ""),
  ];
  if (fw) header.push(`#     Firmware: ${fw}`);
  if (devId || dom) {
    header.push("#     " + [devId ? `Device ID: ${devId}` : "", dom ? `Manufactured: ${dom}` : ""].filter(Boolean).join("   "));
  }
  header.push(`#     Read from: ${got.length ? got.join(", ") : "nothing usable"}`);
  header.push("#     Password: never read back into files (the $SCN password slot is empty, which");
  header.push("#     leaves the regulator's password unchanged when this file is sent).");
  header.push("#");
  return new ImportResult(header.concat(outLines).join("\r\n") + "\r\n", notes, rows);
}

// ---------------------------------------------------------------------------
// Config -> lines to send / instructions
// ---------------------------------------------------------------------------

function valueOf(cf, code, name, byCode) {
  const c = cf.find(code);
  const spec = byCode[code];
  if (!c || !spec) return null;
  const i = spec.fields.findIndex((f) => f.name === name);
  if (i < 0) return null;
  return i < c.values.length ? c.values[i] : null;
}

const intOrNull = (s) => {
  const f = pyFloat(s);
  return f === null || !Number.isFinite(f) ? null : Math.trunc(f);
};

function ensureUnique(cf) {
  const keys = new Set();
  for (const c of cf.commands) {
    const id = "$" + c.code + (c.profile === null ? "" : ":" + c.profile);
    if (keys.has(id)) throw new Error("Duplicate " + id + ". Resolve before transferring.");
    keys.add(id);
  }
}

export function sendPlan(cf, schema) {
  ensureUnique(cf);
  const byCode = schemaByCode(schema);
  const notes = [];
  const first = [], body = [], last = [];

  const lockout = valueOf(cf, "SCO", "Lockout", byCode);
  const lockInt = lockout === null ? null : intOrNull(lockout);
  const lockOn = lockInt !== null && lockInt !== 0;

  for (const c of cf.commands) {
    let line = c.dirty ? c.render() : pyStrip(c.rawOriginal);
    if (!line.endsWith("@")) line += "@";
    const w = `$${c.code}` + (c.profile !== null ? `:${c.profile}` : "");
    if (!(c.code in byCode)) notes.push(new Note("info", "not a command WS500 Util knows; sent as written.", w));
    if (c.profile !== null && !isWritable(c.profile)) {
      notes.push(new Note("warn", "left out: only profiles 7 and 8 can be changed by command.", w));
      continue;
    }
    if (cpLen(line) + 2 > MAX_LINE) {
      notes.push(new Note("warn", `line is ${cpLen(line) + 2} characters with its line ending; the regulator ` +
        `accepts at most ${MAX_LINE}. Shorten values (e.g. fewer decimals).`, w));
    }
    if (c.code === "DEP") first.push(line);
    else if (c.code === "SCO" && lockOn) last.push(line);
    else body.push(line);
  }

  if (lockOn) {
    const level = {
      1: "blocks every later change until $MSR: is sent with the password",
      2: "is PERMANENT on older firmware - only the factory can clear it",
      3: "blocks changes over Bluetooth (WS500 Pro); USB still works",
    };
    notes.unshift(new Note("error", `This file turns on Lockout ${lockInt}, which ${level[lockInt] ?? "blocks changes"}. ` +
      "$SCO is moved to the end. Set Lockout to 0 unless you really mean it.", "$SCO Lockout"));
  }
  const pw = valueOf(cf, "SCN", "Reg Password", byCode);
  if (pw) {
    notes.push(new Note("warn", "this file sets the device password; it appears in the lines below. " +
      "Keep these instructions private.", "$SCN Reg Password"));
  } else if (cf.find("SCN")) {
    notes.push(new Note("info", "password slot is empty, so the regulator keeps its current password.",
      "$SCN Reg Password"));
  }
  const cp = valueOf(cf, "SCO", "CP_Index", byCode);
  const profiles = [...new Set(cf.commands.filter((c) => c.profile !== null).map((c) => c.profile))].sort(numSort);
  if (cp !== null) {
    const cpi = intOrNull(cp) ?? -1;
    if (cpi === 0 && profiles.length) {
      notes.push(new Note("info", "CP_Index is 0, so the regulator's DIP switches pick the charge profile. " +
        `Profile ${profiles.join("/")} values only apply if the DIP switches select ` +
        `${profiles.length === 1 ? "it" : "one of them"}.`, "$SCO CP_Index"));
    } else if (isWritable(cpi) && !profiles.includes(cpi)) {
      notes.push(new Note("warn", `selects profile ${cpi}, but this file has no $CPx:${cpi} lines; the regulator ` +
        `keeps whatever profile ${cpi} holds now.`, "$SCO CP_Index"));
    }
  }
  if (!(first.length || body.length || last.length)) {
    notes.unshift(new Note("error", "this file has no command lines to send."));
  }
  return [first.concat(body, last), notes];
}

export function fillTemplate(template, values) {
  let text = template.join("\n");
  for (const [k, v] of Object.entries(values)) text = text.split(`{${k}}`).join(v);
  return text;
}

export const readInstructions = (tmap) =>
  fillTemplate(tmap.instructions.read, { READ_LINES: READ_ONLY_COMMANDS.join("\n") });

export function sendInstructions(cf, schema, tmap, name = "", today = new Date(), app = "") {
  app = app || appVersion();
  const [lines, notes] = sendPlan(cf, schema);
  const warnText = notes.length ? notes.map((n) => "  " + n.render()).join("\n") : "  (none)";
  return fillTemplate(tmap.instructions.send, {
    NAME: name || "this config",
    DATE: isoDate(today),
    APP: app,
    WARNINGS: warnText,
    LINES: lines.join("\n"),
    COUNT: String(lines.length),
    REBOOT: REBOOT_LINE,
    READ_LINES: READ_ONLY_COMMANDS.join("\n"),
  });
}

export function pasteBlock(cf, schema) {
  const [lines] = sendPlan(cf, schema);
  return lines.concat([REBOOT_LINE]).join("\n");
}

// ---------------------------------------------------------------------------
// Wakespeed app JSON <-> config
// ---------------------------------------------------------------------------

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

function getPath(data, path) {
  let cur = data;
  for (const part of path.split(".")) {
    if (!isObj(cur) || !has(cur, part)) return [false, null];
    cur = cur[part];
  }
  return [true, cur];
}

function setPath(data, path, value) {
  const parts = path.split(".");
  let cur = data;
  for (const p of parts.slice(0, -1)) {
    if (!isObj(cur[p])) cur[p] = {};
    cur = cur[p];
  }
  cur[parts[parts.length - 1]] = value;
}

function appCpeList(data) {
  const [ok, cpe] = getPath(data, "configuration.CPE");
  return ok && Array.isArray(cpe) ? cpe.filter(isObj) : [];
}

/** Python bool(v): native truthiness (non-empty string, non-zero number...). */
function pyBool(v) {
  if (v === null || v === undefined) return false;
  if (typeof v === "string" || Array.isArray(v)) return v.length > 0;
  if (isObj(v)) return Object.keys(v).length > 0;
  return Boolean(v);
}

/** ws_transfer._truthy: on/off flags; strings must say 1 / true / yes. */
function truthy(v) {
  if (typeof v === "string") return ["1", "true", "yes"].includes(pyStrip(v).toLowerCase());
  return pyBool(v);
}

/** Python int(x) for JSON values: null when Python would raise. */
function safeInt(v) {
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number") return Number.isFinite(v) ? Math.trunc(v) : null;
  if (typeof v === "string") return pyInt(v);
  return null;
}

const rpartition = (s, sep) => {
  const i = s.lastIndexOf(sep);
  return i < 0 ? ["", s] : [s.slice(0, i), s.slice(i + 1)];
};

export function appJsonToConfig(data, schema, tmap, sourceName = "", today = new Date(), app = "") {
  app = app || appVersion();
  if (typeof data === "string") data = JSON.parse(data);
  if (!isObj(data)) throw new Error("Not a Wakespeed app configuration (expected a JSON object).");
  if (!isObj(data.configuration)) throw new Error("Not a Wakespeed app configuration: no 'configuration' section.");
  const byCode = schemaByCode(schema);
  const notes = [];
  const rows = [];

  const cpeByN = new Map();
  for (const e of appCpeList(data)) {
    const n = safeInt(e.N);
    if (n === null) notes.push(new Note("warn", "skipped a charge profile with no N."));
    else cpeByN.set(n, e);
  }
  const allN = [...cpeByN.keys()].sort(numSort);
  const profiles = allN.filter(isWritable);
  for (const n of allN.filter((n) => !isWritable(n))) {
    notes.push(new Note("info", `charge profile ${n} skipped: only 7 and 8 can be set by command.`));
  }

  const outLines = [];
  for (const [code, profile] of lineOrder(tmap, byCode, profiles)) {
    const specCmd = byCode[code];
    if (code === "DEP") {
      const [ok, fw] = getPath(data, "dependencies.firmware");
      const vers = (ok && Array.isArray(fw) ? fw : []).filter((f) => typeof f === "string");
      const m = vers.length ? /^\s*(\d+\.\d+\.\d+)\+?\s*$/.exec(vers[0]) : null;
      if (m) {
        outLines.push(renderLine("DEP", null, [`AREG${m[1]}`]));
        rows.push({ where: "$DEP Version(s)", value: `AREG${m[1]}`, source: "dependencies.firmware" });
      }
      continue;
    }
    const fmap = tmap.fields[code];
    if (!fmap) continue;
    const values = [];
    specCmd.fields.forEach((fspec, i) => {
      const m = fmap[i];
      if (!m) return;
      const w = where(code, profile, fspec.name);
      const [def] = formatValue(fspec.default ?? "", fspec);
      const kind = m.app_kind ?? "num";
      const path = m.app ?? "";
      if (kind === "password") {
        values.push("");
        const [ok, pw] = getPath(data, path);
        rows.push({ where: w, value: "(empty)", source: "never imported - leaves the device password unchanged" });
        if (ok && pyBool(pw)) {
          notes.push(new Note("info", "the app file contains a password; it was not copied into the config file.", w));
        }
        return;
      }
      if (kind === "none" || !path) {
        values.push(def);
        rows.push({ where: w, value: def, source: "default (the app file has no such setting)" });
        if (fspec.name !== "Reserved") {
          notes.push(new Note("info", `the app file has no matching setting; default ${def} used.`, w));
        }
        return;
      }
      const container = path.startsWith("CPE.") ? (cpeByN.get(profile) ?? null) : data;
      const rel = path.startsWith("CPE.") ? path.slice(4) : path;
      const [raw, source] = appRead(container, rel, kind, m, w, notes);
      if (raw === null || raw === undefined) {
        values.push(def);
        rows.push({ where: w, value: def, source: `default (missing: ${path})` });
        notes.push(new Note("warn", `'${path}' is missing from the app file; default ${def} used.`, w));
        return;
      }
      const [val, problem] = formatValue(raw, fspec);
      if (problem) notes.push(new Note("warn", problem, w));
      const rp = rangeProblem(val, fspec);
      if (rp) notes.push(new Note("warn", rp + " - kept; check it.", w));
      values.push(val);
      rows.push({ where: w, value: val, source });
    });
    outLines.push(renderLine(code, profile, values));
  }

  const ident = isObj(data.identification) ? data.identification : {};
  const comps = isObj(data.components) ? data.components : {};
  const header = [
    "# Configuration converted from a Wakespeed app file",
    NO_WARRANTY,
    "#",
    `#     Imported ${isoDate(today)} by ${app}` + (sourceName ? ` from ${sourceName}` : ""),
  ];
  if (Object.keys(ident).length) {
    const bits = ["name", "id", "date"].filter((k) => pyBool(ident[k])).map((k) => String(ident[k]));
    header.push(`#     App config: ${bits.join(" / ")}` + (pyBool(data.version) ? ` (app file version ${data.version})` : ""));
  }
  for (const [key, label] of [["battery", "Battery"], ["alternator", "Alternator"], ["BMS", "BMS"], ["DCDC", "DCDC"]]) {
    const c = comps[key];
    if (isObj(c) && (pyBool(c.brand) || pyBool(c.model))) {
      let extra = "";
      if (key === "battery" && pyBool(c.batteryAh)) {
        const count = pyBool(c.batteryCount) ? `${c.batteryCount} x ` : "";
        extra = `, ${count}${c.batteryAh} Ah`;
      }
      header.push(`#     ${label}: ${c.brand ?? ""} ${c.model ?? ""}${extra}`.replace(/\s+$/, ""));
      if (pyBool(c.notes)) header.push(...commentLines(`${label} notes: ${c.notes}`));
    }
  }
  if (pyBool(data.installerNotes)) header.push(...commentLines(`Installer notes: ${data.installerNotes}`));
  header.push("#     Password: not copied from the app file (the $SCN password slot is empty, which");
  header.push("#     leaves the regulator's password unchanged when this file is sent).");
  header.push("#");
  if (isObj(comps.DCDC) && pyBool(comps.DCDC.model)) {
    notes.push(new Note("info", "the app file includes DC-DC converter settings ($CDD); WS500 Util does not " +
      "edit those yet, so they are not in the config file."));
  }
  return new ImportResult(header.concat(outLines).join("\r\n") + "\r\n", notes, rows);
}

function appRead(container, rel, kind, m, w, notes) {
  if (container === null) return [null, rel];
  if (kind === "bits") {
    const [parentPath, gate] = rpartition(rel, ".");
    const [ok, parent] = parentPath ? getPath(container, parentPath) : [true, container];
    if (!ok || !isObj(parent)) return [null, rel];
    let total = 0, anyBit = false;
    for (const [bit, key] of Object.entries(m.app_bits)) {
      if (truthy(parent[key])) { total |= Number(bit); anyBit = true; }
    }
    for (const key of m.app_unmapped ?? []) {
      if (truthy(parent[key])) {
        notes.push(new Note("warn", `${key} is on in the app file, but its bit value is not documented; ` +
          "it was left out.", w));
      }
    }
    if (has(parent, gate) && !truthy(parent[gate])) {
      if (anyBit) notes.push(new Note("warn", `${gate} is off, so the individual sensor flags were ignored (value 0).`, w));
      return [0, `${parentPath}.${gate} = off`];
    }
    return [total, `${parentPath}.{${Object.values(m.app_bits).join(", ")}}`];
  }
  if (kind === "allowrbm") {
    const [ok, parent] = getPath(container, rel);
    if (!ok || !isObj(parent)) return [null, rel];
    if (!has(parent, "CONSIDER_MASTER") && !has(parent, "ENABLE_VIRTUAL_BMS")) return [null, rel];
    const v = truthy(parent.ENABLE_VIRTUAL_BMS) ? 2 : truthy(parent.CONSIDER_MASTER) ? 1 : 0;
    return [v, `${rel}.CONSIDER_MASTER / ENABLE_VIRTUAL_BMS`];
  }
  const [ok, v0] = getPath(container, rel);
  if (!ok) return [null, rel];
  let v = v0;
  if (kind === "warmup") {
    const [, parent] = getPath(container, rpartition(rel, ".")[0]);
    const f = typeof v === "boolean" ? (v ? 1 : 0) : typeof v === "number" ? v : typeof v === "string" ? pyFloat(v) : null;
    if (f === null) return [v, rel];
    v = Math.abs(f);
    if (isObj(parent) && truthy(parent.DISABLE_FAST_RAMP)) return [-v, `${rel} (negative: DISABLE_FAST_RAMP is on)`];
    return [v, rel];
  }
  if (kind === "bool") return [truthy(v) ? 1 : 0, rel];
  if (typeof v === "boolean") return [v ? 1 : 0, rel];
  return [v, rel];
}

// -- export ------------------------------------------------------------------

function skeleton(name, today) {
  return {
    summary: "Configuration exported by WS500 Util. Not created by the Wakespeed application: " +
      "check every value in the app before sending it to a regulator.",
    version: "1.10.2",
    installerNotes: "",
    identification: { id: "WS500", name, creator: "WS500 Util", date: appDate(today), release: "0.0.0", expert: true },
    dependencies: { product: ["WS500", "APS500", "OEM500", "WS3000r"], firmware: ["2.5.2+"] },
    components: {
      alternator: { brand: "Generic", model: "CUSTOM", notes: "" },
      battery: { brand: "Generic", model: "CUSTOM", notes: "" },
      BMS: { brand: "", model: "", notes: "" },
      ENGINE: {},
      OEM: {},
      DCDC: { brand: "", model: "", mode: 0, notes: "" },
    },
    configuration: {
      alternator: { SHUNT_AMPS: 0, SHUNT_MV: 50 },
      system: { DEVICE_PSWD: "" },
      CAN: {},
      DCDC: {},
      CPE: [],
    },
  };
}

function jsonNumber(value, spec) {
  const f = pyFloat(value);
  if (f === null) return value;
  return spec.type === "int" ? pyRound(f) : f;
}

const clone = (o) => (typeof structuredClone === "function" ? structuredClone(o) : JSON.parse(JSON.stringify(o)));

/**
 * Build a Wakespeed app JSON. With a template (an app file imported earlier)
 * every setting WS500 Util does not manage is kept as it was.
 */
export function configToAppJson(cf, schema, tmap, template = null, today = new Date()) {
  const byCode = schemaByCode(schema);
  const notes = [new Note("warn", "EXPERIMENTAL: the field mapping has not yet been checked against a file " +
    "made by the Wakespeed app. Open it in the app and check every value before sending it to a regulator.")];
  const name = valueOf(cf, "SCN", "Reg Name", byCode) || "";
  ensureUnique(cf);
  const data = template ? clone(template) : skeleton(name, today);
  if (!isObj(data.configuration)) throw new Error("Expected a configuration object in the app file.");
  const { system, CPE } = data.configuration;
  if (system !== undefined && !isObj(system)) throw new Error("Expected configuration.system to be an object.");
  if (CPE !== undefined && (!Array.isArray(CPE) || !CPE.every(isObj)))
    throw new Error("Expected configuration.CPE to be a list of profiles.");
  // Never carry credentials or lockout over from another configuration.
  if (system && has(system, "DEVICE_PSWD")) system.DEVICE_PSWD = "";
  if (system && has(system, "CONFIG_LOCKOUT")) system.CONFIG_LOCKOUT = 0;
  if (template) {
    setPath(data, "identification.name", name || getPath(data, "identification.name")[1] || "");
    setPath(data, "identification.date", appDate(today));
  }

  const cpeList = data.configuration.CPE ??= [];

  for (const c of cf.commands) {
    const specCmd = byCode[c.code];
    const whereCmd = `$${c.code}` + (c.profile !== null ? `:${c.profile}` : "");
    if (c.code === "DEP") {
      const m = /AREG(\d+\.\d+\.\d+)/.exec(c.values.join(","));
      if (m) setPath(data, "dependencies.firmware", [`${m[1]}+`]);
      continue;
    }
    const fmap = tmap.fields[c.code];
    if (!specCmd || !fmap) {
      notes.push(new Note("info", "not exported (no app equivalent).", whereCmd));
      continue;
    }
    let target = data;
    if (specCmd.profile) {
      if (!isWritable(c.profile)) {
        notes.push(new Note("warn", "not exported: only profiles 7 and 8.", whereCmd));
        continue;
      }
      let elem = cpeList.find((e) => isObj(e) && safeInt(e.N) === c.profile);
      if (!elem) {
        elem = { N: c.profile, ID: `CPE#${c.profile} Custom`, DESCRIPTION: "" };
        cpeList.push(elem);
      }
      target = elem;
    }
    specCmd.fields.forEach((fspec, i) => {
      const m = fmap[i];
      if (!m) return;
      const w = where(c.code, c.profile, fspec.name);
      const value = i < c.values.length ? c.values[i] : pyStr(fspec.default ?? "", fspec.type);
      const kind = m.app_kind ?? "num";
      const path = m.app ?? "";
      const rel = path.startsWith("CPE.") ? path.slice(4) : path;
      if (kind === "none" || !path) {
        const f = pyFloat(value);
        const nonzero = f === null ? Boolean(value) : f !== 0;
        if (nonzero) notes.push(new Note("warn", `value ${value} has no place in the app file and was dropped.`, w));
        return;
      }
      if (kind === "password") {
        if (value) {
          setPath(target, rel, value);
          notes.push(new Note("warn", "the config's password was written into the app file. Keep it private.", w));
        }
        return;
      }
      appWrite(target, rel, kind, m, value, fspec, w, notes);
    });
    if (c.code === "SCA") syncShunt(data);
    if (c.code === "CNG" && !template) setPath(data, "components.OEM", clone(data.components.ENGINE));
  }
  const lock = data.configuration.system?.CONFIG_LOCKOUT;
  if (Number(lock)) notes.unshift(new Note("error", "Lockout " + lock +
    (Number(lock) === 2 ? " requires factory service to clear." : " restricts configuration changes."), "$SCO"));
  return [data, notes];
}

function appWrite(target, rel, kind, m, value, fspec, w, notes) {
  if (kind === "bits") {
    const [parentPath, gate] = rpartition(rel, ".");
    const v = intOrNull(value) ?? 0;
    setPath(target, `${parentPath}.${gate}`, v !== 0);
    let known = 0;
    for (const [bit, key] of Object.entries(m.app_bits)) {
      setPath(target, `${parentPath}.${key}`, Boolean(v & Number(bit)));
      known |= Number(bit);
    }
    if (v & ~known) notes.push(new Note("warn", `bits ${v & ~known} have no app equivalent and were dropped.`, w));
    return;
  }
  if (kind === "allowrbm") {
    const v = pyInt(value) || 0;
    setPath(target, `${rel}.CONSIDER_MASTER`, v === 1 || v === 2);
    setPath(target, `${rel}.ENABLE_VIRTUAL_BMS`, v === 2);
    return;
  }
  if (kind === "warmup") {
    const v = pyFloat(value) ?? 0;
    setPath(target, rel, pyRound(Math.abs(v)));
    setPath(target, rpartition(rel, ".")[0] + ".DISABLE_FAST_RAMP", v < 0);
    return;
  }
  if (kind === "bool") {
    const v = pyInt(value);
    if (v === null) notes.push(new Note("warn", `value '${value}' is not a whole number; exported as off.`, w));
    else if (v !== 0 && v !== 1) {
      notes.push(new Note("warn", `value ${value} cannot be shown as on/off in the app file; exported as on.`, w));
    }
    setPath(target, rel, Boolean(v));
    return;
  }
  setPath(target, rel, jsonNumber(value, fspec));
}

function syncShunt(data) {
  const [ok, alt] = getPath(data, "configuration.alternator");
  if (!ok || !isObj(alt) || !has(alt, "AMP_SHUNT_RATIO")) return;
  const mv = (pyBool(alt.SHUNT_MV) ? Number(alt.SHUNT_MV) : 50);
  const ratio = Number(alt.AMP_SHUNT_RATIO);
  if (!Number.isFinite(mv) || !Number.isFinite(ratio)) return;
  alt.SHUNT_AMPS = pyRound(ratio * mv / 1000);
  const can = data.configuration?.CAN;
  if (isObj(can) && has(can, "SHUNT_AT_BAT")) can.SHUNT_AT_ALT = !can.SHUNT_AT_BAT;
}

/** Pretty JSON like Python's json.dumps(indent=2); keeps the sign of -0. */
export function dumpAppJson(data) {
  const NEG0 = "\u0000neg0\u0000";
  const text = JSON.stringify(data, (k, v) => (Object.is(v, -0) ? NEG0 : v), 2);
  return text.split(JSON.stringify(NEG0)).join("-0.0") + "\n";
}
