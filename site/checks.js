// SPDX-License-Identifier: GPL-3.0-or-later
// Read-only checks on the applied document. Missing trailing fields are common
// in older files and are not equivalent to invalid values.
import { validate, pyFloat, schemaByCode } from "./ws_config.js";

// Guide 2.6.1 p.61 permits equality for the two alternator derates.
export function limitIssue(field, value, limit) {
  if (!Number.isFinite(value) || !Number.isFinite(limit)) return "";
  const inclusive = field.max_field === "Alt Derate (norm)";
  if (inclusive ? value <= limit : value < limit) return "";
  return "must be " + (inclusive ? "≤ " : "< ") + field.max_field + " (" + limit + ")";
}

export function checkConfig(cf, schema, map) {
  const specs = schemaByCode(schema);
  const issues = [];
  const seen = new Set();
  const add = (cmd, message, level = "error") => issues.push({ cmd, message, level });
  const parsed = new Set(cf.commands.map(c => c.lineIndex));
  cf.lines.forEach((line, i) => {
    if (/^\s*\$/.test(line) && !parsed.has(i)) add(null, "Unrecognised command syntax on line " + (i + 1));
  });
  if (!cf.commands.length) add(null, "No commands found.");
  for (const c of cf.commands) {
    const key = c.code + ":" + (c.profile ?? "");
    if (seen.has(key)) add(c, "Duplicate command. Resolve the duplicate before sending.");
    seen.add(key);
    const spec = specs[c.code];
    if (!spec) {
      add(c, "Unknown command. Sent verbatim by terminal and omitted from JSON.", "warn");
      continue;
    }
    if (Boolean(spec.profile) !== (c.profile !== null)) add(c, "Unexpected or missing profile number.");
    if (c.profile !== null && ![7, 8].includes(c.profile)) add(c, "Only profiles 7 and 8 can be transferred.", "warn");
    if (c.code !== "DEP" && c.values.length > spec.fields.length) add(c, "Extra fields are preserved in text only.", "warn");
    spec.fields.forEach((field, i) => {
      if (i >= c.values.length) return;
      const value = c.values[i];
      const [ok, why] = validate(value, field);
      if (!ok) add(c, field.name + " — " + why);
      if (field.max_field) {
        const other = c.values[spec.fields.findIndex(f => f.name === field.max_field)];
        const issue = limitIssue(field, pyFloat(value), pyFloat(other));
        if (issue) add(c, field.name + " " + issue);
      }
      if (field.sensitive === "password" && value) add(c, "Transfer includes a password. Keep files private.", "password");
      if (field.name === "Lockout" && ok && pyFloat(value))
        add(c, "Lockout " + value + (pyFloat(value) === 2 ? " requires factory service to clear." : " restricts further changes."), "lock");
      const mapping = map?.fields?.[c.code]?.[i];
      if (map && c.code !== "DEP" && (!mapping?.app || mapping.app_kind === "none") && value && Number(value) !== 0)
        add(c, field.name + " has no JSON mapping.", "warn");
    });
  }
  const sco = cf.find("SCO");
  if (!sco) add(null, "No $SCO. Check profile selection and system voltage on the device.", "warn");
  else {
    if (!Number(pyFloat(sco.values[2]))) add(sco, "Voltage is automatic or missing. Editors use a 12 V reference.", "warn");
    const index = pyFloat(sco.values[0]);
    if ([7, 8].includes(index) && !cf.commands.some(c => c.profile === index))
      add(sco, "No settings for selected profile " + index + ". Device values remain in use.", "warn");
  }
  return issues;
}
