"use strict";
// Built from src/ by build.mjs: edit the files there instead.

const SchemaToCode = (() => {
// ---------------------------------------------------------------------------
// 1. READ: Excalidraw elements -> nodes, arrows, pools, comments, functions.
//    Everything ambiguous becomes a diagnostic; nothing is guessed silently.
// ---------------------------------------------------------------------------

const ROLES = ["normal", "destructive", "todo", "input", "secret", "check", "disabled"];
const NODE_KINDS = ["terminal", "action", "call", "decision", "pool"];
const ARROW_KINDS = ["next", "data", "failure", "background", "wait", "note"];

/** Every rule can be changed in the plugin settings, then by a legend in the drawing. */
const DEFAULT_RULES = {
  colors: { black: "normal", red: "destructive", orange: "todo", green: "check", blue: "input", violet: "secret", grey: "disabled" },
  shapes: { rectangle: "action", rounded: "call", dashed: "pool", ellipse: "terminal", diamond: "decision" },
  arrows: { solid: "next", circle: "background", bar: "wait", dashed: "data", dotted: "failure" },
  words: {
    yes: ["yes", "true", "oui", "vrai"], no: ["no", "false", "non", "faux"], else: ["else", "default", "otherwise", "sinon"],
    each: ["each", "chaque"], done: ["done", "end", "fini", "fin"],
  },
  places: [], // [{ color: "#ffc9c9", host: "user@server" }]
};

/** Merges saved rules over the defaults and drops anything invalid. */
function completeRules(saved) {
  const rules = JSON.parse(JSON.stringify(DEFAULT_RULES)), from = saved && typeof saved === "object" ? saved : {};
  const allowed = { colors: ROLES, shapes: NODE_KINDS, arrows: ARROW_KINDS };
  for (const group of Object.keys(allowed)) {
    for (const key of Object.keys(rules[group])) {
      const value = (from[group] || {})[key];
      if (allowed[group].includes(value)) rules[group][key] = value;
    }
  }
  for (const key of Object.keys(rules.words)) {
    const list = (from.words || {})[key];
    if (!Array.isArray(list)) continue;
    const words = list.map((w) => String(w).trim().toLowerCase()).filter(Boolean);
    if (words.length) rules.words[key] = words;
  }
  if (Array.isArray(from.places)) {
    rules.places = from.places.filter((p) => p && /^#[0-9a-f]{3,8}$/i.test(p.color) && typeof p.host === "string" && /^\S*$/.test(p.host))
      .map((p) => ({ color: p.color.toLowerCase(), host: p.host }));
  }
  return rules;
}

/** "Machine type?" -> "machine_type" */
function slug(text) {
  const s = String(text).normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toLowerCase();
  if (!s) return "";
  return /^\d/.test(s) ? "n" + s : s;
}

/** Identifiers keep their spelling (API_TOKEN), but "Network?" is just a sentence: network. */
const isName = (text) => /^[A-Za-z_]\w*$/.test(text);
const varName = (text) => {
  const t = text.trim();
  return isName(t) && !/^[A-Z][a-z0-9]+$/.test(t) ? t : slug(t);
};
const poolName = (text) => slug(text).replace(/_(pool|list)$/, "");
const short = (text) => {
  const t = String(text).replace(/\s+/g, " ").trim();
  return t.length > 60 ? t.slice(0, 57) + "..." : t;
};

/** Colour -> family, by hue, so every shade of red means the same thing. */
function colorFamily(color) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(color || "");
  if (!m) return "black";
  let h = m[1];
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (s < 0.18) return l < 0.28 || l > 0.9 ? "black" : "grey";
  let hue = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  hue = (hue * 60 + 360) % 360;
  if (hue >= 330 || hue < 15) return "red";
  if (hue < 65) return "orange";
  if (hue < 170) return "green";
  if (hue < 235) return "blue";
  return "violet";
}

// Unusual line breaks and control characters must never split a comment or a string in the code.
const clean = (text) => String(text || "").replace(/\r\n?|[\u000b\u000c\u0085\u2028\u2029]/g, "\n").replace(/\t/g, " ")
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0009\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "").trim();
const textOf = (el) => (el ? clean(el.originalText || el.text) : "");
const frameName = (el) => clean(el.name).replace(/\s+/g, " ");
const color = (c) => String(c || "").toLowerCase();
const headOf = (h) => (!h ? "none" : /^(circle|dot)/.test(h) ? "circle" : h === "bar" ? "bar"
  : /^(arrow|triangle)/.test(h) ? "arrow" : h);

function shapeKind(el, shapes) {
  if (el.type !== "rectangle") return shapes[el.type];
  return el.strokeStyle === "dashed" ? shapes.dashed : el.roundness ? shapes.rounded : shapes.rectangle;
}
function shapeSignature(el) {
  return [el.type, el.type === "rectangle" && el.roundness ? "round" : "sharp", el.strokeStyle || "solid"].join("|");
}
function arrowEnds(el) {
  const start = headOf(el.startArrowhead), end = headOf(el.endArrowhead);
  if (start !== "none" && end !== "none") return { both: true, head: end };
  return start !== "none" ? { reversed: true, head: start } : { head: end };
}
function arrowKind(style, head, arrows) {
  if (head === "none") return "note";
  if (style === "dashed" || style === "dotted") return arrows[style];
  return { arrow: arrows.solid, circle: arrows.circle, bar: arrows.bar }[head] || null;
}

/** Turns the text of a shape into lines the generators understand. */
function parseLines(text) {
  const lines = [], prose = [];
  const raw = text.split("\n");
  for (let i = 0; i < raw.length; i++) {
    let line = raw[i].trim();
    if (!line) continue;
    if (line.startsWith("#")) { lines.push({ t: "comment", text: line.replace(/^#+\s*/, "") }); continue; }
    if (/^\$\s/.test(line)) {
      let cmd = line.replace(/^\$\s+/, "");
      while (cmd.endsWith("\\") && i + 1 < raw.length) cmd += "\n  " + raw[++i].trim();
      lines.push({ t: "shell", cmd });
      continue;
    }
    if (/^>( |$)/.test(line)) { 
      const code = raw[i].trimStart().replace(/^> ?/, ""), last = lines[lines.length - 1];
      if (last && last.t === "raw") last.code += "\n" + code; // keep blocks together
      else lines.push({ t: "raw", code });
      continue;
    }
    const m = /^([^\W\d][\w ]*?)\s*(\+=|-=|=)(?!=)\s*(.+)$/u.exec(line);
    if (m) { lines.push({ t: "assign", name: isName(m[1]) ? m[1] : slug(m[1]), op: m[2], value: m[3].trim() }); continue; }
    prose.push(line);
    lines.push({ t: "prose", text: line });
  }
  return { lines, prose: prose.join(" ") };
}

function readDrawing(selected, all, rules) {
  const diagnostics = [];
  const report = (level, message, ids) => {
    ids = [].concat(ids || []).filter(Boolean);
    if (!diagnostics.some((d) => d.message === message && d.ids.join() === ids.join())) {
      diagnostics.push({ level, message, ids });
    }
  };
  const alive = all.filter((e) => !e.isDeleted);
  const byId = new Map(alive.map((e) => [e.id, e]));

  // The selection rarely contains labels and frame children: add them back.
  const picked = new Set(selected.filter((e) => !e.isDeleted).map((e) => e.id));
  for (const e of alive) if (e.frameId && picked.has(e.frameId)) picked.add(e.id);
  for (const e of alive) if (e.containerId && picked.has(e.containerId)) picked.add(e.id);

  const isFrame = (e) => e && (e.type === "frame" || e.type === "magicframe");
  const labels = new Map();
  for (const e of alive) if (e.type === "text" && e.containerId) labels.set(e.containerId, textOf(e));

  // --- Legend: overrides by example. It applies even when it isn't selected.
  const legendIds = new Set(alive.filter((e) => isFrame(e) && slug(frameName(e)) === "legend").map((e) => e.id));
  const legend = { run: new Map(rules.places.map((p) => [p.color, p.host || null])), role: new Map(), kind: new Map(), arrow: new Map() };
  for (const e of alive) {
    if (!legendIds.has(e.frameId)) continue;
    const m = /^(run|role|kind|arrow)\s*:\s*(.+)$/i.exec(labels.get(e.id) || "");
    if (!m) continue; // plain documentation inside the legend
    const key = m[1].toLowerCase(), value = m[2].trim();
    if (key === "run") {
      const ssh = /^ssh\s+(\S+)$/.exec(value);
      if (value === "local") legend.run.set(color(e.backgroundColor), null);
      else if (ssh) legend.run.set(color(e.backgroundColor), ssh[1]);
      else report("error", `Legend: "run: ${value}" is not understood. Use "run: local" or "run: ssh user@host".`, e.id);
    } else {
      const allowed = { role: ROLES, kind: NODE_KINDS, arrow: ARROW_KINDS }[key];
      if (!allowed.includes(value)) report("error", `Legend: "${key}: ${value}" is unknown. Use one of: ${allowed.join(", ")}.`, e.id);
      else if (key === "role") legend.role.set(color(e.strokeColor), value);
      else if (key === "kind") legend.kind.set(shapeSignature(e), value);
      else if (e.type !== "arrow") report("error", `Legend: "arrow: ${value}" must be the label of an arrow.`, e.id);
      else legend.arrow.set((e.strokeStyle || "solid") + "|" + arrowEnds(e).head, value);
    }
  }

  const items = alive.filter((e) => picked.has(e.id) && !legendIds.has(e.id) && !legendIds.has(e.frameId));
  const frames = new Map(items.filter(isFrame).map((f) => [f.id, f]));
  const scopeOf = (e) => (frames.has(e.frameId) ? e.frameId : null);

  // --- Arrows
  const arrows = [], unattached = [], plainLines = [];
  const resolve = (binding) => {
    const el = binding && byId.get(binding.elementId);
    return el && el.type === "text" && el.containerId ? byId.get(el.containerId) : el;
  };
  for (const e of items) {
    if (e.type === "line") plainLines.push(e.id);
    if (e.type !== "arrow") continue;
    const ends = arrowEnds(e);
    let from = resolve(e.startBinding), to = resolve(e.endBinding);
    if (!from || !to) { unattached.push(e.id); continue; }
    if (!picked.has(from.id) || !picked.has(to.id)) {
      report("warning", "An arrow leads outside the selection and was ignored.", e.id);
      continue;
    }
    if (ends.both) { report("error", "This arrow has a head at both ends. Use one arrow per direction.", e.id); continue; }
    if (ends.reversed) [from, to] = [to, from];
    const style = e.strokeStyle || "solid";
    const kind = legend.arrow.get(style + "|" + ends.head) || arrowKind(style, ends.head, rules.arrows);
    if (!kind) { report("error", `Arrow head "${ends.head}" has no meaning. Pick another, or define it in the legend.`, e.id); continue; }
    arrows.push({ id: e.id, from: from.id, to: to.id, kind, label: (labels.get(e.id) || "").replace(/\s+/g, " ") });
  }
  if (unattached.length) report("error", `${unattached.length} arrow(s) are not attached to a shape at both ends. Drag the loose end onto the shape.`, unattached);
  if (plainLines.length) report("warning", `${plainLines.length} plain line(s) ignored: Excalidraw can't attach lines to shapes. Use arrows, even without a head.`, plainLines);

  // --- Nodes, pools and comments
  const nodes = new Map(), pools = new Map(), notes = [];
  const flowing = new Set(arrows.filter((a) => a.kind !== "note").flatMap((a) => [a.from, a.to]));
  for (const e of items) {
    if (isFrame(e)) {
      if (flowing.has(e.id)) nodes.set(e.id, { id: e.id, el: e, kind: "call", text: frameName(e), role: "normal", run: null, scope: null, comments: [] });
      continue;
    }
    if (e.type === "text") {
      if (e.containerId || !textOf(e)) continue;
      if (!flowing.has(e.id)) { notes.push(e); continue; }
      report("warning", `"${short(textOf(e))}" is plain text used as a step. Put it in a shape to choose what it is.`, e.id);
    } else if (!["rectangle", "ellipse", "diamond"].includes(e.type)) continue;

    const text = e.type === "text" ? textOf(e) : labels.get(e.id) || "";
    const kind = e.type === "text" ? "action" : legend.kind.get(shapeSignature(e)) || shapeKind(e, rules.shapes);
    if (!text && kind !== "terminal") {
      if (flowing.has(e.id)) report("error", "This shape has no text, so there is nothing to generate.", e.id);
      if (!flowing.has(e.id)) continue; // decoration
    }
    const role = legend.role.get(color(e.strokeColor)) || rules.colors[colorFamily(e.strokeColor)];
    if (kind === "pool") {
      const lines = text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
      const name = poolName(lines[0] || "");
      if (!name) { report("error", "The first line of a pool must be its name.", e.id); continue; }
      if (role === "secret" && lines.length > 1) report("error", `Pool "${lines[0]}" is secret but its values are written in the drawing. Read them at run time instead.`, e.id);
      if (role === "disabled" && flowing.has(e.id)) report("error", `Pool "${lines[0]}" is disabled (grey) but still connected.`, e.id);
      if ([...pools.values()].some((p) => p.name === name)) report("error", `Two pools are named "${name}".`, e.id);
      pools.set(e.id, { id: e.id, name, title: lines[0], items: lines.slice(1), comments: [] });
      continue;
    }
    const bg = color(e.backgroundColor);
    if (bg && bg !== "transparent" && kind !== "terminal" && !legend.run.has(bg)) {
      report("warning", `Background ${bg} has no place set in the legend or settings, so "${short(text)}" runs locally.`, e.id);
    }
    nodes.set(e.id, { id: e.id, el: e, kind, text, role, run: legend.run.get(bg) || null, scope: scopeOf(e), comments: [] });
  }

  // --- Comments go to the shape they point at, are grouped with, or are nearest to.
  const looseComments = [];
  const gap = (a, b) => Math.hypot(
    Math.max(0, a.x - (b.x + b.width), b.x - (a.x + a.width)),
    Math.max(0, a.y - (b.y + b.height), b.y - (a.y + a.height)));
  const targets = [...nodes.values(), ...[...pools.values()].map((p) => Object.assign(p, { el: byId.get(p.id) }))];
  for (const note of notes) {
    const link = arrows.find((a) => a.kind === "note" && (a.from === note.id || a.to === note.id));
    const linked = link && targets.find((t) => t.id === (link.from === note.id ? link.to : link.from));
    const grouped = targets.find((t) => (t.el.groupIds || []).some((g) => (note.groupIds || []).includes(g)));
    const near = targets.filter((t) => (t.el.frameId || null) === (note.frameId || null))
      .map((t) => [gap(note, t.el), t]).sort((a, b) => a[0] - b[0])[0];
    const target = linked || grouped || (near && near[0] <= 150 ? near[1] : null);
    const lines = textOf(note).split("\n").map((l) => l.replace(/^#+\s*/, "").trim()).filter(Boolean);
    (target ? target.comments : looseComments).push(...lines);
  }

  // --- Functions: one scope per frame, plus the main script.
  const scopes = new Map([[null, { id: null, name: "main", title: "" }]]);
  const used = new Set([...nodes.values()].map((n) => n.scope));
  for (const f of frames.values()) {
    if (!used.has(f.id)) continue;
    const name = slug(frameName(f));
    if (!name) report("error", "This frame needs a name: it becomes the function name.", f.id);
    else if ([...scopes.values()].some((s) => s.id && s.name === name)) report("error", `Two frames are named "${frameName(f)}".`, f.id);
    scopes.set(f.id, { id: f.id, name, title: frameName(f) });
  }
  // One frame around everything is just a border, not a function.
  if (!used.has(null) && scopes.size === 2) {
    const only = [...scopes.keys()].find(Boolean);
    for (const n of nodes.values()) n.scope = null;
    scopes.get(null).title = scopes.get(only).title;
    scopes.delete(only);
  }
  if (!nodes.size) report("error", "Nothing to convert: select some shapes connected by arrows.");
  return { nodes, pools, arrows, scopes, looseComments, diagnostics, report, rules };
}

// ---------------------------------------------------------------------------
// 2. MEANING: give every node its statements, and connect nodes into a graph.
// ---------------------------------------------------------------------------

const COMPARE = /^([^\W\d][\w ]*?)\s*(==|!=|<=|>=|=|<|>)\s*(.+?)\s*\??$/u;
const BASH_READONLY = ["UID", "EUID", "PPID", "BASHOPTS", "BASH_VERSINFO", "SHELLOPTS"];

/** "root@$host" -> [{lit:"root@"},{v:"host"}] */
function template(text) {
  const quoted = /^(["'])(.*)\1$/s.exec(text);
  if (quoted) text = quoted[2];
  if (quoted && quoted[1] === "'") return [{ lit: text }];
  const parts = [];
  let last = 0;
  for (const m of text.matchAll(/\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g)) {
    if (m.index > last) parts.push({ lit: text.slice(last, m.index) });
    parts.push({ v: m[1] || m[2] });
    last = m.index + m[0].length;
  }
  if (last < text.length || !parts.length) parts.push({ lit: text.slice(last) });
  return parts;
}

function understand(model) {
  const { nodes, pools, arrows, scopes, report } = model;
  const vars = new Set();      // every variable the script sets
  const functions = new Map(); // name -> { name, stub, text, comments }
  const inputs = new Set();    // variables that can be passed as --options
  const byScopeName = new Map([...scopes.values()].filter((s) => s.id).map((s) => [s.name, s]));
  const poolByName = new Map([...pools.values()].map((p) => [p.name, p]));

  const declare = (name, id) => {
    if (!name) return report("error", "This needs a name made of letters or digits.", id);
    if (poolByName.has(name)) report("error", `"${name}" is both a pool and a variable. Rename one.`, id);
    if (BASH_READONLY.includes(name)) report("error", `"${name}" is reserved by Bash. Rename the variable.`, id);
    vars.add(name);
  };
  const findVar = (text) => {
    const name = varName(text);
    return vars.has(name) ? name : [...vars].find((v) => v.toLowerCase() === name.toLowerCase());
  };
  const stub = (text, node, question) => {
    const name = slug(text) || "step_" + (functions.size + 1);
    if (byScopeName.has(name)) return name;
    if (!functions.has(name)) functions.set(name, { name, text: text.replace(/\s+/g, " "), question, comments: [] });
    const f = functions.get(name);
    const extra = [...node.comments, ...(node.run ? [`Runs on: ${node.run}`] : []), ...(node.reads || []).map((p) => `Reads: ${p.name}`)];
    for (const c of extra) if (!f.comments.includes(c)) f.comments.push(c);
    return name;
  };

  // --- Sort the arrows onto the nodes
  const incoming = new Map();
  for (const n of nodes.values()) Object.assign(n, { out: [], bg: [], fail: [], reads: [], writes: [], lines: parseLines(n.text) });
  for (const a of arrows) {
    if (a.kind === "note") continue;
    const from = nodes.get(a.from), to = nodes.get(a.to);
    const poolFrom = pools.get(a.from), poolTo = pools.get(a.to);
    if (a.kind === "data") {
      if (poolFrom && to) to.reads.push(poolFrom);
      else if (from && poolTo) from.writes.push(poolTo);
      else report("error", "A dashed arrow carries data, so exactly one end must be a pool (dashed rectangle).", a.id);
      continue;
    }
    if (poolFrom || poolTo) { report("error", "A pool is data, not a step. Connect it with a dashed arrow.", a.id); continue; }
    if (!from || !to) continue;
    if (from.scope !== to.scope) { report("error", "This arrow crosses the border of a frame. Call the function by its name instead.", a.id); continue; }
    if (a.kind === "failure") from.fail.push(a);
    else if (a.kind === "background") from.bg.push(a);
    else from.out.push(a);
    if (a.kind === "wait") to.waitBefore = true;
    if (!incoming.has(to.id)) incoming.set(to.id, []);
    incoming.get(to.id).push(a);
  }

  // --- First pass: which variables exist?
  for (const n of nodes.values()) {
    const { lines, prose } = n.lines;
    if (n.kind === "decision") {
      const m = /^(?:for each|pour chaque)\s+(.+?)(?:\s+(?:in|dans)\s+(.+?))?\s*\??$/is.exec(n.text.replace(/\n/g, " "));
      if (m) { n.each = { name: varName(m[1]), from: m[2] }; declare(n.each.name, n.id); }
      continue;
    }
    if (n.kind === "terminal" || n.role === "disabled" || n.role === "todo") continue;
    for (const l of lines) {
      if (l.t === "assign" && n.role !== "check") declare(l.name, n.id);
      if (l.t === "raw") { for (const m of l.code.matchAll(/^([A-Za-z_]\w*)\s*=(?!=)/gm)) declare(m[1], n.id); }
    }
    const isFunction = byScopeName.has(slug(prose));
    if (prose && !isFunction && (n.role === "input" || n.role === "secret") && lines.every((l) => l.t === "prose" || l.t === "comment")) {
      n.names = varName(prose);
      declare(n.names, n.id);
      if (n.role === "input") inputs.add(n.names);
    }
    if (n.role === "input") for (const l of lines) if (l.t === "assign") inputs.add(l.name);
  }
  for (const n of nodes.values()) {
    if (n.kind === "decision" && n.role === "input" && !n.each) {
      n.asks = varName(n.text.replace(/\s*\?+\s*$/, ""));
      declare(n.asks, n.id);
      inputs.add(n.asks);
    }
  }

  const assignment = (l) => {
    if (l.op !== "=") return { k: "set", name: l.name, num: { a: l.name, op: l.op[0], b: l.value } };
    const shell = /^\$\s+(.+)$/s.exec(l.value);
    if (shell) return { k: "capture", name: l.name, cmd: shell[1] };
    const sum = /^([A-Za-z_]\w*)\s*([+*-])\s*(\d+|[A-Za-z_]\w*)$/.exec(l.value);
    if (sum && vars.has(sum[1]) && (/^\d+$/.test(sum[3]) || vars.has(sum[3]))) {
      return { k: "set", name: l.name, num: { a: sum[1], op: sum[2], b: sum[3] } };
    }
    return { k: "set", name: l.name, value: template(l.value) };
  };
  const checkNumber = (s, id) => {
    if (s.num && !/^\d+$/.test(s.num.b) && !vars.has(s.num.b)) report("error", `"${s.num.b}" is neither a whole number nor a known variable.`, id);
    return s;
  };
  const comparison = (name, op, value, id) => {
    if (op === "=") op = "==";
    const parts = template(value);
    if (/[<>]/.test(op) && !(parts.length === 1 && (parts[0].v || /^-?\d+$/.test(parts[0].lit)))) {
      report("error", `"${op}" compares whole numbers or $variables, not "${value}".`, id);
    }
    return { c: "cmp", name, op, value: parts };
  };

  // --- Statements of one step
  function statements(n) {
    const { lines, prose } = n.lines;
    const out = [], id = n.id;
    const fn = byScopeName.get(slug(prose));
    const comments = n.comments.map((text) => ({ k: "comment", text }));
    const title = short(prose || (lines.find((l) => l.t !== "comment") || {}).cmd || n.text);
    const where = n.run ? { on: template(n.run) } : {};

    if (n.role === "disabled") return [...comments, { k: "comment", text: "Disabled in the drawing:" }, ...n.text.split("\n").map((t) => ({ k: "comment", text: "  " + t.trim() }))];
    if (n.role === "todo") return [...comments, ...n.text.split("\n").map((t) => ({ k: "comment", text: t.trim() })), { k: "todo", text: title }];

    for (const l of lines) {
      if (l.t === "shell" && /^(exit|return)\b/.test(l.cmd)) report("error", `To stop the script, end the path with an ellipse such as "exit 1" instead of "$ ${short(l.cmd)}".`, id);
    }
    let seenCode = false;
    for (const l of lines) {
      if (l.t === "prose" && seenCode) report("error", `"${short(l.text)}" follows a command. Start the line with "$", ">" or "#".`, id);
      if (l.t !== "prose" && l.t !== "comment") seenCode = true;
    }
    if (fn && n.run) report("error", `"${short(prose)}" is a frame. Put the background colour on the steps inside it.`, id);
    if (fn && ["input", "secret"].includes(n.role)) report("error", `"${short(prose)}" is a frame. Put this colour on the steps inside it.`, id);

    if (n.role === "input") {
      const choices = n.reads.length ? { pool: n.reads[0].name } : null;
      if (n.names) out.push({ k: "ask", name: n.names, label: prose, choices });
      for (const l of lines) {
        if (l.t === "assign" && l.op === "=") out.push({ k: "ask", name: l.name, label: l.name, choices, fallback: template(l.value) });
        else if (l.t !== "prose" && l.t !== "comment") report("error", "Blue means user input: write only a variable name, or name = default value.", id);
      }
    } else if (n.role === "secret" && n.names) {
      out.push({ k: "secret", name: n.names, label: prose });
    } else if (n.role === "check") {
      const cond = (l) => {
        if (l.t === "shell") return { c: "sh", cmd: l.cmd, ...where };
        if (l.t === "assign" && l.op === "=") return comparison(l.name, "==", l.value, id);
        report("error", "Green means check: use a \"$ command\", name = value, or a sentence.", id);
        return { c: "call", fn: "x" };
      };
      const code = lines.filter((l) => l.t !== "prose" && l.t !== "comment");
      const cmp = !code.length && COMPARE.exec(prose);
      if (cmp && vars.has(varName(cmp[1]))) out.push({ k: "check", cond: comparison(varName(cmp[1]), cmp[2], cmp[3], id), text: title });
      else if (!code.length) out.push({ k: "check", cond: { c: "call", fn: fn ? fn.name : stub(prose, n, true) }, text: title });
      for (const l of code) out.push({ k: "check", cond: cond(l), text: prose || l.cmd || `${l.name} = ${l.value}` });
    } else {
      const quiet = n.role === "secret";
      if (n.role === "destructive") out.push({ k: "confirm", text: title });
      const hasCode = lines.some((l) => l.t !== "prose" && l.t !== "comment");
      if (hasCode && prose) out.unshift({ k: "comment", text: prose });
      for (const l of lines) {
        if (l.t === "comment") out.push({ k: "comment", text: l.text });
        if (l.t === "raw") out.push({ k: "raw", code: l.code });
        if (l.t === "shell") out.push({ k: "sh", cmd: l.cmd, quiet, ...where });
        if (l.t === "assign") {
          const s = checkNumber(assignment(l), id);
          if (quiet && s.k !== "capture") report("error", `The secret "${l.name}" is written in the drawing. Use only its name, or "${l.name} = $ command".`, id);
          out.push(s.k === "capture" ? { ...s, ...where } : s);
        }
      }
      if (!hasCode && prose) out.push({ k: "call", fn: fn ? fn.name : stub(prose, n) });
    }

    // Dashed arrow to a pool: keep the result of the step.
    for (const pool of n.writes) {
      const i = out.length - 1, s = out[i] || {};
      if (s.k === "sh") out[i] = { k: "appendOut", pool: pool.name, cmd: s.cmd, on: s.on };
      else if (["set", "capture", "ask"].includes(s.k)) out.push({ k: "appendVar", pool: pool.name, name: s.name });
      else report("error", `Only a "$ command", a variable or an input can write into the pool "${pool.title}".`, id);
    }
    const isStub = out.length && out[out.length - 1].k === "call" && !fn;
    return [...(isStub ? [] : comments), ...out];
  }

  // --- Decisions
  function decide(n) {
    const id = n.id, text = n.text.replace(/\s+/g, " ").trim(), question = text.replace(/\s*\?+\s*$/, "");
    n.pre = n.comments.map((t) => ({ k: "comment", text: t }));
    if (["disabled", "todo"].includes(n.role)) report("error", `The decision "${short(text)}" can't be ${n.role === "todo" ? "unwritten (orange)" : "disabled (grey)"}: the script needs its answer.`, id);
    else if (!["normal", "input"].includes(n.role)) report("warning", `This colour has no effect on the decision "${short(text)}".`, id);
    if (n.fail.length) report("error", "A decision already has a \"no\" branch, so it can't have a dotted failure arrow.", id);
    const branches = [];
    for (const a of n.out) {
      if (!a.label) report("error", `An arrow leaving "${short(text)}" has no label. Write the answer on it.`, [a.id, id]);
      const labels = a.label.split(",").map((s) => s.trim()).filter(Boolean);
      branches.push({ labels, lower: labels.map((l) => l.toLowerCase()), to: a.to, arrow: a.id });
    }
    const seen = new Set();
    for (const l of branches.flatMap((b) => b.lower)) {
      if (seen.has(l)) report("error", `Two arrows leaving "${short(text)}" are labelled "${l}".`, id);
      seen.add(l);
    }
    const { words } = model.rules;
    const pick = (list) => branches.find((b) => b.lower.length === 1 && list.includes(b.lower[0]));

    if (n.each) {
      const each = pick(words.each), done = pick(words.done);
      if (!each || branches.length > (done ? 2 : 1)) report("error", `The loop "${short(text)}" needs an "each" arrow and, optionally, a "done" arrow.`, id);
      const shell = n.each.from && /^\$\s+(.+)$/.exec(n.each.from);
      const pool = n.each.from ? poolByName.get(poolName(n.each.from)) : n.reads[0];
      if (shell) {
        const list = n.each.name + "_list";
        n.pre.push({ k: "poolset", name: list }, { k: "appendOut", pool: list, cmd: shell[1], ...(n.run ? { on: template(n.run) } : {}) });
        model.extraPools.add(list);
        n.each.pool = list;
      } else if (pool) n.each.pool = pool.name;
      else report("error", `The loop "${short(text)}" has no pool. Connect one with a dashed arrow, or write "for each x in pool".`, id);
      n.branch = { type: "each", each: each && each.to, done: done && done.to };
      return;
    }

    const yes = pick(words.yes), no = pick(words.no) || (yes && pick(words.else));
    const shell = /^\$\s+(.+)$/s.exec(n.text);
    const where = n.run ? { on: template(n.run) } : {};
    const cmp = !shell && !n.asks && COMPARE.exec(question);
    const need = (name) => { // used but never set: becomes an input of the script
      if (vars.has(name)) return;
      model.implicit.add(name);
      report("info", `"${name}" is never set in the drawing, so the script asks for it (or takes --${name.replace(/_/g, "-")}).`, id);
    };
    if (yes || no || (branches.length < 2 && cmp)) {
      if (!yes || !no || branches.length !== 2) {
        report("error", `"${short(text)}" needs exactly two arrows, "yes" and "no".`, id);
        return;
      }
      let cond;
      if (shell) cond = { c: "sh", cmd: shell[1], ...where };
      else if (cmp) {
        const name = findVar(cmp[1]) || varName(cmp[1]);
        need(name);
        cond = comparison(name, cmp[2], cmp[3], id);
        if (model.implicit.has(name)) n.pre.push({ k: "ask", name, label: cmp[1], once: true });
      } else if (n.asks) {
        cond = { c: "truthy", name: n.asks };
        n.pre.push({ k: "ask", name: n.asks, label: question, choices: { list: ["yes", "no"] } });
      } else if (findVar(question)) cond = { c: "truthy", name: findVar(question) };
      else {
        const name = stub(question, n, true);
        if (functions.has(name)) n.pre = [];
        cond = { c: "call", fn: name };
      }
      n.branch = { type: "if", cond, yes: yes.to, no: no.to };
      return;
    }

    if (cmp) report("error", `"${short(text)}" is a yes/no question, but its arrows say something else.`, id);
    if (branches.length < 2) { report("error", `The decision "${short(text)}" needs at least two labelled arrows.`, id); return; }
    const other = pick(words.else);
    const cases = branches.filter((b) => b !== other).map((b) => ({ values: b.labels, to: b.to }));
    let name;
    if (shell) {
      name = "answer";
      declare(name, id);
      n.pre.push({ k: "capture", name, cmd: shell[1], ...where });
    } else {
      name = n.asks || findVar(question) || varName(question);
      if (!name) { report("error", "This decision needs a name made of letters or digits.", id); return; }
      if (!n.asks) need(name);
      if (n.asks || model.implicit.has(name)) {
        n.pre.push({ k: "ask", name, label: question, once: !n.asks, choices: other ? null : { list: cases.flatMap((c) => c.values) } });
      }
    }
    n.branch = { type: "switch", name, cases, other: other && other.to };
  }

  model.implicit = new Set();
  model.extraPools = new Set();

  // --- Background arrows: launch the target, then carry on.
  let virtual = 0;
  const single = (n) => {
    const targets = [...new Set(n.out.map((a) => a.to))];
    if (targets.length > 1) {
      report("error", `"${short(n.text) || "Start"}" has several ways out but asks no question. Add a diamond, and label its arrows.`, [n.id]);
    }
    return targets[0];
  };
  const launchable = (a, from) => {
    const t = nodes.get(a.to);
    if (incoming.get(t.id).some((x) => x.kind !== "background")) report("error", `"${short(t.text)}" is started both normally and in the background. Use one kind of arrow.`, t.id);
    if (["terminal", "decision"].includes(t.kind)) report("error", "Only a step can run in the background. Put the rest in a frame and call it.", t.id);
    if (t.fail.length || t.bg.length || t.writes.length) report("error", `"${short(t.text)}" runs in the background, so it can't have dotted, circle or dashed outgoing arrows. Put it in a frame.`, t.id);
    if (from.out.length && from.kind !== "decision" && t.out.some((x) => x.kind !== "wait")) {
      report("error", `"${short(t.text)}" runs alongside another path. Join them with a bar-headed arrow.`, t.id);
    }
    t.launched = true;
    return t;
  };
  const common = (targets, id) => {
    const next = [...new Set(targets.map(single))];
    if (next.length > 1) report("error", "These background steps continue to different places. Join them on the same step.", id);
    return next[0];
  };
  for (const n of [...nodes.values()]) {
    if (!n.bg.length) continue;
    if (n.kind === "decision") {
      const groups = new Map();
      for (const a of n.bg) groups.set(a.label, [...(groups.get(a.label) || []), a]);
      for (const [label, group] of groups) {
        const targets = group.map((a) => launchable(a, n));
        const v = { id: "virtual" + ++virtual, kind: "noop", text: "", scope: n.scope, comments: [], out: [], fail: [], launch: targets.map((t) => t.id), next: common(targets, n.id) };
        nodes.set(v.id, v);
        n.out.push({ id: group[0].id, to: v.id, label });
      }
    } else {
      const targets = n.bg.map((a) => launchable(a, n));
      n.launch = targets.map((t) => t.id);
      if (!n.out.length) n.next = common(targets, n.id);
    }
  }

  // --- Second pass: meaning of every node
  const order = [...nodes.values()];
  for (const n of order.filter((x) => x.kind === "decision")) decide(n);
  for (const name of model.implicit) { vars.add(name); inputs.add(name); }
  for (const n of order) {
    if (n.kind === "decision") continue;
    if (n.next === undefined) n.next = single(n);
    if (n.kind === "noop") { n.steps = []; continue; }
    if (n.kind === "terminal") {
      n.steps = [];
      const isEnd = (incoming.get(n.id) || []).length > 0;
      if (!isEnd) { n.start = true; continue; }
      if (n.next) report("error", "This ellipse is in the middle of the flow. Use a rectangle for steps.", n.id);
      const code = /\bexit\s+(\d+)\b|^(\d+)$|\((\d+)\)/i.exec(n.text);
      if (code) n.exit = Number(code[1] || code[2] || code[3]);
      else if (/\b(fail\w*|error|abort\w*|erreur|echec|échec)/i.test(n.text)) n.exit = 1;
      if (n.exit > 255) report("error", "An exit code goes from 0 to 255.", n.id);
      continue;
    }
    n.steps = statements(n);
    if (n.fail.length > 1) report("error", "Only one dotted failure arrow per step.", n.id);
    if (n.fail.length) {
      n.onFail = n.fail[0].to;
      if (!n.steps.some((s) => ["sh", "call", "check", "capture", "appendOut", "raw"].includes(s.k))) report("error", `"${short(n.text)}" can't fail, so its dotted arrow has no meaning.`, n.id);
    }
    if (n.launched && n.steps.some((s) => !["sh", "call", "todo", "confirm", "comment"].includes(s.k))) {
      report("error", `Only commands and named steps can run in the background, not "${short(n.text)}".`, n.id);
    }
  }
  // Implicit inputs discovered late still need their question before the decision.
  model.vars = vars; model.inputs = inputs; model.functions = functions;
  model.usesBackground = order.some((n) => n.launch);
  return model;
}

// ---------------------------------------------------------------------------
// 3. STRUCTURE: free-form arrows -> nested if / switch / loops.
//    A step where several paths meet is written once, after the branch.
// ---------------------------------------------------------------------------

function structure(model) {
  const { nodes, scopes, report } = model;
  const taken = new Set(["main", ...model.functions.keys(), ...[...scopes.values()].map((s) => s.name), ...model.vars]);
  const result = [];
  for (const scope of scopes.values()) {
    const own = [...nodes.values()].filter((n) => n.scope === scope.id);
    if (!own.length) continue;
    const entry = findEntry(own, scope, report);
    if (!entry) continue;
    try {
      const { body, outlines } = structureScope(entry, own, nodes, report, taken);
      result.push({ name: scope.name, title: scope.id ? scope.title : entry.kind === "terminal" ? entry.text : scope.title, body, main: !scope.id });
      for (const o of outlines) result.push({ ...o, main: false });
    } catch (e) {
      if (!e.diagram) throw e;
      report("error", e.message, e.ids);
    }
  }
  if (!result.some((f) => f.main) && !model.diagnostics.some((d) => d.level === "error")) {
    report("error", "Nothing starts the script: all shapes are inside frames. Add at least one shape outside that calls a function.");
  }
  return result;
}

const successors = (n) => {
  if (n.exit !== undefined) return [];
  if (n.branch) {
    const b = n.branch;
    const list = b.type === "each" ? [b.each, b.done] : b.type === "if" ? [b.yes, b.no] : [...b.cases.map((c) => c.to), b.other];
    return [...new Set(list.filter(Boolean))];
  }
  return [...new Set([n.next, n.onFail].filter(Boolean))];
};

function reach(from, next, blocked) {
  const seen = new Set(), todo = [].concat(from).filter((x) => x && x !== blocked);
  while (todo.length) {
    const id = todo.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const s of next(id)) if (s !== blocked) todo.push(s);
  }
  return seen;
}

function findEntry(own, scope, report) {
  const place = scope.id ? `In the frame "${scope.title}": ` : "";
  const targets = new Set(own.flatMap((n) => [...successors(n), ...(n.launch || [])]));
  const starts = own.filter((n) => n.start);
  const roots = own.filter((n) => !targets.has(n.id));
  const isolated = own.length > 1 ? roots.filter((n) => !successors(n).length && !n.launch && !n.start) : [];
  let candidates = starts.length ? starts : roots.filter((n) => !isolated.includes(n));
  // A script may begin directly with its only "for each" loop.
  if (!candidates.length) {
    const each = own.filter((n) => n.branch && n.branch.type === "each");
    if (each.length === 1) candidates = each;
  }
  if (candidates.length !== 1) {
    report("error", candidates.length
      ? `${place}${candidates.length} different starting points. Keep one, or mark it with an ellipse.`
      : `${place}no starting point. Add an ellipse with an arrow to the first step.`, (candidates.length ? candidates : own).map((n) => n.id));
    return null;
  }
  for (const n of isolated) report("warning", `${place}"${short(n.text)}" is not connected to anything and was ignored.`, n.id);
  const map = new Map(own.map((n) => [n.id, n]));
  const reached = reach(candidates[0].id, (id) => [...successors(map.get(id)), ...(map.get(id).launch || [])]);
  const lost = own.filter((n) => !reached.has(n.id) && !isolated.includes(n));
  if (lost.length) report("error", `${place}${lost.length} step(s) can never be reached: ${lost.map((n) => `"${short(n.text)}"`).join(", ")}.`, lost.map((n) => n.id));
  return candidates[0];
}

/** For each node, the closest node that every (non-aborting) path must cross. */
function meetingPoints(ids, next, isAbort) {
  const all = new Set(ids), post = new Map();
  for (const id of ids) post.set(id, null); // null = "no path finishes" (top)
  for (let changed = true; changed;) {
    changed = false;
    for (const id of [...ids].reverse()) {
      const nexts = next(id).filter((s) => all.has(s));
      let set = null;
      if (!nexts.length) set = isAbort(id) ? null : new Set();
      for (const s of nexts) {
        const p = post.get(s);
        if (p) set = set ? new Set([...set].filter((x) => p.has(x))) : new Set(p);
      }
      if (set) set.add(id);
      const old = post.get(id);
      if ((old ? old.size : -1) !== (set ? set.size : -1)) { post.set(id, set); changed = true; }
    }
  }
  return (id) => {
    const mine = post.get(id);
    if (!mine) return null;
    return [...mine].find((p) => p !== id && post.get(p) && post.get(p).size === mine.size - 1) || null;
  };
}

function structureScope(entry, own, nodes, report, taken) {
  const fail = (message, ids) => { throw Object.assign(new Error(message), { diagram: true, ids: [].concat(ids || []) }); };
  const next = (id) => successors(nodes.get(id));

  // A path that simply stops inside "for each" goes on with the next item.
  const loopsEach = own.filter((n) => n.branch && n.branch.type === "each")
    .map((n) => [reach(n.branch.each, next, n.id).size, n]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  for (const h of loopsEach) {
    const after = reach(h.branch.done, next, h.id);
    for (const id of reach(h.branch.each, next, h.id)) {
      const n = nodes.get(id);
      if (after.has(id) || n.exit !== undefined || n.kind === "terminal") continue;
      if (n.branch) { if (n.branch.type === "each" && !n.branch.done) n.branch.done = h.id; } else if (!n.next) n.next = h.id;
    }
  }

  // --- Reading order and loops
  const order = [], back = [], state = new Map();
  (function visit(id) {
    state.set(id, 1);
    for (const s of next(id)) {
      if (state.get(s) === 1) back.push([id, s]);
      else if (!state.has(s)) visit(s);
    }
    state.set(id, 2);
    order.unshift(id);
  })(entry.id);

  const before = new Map(order.map((id) => [id, []]));
  for (const id of order) for (const s of next(id)) before.get(s).push(id);
  const loops = new Map();
  for (const n of loopsEach) if (state.has(n.id)) loops.set(n.id, new Set([n.id]));
  for (const [from, head] of back) {
    if (!loops.has(head)) loops.set(head, new Set([head]));
    for (const id of reach(from, (x) => before.get(x), head)) loops.get(head).add(id);
  }
  const globalMeet = meetingPoints(order, next, (id) => nodes.get(id).exit !== undefined);
  const follow = new Map();
  for (const [head, body] of loops) {
    for (const id of body) {
      if (id !== head && (id === entry.id || before.get(id).some((p) => !body.has(p)))) {
        fail(`The loop around "${short(nodes.get(head).text)}" is entered from two places. Enter it only at its first step, or put it in a frame.`, [head, id]);
      }
    }
    const b = nodes.get(head).branch;
    if (b && b.type === "each") {
      if (b.done && body.has(b.done)) fail(`The "done" arrow of "${short(nodes.get(head).text)}" leads back into its own loop.`, head);
      follow.set(head, b.done || null);
      continue;
    }
    const exits = [...new Set([...body].flatMap(next).filter((s) => !body.has(s)))];
    if (!exits.length) report("warning", `The loop around "${short(nodes.get(head).text)}" never ends.`, head);
    let f = exits.length === 1 ? exits[0] : globalMeet(head);
    while (f && body.has(f)) f = globalMeet(f);
    follow.set(head, f || null);
  }

  // Inside its own loop, the head is a normal node: "@id" stands for that visit.
  const real = (id) => id.replace(/^@/, "");
  const eachOf = (n) => n.branch && n.branch.type === "each";

  function region(start, stops, inLoop, outerStops) {
    const localNext = (id) => {
      if (stops.has(id)) return [];
      if (id[0] !== "@" && loops.has(id)) return [follow.get(id)].filter(Boolean);
      return next(real(id));
    };
    const ids = [...reach(start, localNext)];
    const isAbort = (id) => {
      if (stops.has(id)) return stops.get(id) === "break";
      const n = nodes.get(real(id));
      if (n.exit !== undefined) return true;
      if (id[0] !== "@" && loops.has(id) && !eachOf(n)) return true;
      return inLoop;
    };
    return { start, stops, inLoop, outerStops, meet: meetingPoints(ids, localNext, isAbort) };
  }

  const shared = new Map(), inline = new Set();
  let count, bodies, total;

  const size = (list) => list.reduce((a, s) => a + (s.k === "comment" ? 0 : 1)
    + ["then", "else", "body", "ok", "fail"].reduce((b, k) => b + (s[k] ? size(s[k]) : 0), 0)
    + (s.cases || []).reduce((b, c) => b + size(c.body), 0), 0);
  const jumps = (list, depth = 0) => list.some((s) => s.k === "return" || (s.k === "break" && !depth)
    || ["then", "else", "ok", "fail"].some((k) => s[k] && jumps(s[k], depth))
    || (s.body && jumps(s.body, depth + 1)) || (s.cases || []).some((c) => jumps(c.body, depth)));

  function emit(id, stop, ctx, skipShared) {
    const out = [];
    while (id) {
      if (id === stop) return out;
      if (ctx.stops.has(id)) { if (ctx.stops.get(id) === "break") out.push({ k: "break" }); return out; }
      if (ctx.outerStops.has(id)) fail("An arrow jumps out of two loops at once. Put the inner loop in a frame and call it.", id);
      const n = nodes.get(real(id)), first = skipShared;
      skipShared = false;
      if (shared.has(id) && !first) {
        const after = ctx.meet(id), key = String(after);
        if (!bodies.has(id)) bodies.set(id, { key, ctx, body: emit(id, after, ctx, true) });
        const b = bodies.get(id);
        if (b.key !== key || jumps(b.body) || size(b.body) <= 1) { inline.add(id); throw { retry: true }; }
        out.push({ k: "call", fn: shared.get(id) });
        id = after;
        continue;
      }
      count.set(real(id), (count.get(real(id)) || 0) + 1);
      if (++total > 4000) fail("This drawing is too tangled to turn into readable code. Move parts of it into frames.", id);

      const isLoop = id[0] !== "@" && loops.has(id);
      if (n.waitBefore && (!isLoop || eachOf(n))) out.push({ k: "wait" });
      if (isLoop) {
        const f = follow.get(id);
        const stops = new Map([[id, "continue"]]);
        if (f && !stops.has(f)) stops.set(f, "break");
        const outer = new Set([...ctx.outerStops, ...ctx.stops.keys()]);
        for (const s of stops.keys()) outer.delete(s);
        if (eachOf(n)) {
          out.push(...n.pre);
          const start = n.branch.each;
          const body = start === id ? [] : emit(start, null, region(start, stops, true, outer));
          out.push({ k: "foreach", name: n.each.name, pool: n.each.pool, body });
        } else {
          out.push(tidyLoop(emit("@" + id, null, region("@" + id, stops, true, outer))));
        }
        if (!f && ctx.inLoop && eachOf(n)) out.push({ k: "return" });
        id = f;
        continue;
      }
      if (n.exit !== undefined) { out.push({ k: "exit", code: n.exit, text: n.text.replace(/\s+/g, " ") }); return out; }
      if (n.branch) {
        const b = n.branch, meet = ctx.meet(id);
        const path = (to) => emit(to, meet, ctx);
        out.push(...n.pre);
        if (b.type === "if") out.push({ k: "if", cond: b.cond, then: path(b.yes), else: path(b.no) });
        else out.push({ k: "switch", name: b.name, cases: b.cases.map((c) => ({ values: c.values, body: path(c.to) })), else: b.other ? path(b.other) : null });
        if (!meet) return out;
        id = meet;
        continue;
      }
      if (n.onFail) {
        const meet = ctx.meet(id);
        const first = n.steps.findIndex((s) => s.k !== "comment" && s.k !== "confirm");
        const path = (to) => (to ? emit(to, meet, ctx) : ctx.inLoop ? [{ k: "return" }] : []);
        out.push(...n.steps.slice(0, first));
        out.push({ k: "try", steps: n.steps.slice(first), ok: path(n.next), fail: path(n.onFail) });
        if (!meet) return out;
        id = meet;
        continue;
      }
      out.push(...n.steps);
      for (const t of n.launch || []) {
        for (const s of nodes.get(t).steps) out.push(["sh", "call", "todo"].includes(s.k) ? { k: "start", step: s } : s);
      }
      if (!n.next && ctx.inLoop) out.push({ k: "return" });
      id = n.next;
    }
    return out;
  }

  for (;;) {
    count = new Map(); bodies = new Map(); total = 0;
    let body;
    try { body = emit(entry.id, null, region(entry.id, new Map(), false, new Set())); }
    catch (e) { if (!e.retry) throw e; for (const id of inline) shared.delete(id); continue; }
    const again = order.find((id) => count.get(id) > 1 && !shared.has(id) && !inline.has(id)
      && nodes.get(id).kind !== "terminal" && nodes.get(id).kind !== "noop");
    if (!again) {
      const copied = [...inline].filter((id) => count.get(id) > 1 && (nodes.get(id).branch || loops.has(id)));
      if (copied.length) report("info", `${copied.length} step(s) reached from several places inside a loop are repeated in the code. A frame would avoid it.`, copied);
      return { body, outlines: [...bodies].map(([id, b]) => ({ name: shared.get(id), title: `Shared steps from "${short(nodes.get(id).text)}"`, body: b.body })) };
    }
    let name = "from_" + (slug(nodes.get(again).text.split("\n")[0].replace(/^[$>#]\s*/, "")).slice(0, 40) || "step");
    while (taken.has(name)) name += "_2";
    taken.add(name);
    shared.set(again, name);
  }
}

/** while true { if (c) {...} else break } -> while c {...} */
function tidyLoop(body) {
  const head = body[0];
  const only = (list) => list.length === 1 && list[0].k === "break";
  if (head && head.k === "if") {
    if (only(head.else)) return { k: "while", cond: head.cond, body: [...head.then, ...body.slice(1)] };
    if (only(head.then)) return { k: "while", cond: { c: "not", x: head.cond }, body: [...head.else, ...body.slice(1)] };
  }
  return { k: "loop", body };
}

// ---------------------------------------------------------------------------
// 4. GENERATE: one structure, three languages.
// ---------------------------------------------------------------------------

const HELPERS = ["main", "sh", "capture", "succeeds", "attempt", "ask", "confirm", "todo", "die", "start", "wait_jobs", "is_yes", "text",
  "number", "env", "read_secret", "append", "remote", "on_error", "parse_args", "usage", "StepError", "options", "jobs", "INPUTS",
  "bash", "ssh", "execute", "readLine", "readSecret", "waitJobs", "works", "isYes", "parseArgs", "read_line", "pool_", "whole", "find_bash", "findBash", "shutil", "isTTY"];
const BASH_WORDS = `if then else elif fi case esac for select while until do done in function time coproc alias bg bind break builtin
  caller cd command compgen complete continue declare dirs disown echo enable eval exec exit export false fc fg getopts hash help history
  jobs kill let local logout mapfile popd printf pushd pwd read readarray readonly return set shift shopt source suspend test times trap
  true type typeset ulimit umask unalias unset wait stty`.split(/\s+/);
const PY_WORDS = `False None True and as assert async await break class continue def del elif else except finally for from global if import
  in is lambda nonlocal not or pass raise return try while with yield match int str list dict set print open input len getpass os re shlex
  subprocess sys concurrent futures range type`.split(/\s+/);
const JS_WORDS = `await break case catch class const continue debugger default delete do else enum export extends false finally for function if
  implements import in instanceof interface let new null package private protected public return static super switch this throw true try
  typeof var void while with yield undefined arguments eval process String Number console Map Set Error Promise spawn spawnSync readSync
  Buffer Atomics`.split(/\s+/);

function generate(model, functions, language) {
  const { report } = model;
  const pools = [...model.pools.values()].map((p) => ({ name: p.name, items: p.items, comments: p.comments }));
  for (const name of model.extraPools) pools.push({ name, items: [], comments: [] });
  const poolNames = new Set(pools.map((p) => p.name));
  const known = new Set([...model.vars, ...poolNames]);
  const main = functions.find((f) => f.main);
  const stubs = [...model.functions.values()];

  // --- Walk every statement once, to know what the script needs.
  const walk = (list, visit) => {
    for (const s of list) {
      visit(s);
      if (s.step) visit(s.step);
      for (const k of ["then", "else", "body", "ok", "fail", "steps"]) if (s[k]) walk(s[k], visit);
      for (const c of s.cases || []) walk(c.body, visit);
    }
  };
  const uses = new Set(), commands = [];
  const condsOf = (s) => { const r = []; let c = s.cond; while (c) { r.push(c); c = c.x; } return r; };
  for (const f of functions) {
    walk(f.body, (s) => {
      uses.add(s.k);
      if (s.quiet) uses.add("quiet");
      if (s.on) uses.add("remote");
      if (s.cmd) commands.push(s.cmd);
      for (const c of condsOf(s)) { uses.add("cond-" + c.c); if (c.on) uses.add("remote"); if (c.cmd) commands.push(c.cmd); }
    });
  }
  if (stubs.length) uses.add("todo");
  if (uses.has("switch") || uses.has("ask") || uses.has("secret") || uses.has("check")) uses.add("die");

  // --- Safe names: never shadow a keyword, a helper, or a command used in the drawing.
  const words = new Set(commands.join("\n").match(/[A-Za-z_][\w-]*/g) || []);
  const reserved = new Set([...HELPERS, ...BASH_WORDS, ...PY_WORDS, ...JS_WORDS]);
  const fnNames = new Map();
  for (const f of [...functions, ...stubs]) {
    let name = f.name;
    if (!f.main) while (reserved.has(name) || words.has(name) || known.has(name) || [...fnNames.values()].includes(name)) name += "_step";
    fnNames.set(f.name, name);
  }
  const own = new Set(language === "python" ? [...HELPERS, ...PY_WORDS] : language === "javascript" ? [...HELPERS, ...JS_WORDS] : []);
  const v = (name) => (own.has(name) ? name + "_" : name);
  const fn = (name) => fnNames.get(name);
  const varsIn = (cmd) => [...new Set([...cmd.matchAll(/\$\{?[#!]?([A-Za-z_]\w*)/g)].map((m) => m[1]).filter((n) => known.has(n)))];

  if (language !== "bash") {
    for (const c of new Set(commands)) {
      if (/^(cd|export|source|\.|alias|umask|set|shopt)\s/.test(c) && !/&&|;|\n/.test(c)) {
        report("warning", `"$ ${short(c)}" only affects its own line in ${LANGUAGES[language].label}, because each command gets a new shell. Combine them: "$ cd folder && command".`);
      }
    }
  }

  // --- Background functions share variables in Python and JavaScript, but not in Bash.
  if (language !== "bash") {
    for (const f of functions) walk(f.body, (s) => {
      if (s.k !== "start" || s.step.k !== "call") return;
      const target = functions.find((x) => x.name === s.step.fn);
      if (!target) return;
      const seen = new Set();
      (function scan(g) {
        if (!g || seen.has(g)) return;
        seen.add(g);
        walk(g.body, (t) => {
          if (["set", "ask", "capture", "secret", "foreach", "poolset", "appendOut", "appendVar"].includes(t.k)) {
            report("error", `The function "${target.title}" runs in the background and changes "${t.name || t.pool}", which is unsafe in ${language === "python" ? "Python" : "JavaScript"}. Generate Bash, or run it normally.`);
          }
          if (t.fn) scan(functions.find((x) => x.name === t.fn));
          for (const c of condsOf(t)) if (c.fn) scan(functions.find((x) => x.name === c.fn));
        });
        const loopVars = new Set();
        for (const h of functions) walk(h.body, (t) => { if (t.k === "foreach") loopVars.add(t.name); });
        walk(g.body, (t) => {
          for (const name of [...varsIn(t.cmd || ""), t.name, ...condsOf(t).flatMap((c) => [c.name, ...varsIn(c.cmd || "")])]) {
            if (loopVars.has(name)) report("error", `The function "${target.title}" runs in the background and reads the loop variable "${name}", which may already have changed in ${language === "python" ? "Python" : "JavaScript"}. Generate Bash, or use a "$ command" directly.`);
          }
        });
      })(target);
    });
  }

  const ctx = { model, functions, stubs, pools, poolNames, known, main, uses, walk, condsOf, v, fn, varsIn, report,
    inputs: [...model.inputs], vars: [...model.vars],
    title: (main && main.title || "Script").replace(/\s+/g, " ") };
  return { bash: toBash, python: toPython, javascript: toJavaScript }[language](ctx);
}

const indent = (lines, by) => lines.map((l) => (l ? by + l : l));
const option = (name) => "--" + name.replace(/_/g, "-");

// ----------------------------------------------------------------- Bash ----
function toBash(x) {
  const { uses } = x;
  const q = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : "'" + s.replace(/'/g, "'\\''") + "'");
  const tpl = (parts) => (parts.every((p) => p.v === undefined) ? q(parts.map((p) => p.lit).join(""))
    : '"' + parts.map((p) => (p.v ? "${" + p.v + "}" : p.lit.replace(/[\\"$`]/g, "\\$&"))).join("") + '"');
  const block = (cmd) => ["{", ...indent(cmd.split("\n"), "  "), "}"].join("\n");
  const plain = (cmd) => !/[;#\n]|&\s*$/.test(cmd);
  const words = (s) => s.replace(/\$\{(\w+)\}/g, "$$$1");

  // Bash ignores errors inside a function used as a condition, so those
  // functions must hand every failure back explicitly ("|| return").
  const guarded = new Set();
  const mark = (name) => {
    if (guarded.has(name)) return;
    guarded.add(name);
    const f = x.functions.find((g) => g.name === name);
    if (f) x.walk(f.body, (s) => { if (s.fn) mark(s.fn); });
  };
  for (const f of x.functions) x.walk(f.body, (s) => {
    for (const c of x.condsOf(s)) if (c.fn) mark(c.fn);
    if (s.k === "try") for (const t of s.steps) if (t.fn) mark(t.fn);
    if (s.k === "start" && s.step.fn) mark(s.step.fn);
  });

  const command = (s) => {
    if (s.on) {
      return ["remote", tpl(s.on), q(s.cmd), ...x.varsIn(s.cmd)].join(" ");
    }
    return s.cmd;
  };
  const simple = (s, inTest) => { // one statement as a single command
    switch (s.k) {
      case "sh": {
        const c = command(s);
        if (s.quiet) return (s.on ? c : block(c)) + " >/dev/null 2>&1";
        return (inTest && !s.on && !plain(c)) ? block(c) : c;
      }
      case "raw": return inTest ? block(s.code) : s.code;
      case "call": return x.fn(s.fn);
      case "capture": return `${s.name}=$(${s.on || plain(s.cmd) ? command(s) : "\n" + s.cmd + "\n"})`;
      case "appendOut": return `_out=$(${s.on || plain(s.cmd) ? command(s) : "\n" + s.cmd + "\n"}) && append ${s.pool} "$_out"`;
      case "appendVar": return `${s.pool}+=("$${s.name}")`;
      case "set": return s.num ? `${[s.num.a, s.num.b].filter((t) => !/^\d+$/.test(t)).map((t) => `whole "$${t}" && `).join("")}${s.name}=$((${s.num.a} ${s.num.op} ${s.num.b}))` : `${s.name}=${tpl(s.value)}`;
      case "todo": return `todo ${q(s.text)}`;
      case "check": return `${cond(s.cond)} || die ${q("Check failed: " + s.text)}`;
      case "secret": return `read_secret ${s.name} ${q(s.label)}`;
      case "confirm": return `confirm ${q(s.text)}`;
      case "poolset": return `${s.name}=()`;
      case "ask": {
        const choices = !s.choices ? [] : s.choices.pool ? [`"\${${s.choices.pool}[@]}"`] : s.choices.list.map(q);
        const call = [`ask ${s.name}`, q(s.label), s.fallback ? tpl(s.fallback) : "''", ...choices].join(" ");
        return s.once ? `[[ -n \${${s.name}+set} ]] || ${call}` : call;
      }
      default: return null;
    }
  };
  const tested = (s) => (s.k === "check" ? cond(s.cond) : simple(s, true));
  function cond(c, negated) {
    const not = negated ? "! " : "";
    if (c.c === "not") return cond(c.x, !negated);
    if (c.c === "truthy") return `${not}is_yes "$${c.name}"`;
    if (c.c === "call") return not + x.fn(c.fn);
    if (c.c === "sh") {
      if (/;|\n/.test(c.cmd)) x.report("warning", `In "${short(c.cmd)}", Bash only tests the result of the last command.`);
      return not + (c.on ? command(c) : plain(c.cmd) && !(/[|&]/.test(c.cmd)) ? c.cmd : block(c.cmd));
    }
    const op = { "<": "-lt", ">": "-gt", "<=": "-le", ">=": "-ge" }[c.op];
    const value = tpl(c.value);
    if (op) return `whole "$${c.name}"${c.value[0].v ? ` ${value}` : ""} && [[ ${not}$${c.name} ${op} ${value} ]]`;
    return `[[ $${c.name} ${negated ? (c.op === "==" ? "!=" : "==") : c.op} ${value} ]]`;
  }
  function render(list, guard) {
    const out = [], add = (...l) => out.push(...l.flatMap((s) => s.split("\n")));
    const inner = (body) => { const r = render(body, guard); return indent(r.some((l) => !l.startsWith("#")) ? r : [...r, ":"], "  "); };
    for (const s of list) {
      switch (s.k) {
        case "comment": add("# " + s.text); break;
        case "wait": add("wait_jobs"); break;
        case "break": add("break"); break;
        case "return": add("return 0"); break;
        case "exit": add(...(s.code ? [`echo ${q(s.text)} >&2`] : []), `exit ${s.code}`); break;
        case "start": add(`${s.step.k === "sh" && !s.step.on && !s.step.quiet && /[|&;#\n]/.test(s.step.cmd) ? block(s.step.cmd) : simple(s.step)} &`, "_jobs+=($!)"); break;
        case "if":
          if (!s.then.length && s.else.length) out.push(`if ${cond(s.cond, true)}; then`, ...inner(s.else), "fi");
          else {
            add(`if ${cond(s.cond)}; then`); out.push(...inner(s.then));
            if (s.else.length) out.push("else", ...inner(s.else));
            out.push("fi");
          }
          break;
        case "switch":
          out.push(`case "$${s.name}" in`);
          for (const c of s.cases) out.push(`  ${c.values.map((t) => tpl(template(t))).join(" | ")})`, ...indent(inner(c.body), "  "), "    ;;");
          out.push("  *)", ...indent(s.else ? inner(s.else) : [`  die "Unexpected ${s.name}: $${s.name}"`], "  "), "    ;;", "esac");
          break;
        case "try": {
          const test = s.steps.filter((t) => t.k !== "comment").map(tested).join(" && ");
          if (!s.ok.length) { add(`if ! { ${test}; }; then`.replace(/^if ! \{ ([\w ./:@=-]+); \}; then$/, "if ! $1; then")); out.push(...inner(s.fail), "fi"); }
          else { add(`if ${test}; then`); out.push(...inner(s.ok)); if (s.fail.length) out.push("else", ...inner(s.fail)); out.push("fi"); }
          break;
        }
        case "foreach": out.push(`for ${s.name} in "\${${s.pool}[@]}"; do`, ...inner(s.body), "done"); break;
        case "loop": out.push("while true; do", ...inner(s.body), "done"); break;
        case "while": add(`while ${cond(s.cond)}; do`); out.push(...inner(s.body), "done"); break;
        default: {
          const g = guard && ["sh", "call", "capture", "appendOut"].includes(s.k);
          if (g && s.cmd && /;|\n/.test(s.cmd)) x.report("warning", `In "${short(s.cmd)}", Bash only checks the result of the last command here.`);
          add(simple(s, g) + (g ? " || return" : ""));
        }
      }
    }
    return out;
  }

  const o = ["#!/usr/bin/env bash", "# " + x.title, "# Generated from an Excalidraw schema.", "set -euo pipefail", ""];
  if (x.pools.length) {
    for (const p of x.pools) o.push(...p.comments.map((c) => "# " + c), `${p.name}=(${p.items.map(q).join(" ")})`);
    o.push("");
  }
  // A secret named in upper case may legitimately come from the environment.
  const secrets = new Set();
  for (const f of x.functions) x.walk(f.body, (s) => { if (s.k === "secret") secrets.add(s.name); });
  const clean = x.vars.filter((n) => !(secrets.has(n) && n === n.toUpperCase()));
  if (clean.length) o.push("# Start clean: don't inherit these from the environment.", `unset -v ${clean.join(" ")}`, "");
  if (uses.has("start")) o.push("_jobs=()");
  o.push("_assume_yes=false", "_skip_todo=false", "declare -A _args=()", "");

  o.push("# --- Helpers ---", 'die() { echo "$*" >&2; exit 1; }', "",
    "on_error() {", "  local _status=$?", "  # Only report once, from the main shell.", '  if (( BASH_SUBSHELL == 0 )); then echo "Stopped: this failed (exit $_status): $1" >&2; exit 1; fi', "}",
    "set -E", "trap 'on_error \"$BASH_COMMAND\"' ERR", "");
  o.push("# Bash can run code hidden in a \"number\", so check that it really is one.", "whole() {", "  local _value", '  for _value in "$@"; do [[ $_value =~ ^-?(0|[1-9][0-9]*)$ ]] || die "Not a whole number: $_value"; done', "}", "");
  if (uses.has("todo")) o.push("# Unwritten steps stop the script, unless you pass --skip-todo.", "todo() {", '  echo "TODO, not written yet: $1" >&2', '  [[ $_skip_todo == true ]] || exit 1', "}", "");
  if (uses.has("ask")) o.push("# ask <variable> <question> <default> [choices...]", "ask() {",
    "  local _name=$1 _label=$2 _default=$3 _value _choice", "  shift 3",
    '  if [[ -n ${_args[$_name]+set} ]]; then', '    _value=${_args[$_name]}', '    unset "_args[$_name]"', "  else",
    '    printf \'%s%s%s: \' "$_label" "${*:+ ($*)}" "${_default:+ [$_default]}" >&2',
    `    IFS= read -r _value || [[ -n $_value ]] || die "No answer for: $_label"`, "  fi",
    "  _value=${_value:-$_default}",
    '  [[ -n $_value ]] || die "An answer is needed for: $_label"',
    "  if (( $# )); then", '    for _choice in "$@"; do', '      if [[ $_value == "$_choice" ]]; then printf -v "$_name" %s "$_value"; return; fi', "    done",
    '    die "\\"$_value\\" is not a valid answer for: $_label ($*)"', "  fi", '  printf -v "$_name" %s "$_value"', "}", "");
  if (uses.has("secret")) o.push("# Reads a secret from an environment variable (upper case name) or a hidden prompt.", "read_secret() {",
    "  local _env=${1^^} _value", '  _value=${!_env-}', '  if [[ -z $_value ]]; then',
    '    printf \'%s (hidden): \' "$2" >&2', '    IFS= read -rs _value || [[ -n $_value ]] || die "No value for: $2"', "    echo >&2", "  fi",
    '  [[ -n $_value ]] || die "A value is needed for: $2"', '  printf -v "$1" %s "$_value"', "}", "");
  if (uses.has("confirm")) o.push("confirm() {", "  local _answer=''", '  if [[ $_assume_yes == true ]]; then return; fi', '  printf \'About to: %s. Continue? [y/N] \' "$1" >&2',
    "  read -r _answer || true", '  is_yes "$_answer" || die "Cancelled."', "}", "");
  if (uses.has("confirm") || uses.has("cond-truthy")) o.push("is_yes() { [[ ${1,,} =~ ^(y|yes|true|1|o|oui|vrai)$ ]]; }", "");
  if (uses.has("appendOut")) o.push("# append <pool> <text>: adds each non-empty line to the pool.", "append() {", "  local -n _list=$1", "  local _line",
    '  while IFS= read -r _line; do', '    if [[ -n $_line ]]; then _list+=("$_line"); fi', '  done <<<"$2"', "}", "");
  if (uses.has("remote")) o.push("# remote <user@host> <command> [variables to send...]", "remote() {", '  local _dest=$1 _cmd=$2 _vars=""', "  shift 2",
    '  if (( $# )); then _vars=$(declare -p "$@") || return; fi',
    `  ssh -- "$_dest" 'bash -euo pipefail -s' <<<"$_vars"$'\\n{\\n'"$_cmd"$'\\n} </dev/null'`, "}", "");
  if (uses.has("start")) o.push("# Waits for the background steps and stops if one of them failed.", "wait_jobs() {", "  local _job _failed=false",
    '  for _job in "${_jobs[@]}"; do wait "$_job" || _failed=true; done', "  _jobs=()", '  if [[ $_failed == true ]]; then die "A background step failed."; fi', "}", "");
  const usage = ["Usage: $0", ...x.inputs.map((n) => `[${option(n)} VALUE]`), ...(uses.has("confirm") ? ["[--yes]"] : []), ...(uses.has("todo") ? ["[--skip-todo]"] : [])].join(" ");
  o.push("parse_args() {", "  while (( $# )); do", '    case "$1" in', `      --help) echo "${usage}"; exit 0 ;;`,
    "      --yes) _assume_yes=true ;;", "      --skip-todo) _skip_todo=true ;;");
  if (x.inputs.length) o.push(`      ${x.inputs.map(option).join(" | ")})`, '        (( $# >= 2 )) || die "$1 needs a value."',
    '        _name=${1#--}', '        _args[${_name//-/_}]=$2', "        shift ;;");
  o.push('      *) die "Unknown option: $1 (try --help)" ;;', "    esac", "    shift", "  done", "}", "");

  if (x.stubs.length) o.push("# --- Steps to write ---");
  for (const s of x.stubs) {
    o.push(...s.comments.map((c) => "# " + c), ...(s.question ? ["# Return 0 for yes, 1 for no."] : []), `${x.fn(s.name)}() {`, `  todo ${q(s.text)}`, "}", "");
  }
  const rest = x.functions.filter((f) => !f.main);
  if (rest.length) o.push("# --- Functions ---");
  const body = (list, g) => { const r = render(list, g); return indent(r.some((l) => !l.startsWith("#")) ? r : [...r, ":"], "  "); };
  for (const f of rest) o.push(`# ${f.title.replace(/\s+/g, " ")}`, `${x.fn(f.name)}() {`, ...body(f.body, guarded.has(f.name)), "}", "");
  o.push("# --- Main ---", "main() {", ...body(x.main.body, false), "}", "", 'parse_args "$@"', "main");
  if (uses.has("start")) o.push("wait_jobs");
  return o.join("\n") + "\n";
}

// --------------------------------------------------------------- Python ----
function toPython(x) {
  const { uses, v } = x;
  const s_ = (t) => JSON.stringify(t);
  const outside = (n) => !x.known.has(n);
  const tpl = (parts) => {
    if (parts.every((p) => p.v === undefined)) return s_(parts.map((p) => p.lit).join(""));
    if (parts.length === 1) return outside(parts[0].v) ? `env(${s_(parts[0].v)})` : `text(${v(parts[0].v)})`;
    return "f" + s_(parts.map((p) => (p.v ? "\u0001" + p.v + "\u0002" : p.lit.replace(/[{}]/g, "$&$&"))).join(""))
      .replace(/\\u0001(\w+)\\u0002/g, (_, n) => (outside(n) ? `{env('${n}')}` : `{text(${v(n)})}`));
  };
  if ([...x.functions].length) x.walk(x.functions.flatMap((f) => f.body), (s) => {
    for (const parts of [s.value, s.on, s.fallback, ...x.condsOf(s).flatMap((c) => [c.value, c.on])]) if (Array.isArray(parts)) for (const p of parts) if (p.v && outside(p.v)) uses.add("env");
  });
  const args = (s) => {
    const vars = x.varsIn(s.cmd);
    return [s_(s.cmd), ...(vars.length ? [`{${vars.map((n) => `${s_(n)}: ${v(n)}`).join(", ")}}`] : []),
      ...(s.on ? [`host=${tpl(s.on)}`] : []), ...(s.quiet ? ["quiet=True"] : [])].join(", ");
  };
  const num = (t) => (/^-?\d+$/.test(t) ? t : `number(${v(t)})`);
  const cond = (c, neg) => {
    const not = neg ? "not " : "";
    if (c.c === "not") return cond(c.x, !neg);
    if (c.c === "truthy") return `${not}is_yes(${v(c.name)})`;
    if (c.c === "call") return `${not}attempt(${x.fn(c.fn)})`;
    if (c.c === "sh") return `${not}succeeds(${args(c)})`;
    if (/[<>]/.test(c.op)) return `${not}${neg ? "(" : ""}number(${v(c.name)}) ${c.op} ${c.value[0].v ? (outside(c.value[0].v) ? `number(env(${s_(c.value[0].v)}))` : num(c.value[0].v)) : c.value[0].lit}${neg ? ")" : ""}`;
    return `text(${v(c.name)}) ${neg ? (c.op === "==" ? "!=" : "==") : c.op} ${tpl(c.value)}`;
  };
  const render = (list) => {
    const out = [];
    const inner = (b) => { const r = render(b); return indent(r.some((l) => !l.startsWith("#")) ? r : [...r, "pass"], "    "); };
    for (const s of list) {
      switch (s.k) {
        case "comment": out.push("# " + s.text); break;
        case "sh": out.push(`sh(${args(s)})`); break;
        case "raw": out.push(...s.code.split("\n")); break;
        case "call": out.push(`${x.fn(s.fn)}()`); break;
        case "todo": out.push(`todo(${s_(s.text)})`); break;
        case "capture": out.push(`${v(s.name)} = capture(${args(s)})`); break;
        case "appendOut": out.push(`${v(s.pool)}.extend(line for line in capture(${args(s)}).splitlines() if line)`); break;
        case "appendVar": out.push(`${v(s.pool)}.append(text(${v(s.name)}))`); break;
        case "poolset": out.push(`${v(s.name)} = []`); break;
        case "set": out.push(`${v(s.name)} = ${s.num ? `${num(s.num.a)} ${s.num.op} ${num(s.num.b)}` : tpl(s.value)}`); break;
        case "secret": out.push(`${v(s.name)} = read_secret(${s_(s.name)}, ${s_(s.label)})`); break;
        case "ask": {
          const choices = !s.choices ? "" : `, choices=${s.choices.pool ? v(s.choices.pool) : `[${s.choices.list.map(s_).join(", ")}]`}`;
          const line = `${v(s.name)} = ask(${s_(s.name)}, ${s_(s.label)}${choices}${s.fallback ? `, default=${tpl(s.fallback)}` : ""})`;
          out.push(...(s.once ? [`if ${v(s.name)} is None:`, "    " + line] : [line]));
          break;
        }
        case "confirm": out.push(`confirm(${s_(s.text)})`); break;
        case "check": out.push(`if ${cond(s.cond, true)}:`, `    raise StepError(${s_("Check failed: " + s.text)})`); break;
        case "start": out.push(s.step.k === "sh" ? `start(sh, ${args(s.step)})` : s.step.k === "todo" ? `start(todo, ${s_(s.step.text)})` : `start(${x.fn(s.step.fn)})`); break;
        case "wait": out.push("wait_jobs()"); break;
        case "break": out.push("break"); break;
        case "return": out.push("return"); break;
        case "exit": out.push(s.code ? `die(${s_(s.text)}, ${s.code})` : "sys.exit(0)"); break;
        case "if":
          if (!s.then.length && s.else.length) out.push(`if ${cond(s.cond, true)}:`, ...inner(s.else));
          else { out.push(`if ${cond(s.cond)}:`, ...inner(s.then)); if (s.else.length) out.push("else:", ...inner(s.else)); }
          break;
        case "switch":
          s.cases.forEach((c, i) => out.push(`${i ? "elif" : "if"} ${c.values.length > 1 ? `text(${v(s.name)}) in (${c.values.map((t) => tpl(template(t))).join(", ")})` : `text(${v(s.name)}) == ${tpl(template(c.values[0]))}`}:`, ...inner(c.body)));
          out.push("else:", ...(s.else ? inner(s.else) : [`    die(f"Unexpected ${s.name}: {${v(s.name)}}")`]));
          break;
        case "try":
          out.push("try:", ...inner(s.steps), "except Exception as error:  # failure arrow", "    print(error, file=sys.stderr)", ...indent(render(s.fail), "    "));
          if (s.ok.length) out.push("else:", ...inner(s.ok));
          break;
        case "foreach": out.push(`for ${v(s.name)} in list(${v(s.pool)}):`, ...inner(s.body)); break;
        case "loop": out.push("while True:", ...inner(s.body)); break;
        case "while": out.push(`while ${cond(s.cond)}:`, ...inner(s.body)); break;
      }
    }
    return out;
  };
  const define = (f) => {
    const changed = new Set();
    x.walk(f.body, (s) => {
      if (["set", "capture", "ask", "secret", "foreach", "poolset"].includes(s.k)) changed.add(v(s.name));
      if (s.k === "raw") for (const m of s.code.matchAll(/^\s*([A-Za-z_]\w*)\s*[+-]?=(?!=)/gm)) if (x.known.has(m[1])) changed.add(v(m[1]));
    });
    const r = render(f.body);
    return [`def ${x.fn(f.name)}():`, ...(f.main ? [] : [`    ${s_(f.title.replace(/\s+/g, " "))}`]), ...(changed.size ? [`    global ${[...changed].join(", ")}`] : []),
      ...indent(r.some((l) => !l.startsWith("#")) ? r : [...r, "pass"], "    "), "", ""];
  };

  const imports = ["os", "subprocess", "sys"];
  if (uses.has("secret")) imports.push("getpass");
  if (uses.has("start")) imports.push("concurrent.futures");
  imports.push("shlex");
  const o = ["#!/usr/bin/env python3", "# " + x.title, "# Generated from an Excalidraw schema.", ...imports.sort().map((i) => "import " + i), ""];
  for (const p of x.pools) o.push(...p.comments.map((c) => "# " + c), `${v(p.name)} = [${p.items.map(s_).join(", ")}]`);
  for (const n of x.vars) o.push(`${v(n)} = None`);
  o.push(`INPUTS = [${x.inputs.map(s_).join(", ")}]`, "options = {}", ...(uses.has("start") ? ["jobs = []", "pool_ = concurrent.futures.ThreadPoolExecutor(max_workers=32)"] : []), "", "",
    "# --- Helpers ---", "class StepError(Exception):", '    """A step failed. Raise it from your own steps to follow the failure arrow."""', "", "",
    "def die(message, code=1):", "    print(message, file=sys.stderr)", "    sys.exit(code)", "", "",
    "def find_bash():", '    """On Windows, "bash" is often WSL, a separate system: prefer Git Bash. SCHEMA_BASH overrides."""', '    if os.environ.get("SCHEMA_BASH"):', '        return os.environ["SCHEMA_BASH"]', '    if os.name != "nt":', '        return "bash"',
    '    for folder in ("ProgramFiles", "ProgramW6432", "LocalAppData"):', '        for path in ("Git", "Programs/Git"):', '            bash = os.path.join(os.environ.get(folder, ""), path, "bin", "bash.exe")', "            if os.path.isfile(bash):", "                return bash",
    '    die("Git Bash was not found. Install Git for Windows, or set SCHEMA_BASH to the path of bash.exe.")', "", "",
    "def execute(command, variables, host, **settings):", '    """Runs a shell command with Bash. Variables travel outside the command line, so secrets stay hidden."""',
    "    prelude = []", "    environment = dict(os.environ)",
    "    for i, (name, value) in enumerate((variables or {}).items()):", "        if value is None:", '            prelude.append(f"unset -v {name}")', "        elif isinstance(value, list):", '            prelude.append(f"{name}=({\' \'.join(shlex.quote(str(i)) for i in value)})")',
    "        elif host:", '            prelude.append(f"{name}={shlex.quote(str(value))}")', "        else:", '            environment[f"SCHEMA_VAR_{i}"] = str(value)', '            prelude.append(f"{name}=$SCHEMA_VAR_{i}; unset SCHEMA_VAR_{i}")',
    '    script = "\\n".join([*prelude, command])', "    sys.stdout.flush()",
    "    if host:", '        script = "\\n".join([*prelude, "{", command, "} </dev/null", ""])',
    '        return subprocess.run(["ssh", "--", host, "bash -euo pipefail -s"], input=script.encode(), **settings)',
    '    return subprocess.run([find_bash(), "-euo", "pipefail", "-c", script], env=environment, **settings)', "", "",
    "def sh(command, variables=None, host=None, quiet=False):", "    hide = {\"stdout\": subprocess.DEVNULL, \"stderr\": subprocess.DEVNULL} if quiet else {}",
    "    status = execute(command, variables, host, **hide).returncode", "    if status:", '        raise StepError(f"This failed (exit {status}): {command}")', "", "");
  if (uses.has("capture") || uses.has("appendOut")) o.push("def capture(command, variables=None, host=None, quiet=False):", "    done = execute(command, variables, host, stdout=subprocess.PIPE)",
    "    if done.returncode:", '        raise StepError(f"This failed (exit {done.returncode}): {command}")', '    return done.stdout.decode(errors="replace").replace("\\r\\n", "\\n").rstrip("\\n")', "", "");
  if (uses.has("cond-sh")) o.push("def succeeds(command, variables=None, host=None):", "    return execute(command, variables, host).returncode == 0", "", "");
  if (uses.has("cond-call")) o.push("def attempt(step):", '    """True unless the step returns False or raises StepError."""', "    try:", "        return step() is not False", "    except StepError:", "        return False", "", "");
  o.push("def text(value):", "    if value is None:", '        raise StepError("A variable was used before it was set.")', "    return str(value)", "", "");
  o.push("def number(value):", "    try:", "        return int(text(value))", "    except ValueError:", "        raise StepError(f\"Not a whole number: {value}\") from None", "", "");
  if (uses.has("env")) o.push("def env(name):", "    if name not in os.environ:", '        raise StepError(f"The environment variable {name} is not set.")', "    return os.environ[name]", "", "");
  if (uses.has("todo")) o.push("def todo(what):", '    """Unwritten steps stop the script, unless you pass --skip-todo."""', '    print(f"TODO, not written yet: {what}", file=sys.stderr)', '    if "skip_todo" not in options:', "        sys.exit(1)", "", "");
  if (uses.has("confirm") || uses.has("cond-truthy")) o.push("def is_yes(value):", '    return text(value).lower() in ("y", "yes", "true", "1", "o", "oui", "vrai")', "", "");
  if (uses.has("ask") || uses.has("confirm") || uses.has("secret")) o.push("def read_line(prompt):", "    print(prompt, end=\"\", file=sys.stderr, flush=True)", "    line = sys.stdin.readline()", "    return line.rstrip(\"\\r\\n\") if line else None", "", "");
  if (uses.has("ask")) o.push("def ask(name, label, choices=None, default=None):", "    value = options.pop(name, None)", "    if value is None:",
    '        hint = (f" ({\' \'.join(choices)})" if choices else "") + (f" [{default}]" if default else "")', '        value = read_line(f"{label}{hint}: ")',
    "        if value is None:", '            die(f"No answer for: {label}")', "    value = value or default", "    if not value:", '        die(f"An answer is needed for: {label}")',
    "    if choices and value not in choices:", '        die(f\'"{value}" is not a valid answer for: {label} ({" ".join(choices)})\')', "    return value", "", "");
  if (uses.has("secret")) o.push("def read_secret(name, label):", '    """Environment variable (upper case name) or hidden prompt."""', '    prompt = f"{label} (hidden): "', "    value = os.environ.get(name.upper())", "    if not value:", "        # On Windows, getpass waits for the keyboard even when the input is piped.", "        value = getpass.getpass(prompt) if sys.stdin.isatty() else read_line(prompt)",
    "    if not value:", '        die(f"A value is needed for: {label}")', "    return value", "", "");
  if (uses.has("confirm")) o.push("def confirm(what):", '    if "yes" in options:', "        return", '    if not is_yes(read_line(f"About to: {what}. Continue? [y/N] ") or ""):', '        die("Cancelled.")', "", "");
  if (uses.has("start")) o.push("def start(step, *args, **kwargs):", "    jobs.append(pool_.submit(step, *args, **kwargs))", "", "", "def wait_jobs():", '    """Waits for the background steps and stops if one of them failed."""',
    "    done = [job.exception() for job in jobs]", "    jobs.clear()", "    for error in done:", "        if error:", "            print(error, file=sys.stderr)", "    if any(done):", '        die("A background step failed.")', "", "");
  const usage = [...x.inputs.map((n) => `[${option(n)} VALUE]`), ...(uses.has("confirm") ? ["[--yes]"] : []), ...(uses.has("todo") ? ["[--skip-todo]"] : [])].join(" ");
  o.push("def parse_args(args):", "    while args:", "        arg = args.pop(0)", '        name = arg[2:].replace("-", "_")', '        if arg == "--help":', `            print(f"Usage: {sys.argv[0]} ${usage}")`, "            sys.exit(0)",
    '        if arg in ("--yes", "--skip-todo"):', "            options[name] = True", '        elif arg.startswith("--") and name in INPUTS:', "            if not args:", '                die(f"{arg} needs a value.")', "            options[name] = args.pop(0)",
    "        else:", '            die(f"Unknown option: {arg} (try --help)")', "", "");
  if (x.stubs.length) o.push("# --- Steps to write ---");
  for (const s of x.stubs) o.push(...s.comments.map((c) => "# " + c), ...(s.question ? ["# Return True for yes, False for no."] : []), `def ${x.fn(s.name)}():`, `    todo(${s_(s.text)})`, "", "");
  const rest = x.functions.filter((f) => !f.main);
  if (rest.length) o.push("# --- Functions ---");
  for (const f of rest) o.push(...define(f));
  o.push("# --- Main ---", ...define(x.main), 'if __name__ == "__main__":', "    for stream in (sys.stdin, sys.stdout, sys.stderr):", '        stream.reconfigure(encoding="utf-8", errors="replace")', "    parse_args(sys.argv[1:])", "    try:", "        main()", ...(uses.has("start") ? ["        wait_jobs()"] : []),
    "    except StepError as error:", '        die(f"Stopped: {error}")');
  return o.join("\n") + "\n";
}

// ----------------------------------------------------------- JavaScript ----
function toJavaScript(x) {
  const { uses, v } = x;
  const s_ = (t) => JSON.stringify(t);
  const outside = (n) => !x.known.has(n);
  const tpl = (parts) => {
    if (parts.every((p) => p.v === undefined)) return s_(parts.map((p) => p.lit).join(""));
    const value = (n) => (outside(n) ? `env(${s_(n)})` : `text(${v(n)})`);
    if (parts.length === 1) return value(parts[0].v);
    return "`" + parts.map((p) => (p.v ? "${" + value(p.v) + "}" : p.lit.replace(/[\\`]|\$(?=\{)/g, "\\$&"))).join("") + "`";
  };
  const args = (s) => {
    const vars = x.varsIn(s.cmd);
    const settings = [...(s.on ? [`host: ${tpl(s.on)}`] : []), ...(s.quiet ? ["quiet: true"] : [])];
    return [s_(s.cmd), ...(vars.length || settings.length ? [vars.length ? `{ ${vars.map((n) => (v(n) === n ? n : `${n}: ${v(n)}`)).join(", ")} }` : "{}"] : []),
      ...(settings.length ? [`{ ${settings.join(", ")} }`] : [])].join(", ");
  };
  const num = (t) => (/^-?\d+$/.test(t) ? t : `number(${v(t)})`);
  const cond = (c, neg) => {
    const not = neg ? "!" : "";
    if (c.c === "not") return cond(c.x, !neg);
    if (c.c === "truthy") return `${not}isYes(${v(c.name)})`;
    if (c.c === "call") return neg ? `!(await attempt(${x.fn(c.fn)}))` : `await attempt(${x.fn(c.fn)})`;
    if (c.c === "sh") return neg ? `!(await succeeds(${args(c)}))` : `await succeeds(${args(c)})`;
    if (/[<>]/.test(c.op)) {
      const t = `number(${v(c.name)}) ${c.op} ${c.value[0].v ? (outside(c.value[0].v) ? `number(env(${s_(c.value[0].v)}))` : num(c.value[0].v)) : c.value[0].lit}`;
      return neg ? `!(${t})` : t;
    }
    return `text(${v(c.name)}) ${(c.op === "==") !== !!neg ? "===" : "!=="} ${tpl(c.value)}`;
  };
  const render = (list) => {
    const out = [], inner = (b) => indent(render(b), "  ");
    for (const s of list) {
      switch (s.k) {
        case "comment": out.push("// " + s.text); break;
        case "sh": out.push(`await sh(${args(s)});`); break;
        case "raw": out.push(...s.code.split("\n")); break;
        case "call": out.push(`await ${x.fn(s.fn)}();`); break;
        case "todo": out.push(`todo(${s_(s.text)});`); break;
        case "capture": out.push(`${v(s.name)} = await capture(${args(s)});`); break;
        case "appendOut": out.push(`${v(s.pool)}.push(...(await capture(${args(s)})).split("\\n").filter(Boolean));`); break;
        case "appendVar": out.push(`${v(s.pool)}.push(text(${v(s.name)}));`); break;
        case "poolset": out.push(`${v(s.name)} = [];`); break;
        case "set": out.push(`${v(s.name)} = ${s.num ? `${num(s.num.a)} ${s.num.op} ${num(s.num.b)}` : tpl(s.value)};`); break;
        case "secret": out.push(`${v(s.name)} = await readSecret(${s_(s.name)}, ${s_(s.label)});`); break;
        case "ask": {
          const extra = [...(s.choices ? [`choices: ${s.choices.pool ? v(s.choices.pool) : `[${s.choices.list.map(s_).join(", ")}]`}`] : []), ...(s.fallback ? [`fallback: ${tpl(s.fallback)}`] : [])];
          out.push(`${v(s.name)} ${s.once ? "??=" : "="} ask(${s_(s.name)}, ${s_(s.label)}${extra.length ? `, { ${extra.join(", ")} }` : ""});`);
          break;
        }
        case "confirm": out.push(`confirm(${s_(s.text)});`); break;
        case "check": out.push(`if (${cond(s.cond, true)}) throw new StepError(${s_("Check failed: " + s.text)});`); break;
        case "start": out.push(s.step.k === "sh" ? `start(sh(${args(s.step)}));` : s.step.k === "todo" ? `todo(${s_(s.step.text)});` : `start(${x.fn(s.step.fn)}());`); break;
        case "wait": out.push("await waitJobs();"); break;
        case "break": out.push("break;"); break;
        case "return": out.push("return;"); break;
        case "exit": out.push(s.code ? `die(${s_(s.text)}, ${s.code});` : "process.exit(0);"); break;
        case "if":
          if (!s.then.length && s.else.length) out.push(`if (${cond(s.cond, true)}) {`, ...inner(s.else), "}");
          else { out.push(`if (${cond(s.cond)}) {`, ...inner(s.then)); if (s.else.length) out.push("} else {", ...inner(s.else)); out.push("}"); }
          break;
        case "switch": // if/else rather than switch, so "break" still leaves the loop
          s.cases.forEach((c, i) => out.push(`${i ? "} else if" : "if"} (${c.values.length > 1 ? `[${c.values.map((t) => tpl(template(t))).join(", ")}].includes(text(${v(s.name)}))` : `text(${v(s.name)}) === ${tpl(template(c.values[0]))}`}) {`, ...inner(c.body)));
          out.push("} else {", ...(s.else ? inner(s.else) : [`  die(\`Unexpected ${s.name}: \${${v(s.name)}}\`);`]), "}");
          break;
        case "try":
          // The success path stays outside "try": only this step follows the failure arrow.
          out.push(`if (${s.ok.length ? "" : "!("}await works(async () => {`, ...inner(s.steps), `})${s.ok.length ? "" : ")"}) {`, ...inner(s.ok.length ? s.ok : s.fail));
          if (s.ok.length && s.fail.length) out.push("} else {", ...inner(s.fail));
          out.push("}");
          break;
        case "foreach": out.push(`for (${v(s.name)} of [...${v(s.pool)}]) {`, ...inner(s.body), "}"); break;
        case "loop": out.push("while (true) {", ...inner(s.body), "}"); break;
        case "while": out.push(`while (${cond(s.cond)}) {`, ...inner(s.body), "}"); break;
      }
    }
    return out;
  };

  const o = ["#!/usr/bin/env node", "// " + x.title, "// Generated from an Excalidraw schema.", 'import { spawn } from "node:child_process";',
    ...(uses.has("ask") || uses.has("confirm") || uses.has("secret") ? ['import { existsSync, readSync } from "node:fs";'] : ['import { existsSync } from "node:fs";']), 'import { join } from "node:path";', ""];
  for (const p of x.pools) o.push(...p.comments.map((c) => "// " + c), `let ${v(p.name)} = [${p.items.map(s_).join(", ")}];`);
  if (x.vars.length) o.push(`let ${x.vars.map(v).join(", ")};`);
  o.push(`const INPUTS = [${x.inputs.map(s_).join(", ")}];`, "const options = {};", ...(uses.has("start") ? ["let jobs = [];"] : []), "",
    "// --- Helpers ---", "/** A step failed. Throw it from your own steps to follow the failure arrow. */", "class StepError extends Error {}", "",
    "function die(message, code = 1) {", "  console.error(message);", "  process.exit(code);", "}", "",
    "/** On Windows, \"bash\" is often WSL, a separate system: prefer Git Bash. SCHEMA_BASH overrides. */", "function findBash() {", "  if (process.env.SCHEMA_BASH) return process.env.SCHEMA_BASH;", '  if (process.platform !== "win32") return "bash";',
    '  for (const folder of ["ProgramFiles", "ProgramW6432", "LocalAppData"]) {', '    for (const path of ["Git", "Programs/Git"]) {', '      const bash = join(process.env[folder] ?? "", path, "bin", "bash.exe");', "      if (existsSync(bash)) return bash;", "    }", "  }",
    '  die("Git Bash was not found. Install Git for Windows, or set SCHEMA_BASH to the path of bash.exe.");', "}", "",
    "/** Runs a shell command with Bash. Variables travel outside the command line, so secrets stay hidden. */",
    "function execute(command, variables = {}, { host, quiet, capture } = {}) {", "  const quote = (s) => `'${String(s).replaceAll(\"'\", \"'\\\\''\")}'`;",
    "  const env = { ...process.env };", "  const prelude = [];", "  for (const [i, [name, value]] of Object.entries(variables).entries()) {", "    if (value === undefined) prelude.push(`unset -v ${name}`);",
    "    else if (Array.isArray(value)) prelude.push(`${name}=(${value.map(quote).join(\" \")})`);", "    else if (host) prelude.push(`${name}=${quote(value)}`);", "    else {", "      env[`SCHEMA_VAR_${i}`] = String(value);", "      prelude.push(`${name}=$SCHEMA_VAR_${i}; unset SCHEMA_VAR_${i}`);", "    }", "  }",
    "  const output = quiet ? \"ignore\" : \"inherit\";", "  const stdio = [host ? \"pipe\" : \"inherit\", capture ? \"pipe\" : output, output];",
    "  const child = host", "    ? spawn(\"ssh\", [\"--\", host, \"bash -euo pipefail -s\"], { stdio })", "    : spawn(findBash(), [\"-euo\", \"pipefail\", \"-c\", [...prelude, command].join(\"\\n\")], { stdio, env });",
    "  return new Promise((resolve, reject) => {", "    const chunks = [];", "    child.stdout?.on(\"data\", (chunk) => chunks.push(chunk));", "    child.on(\"error\", reject);",
    "    child.on(\"close\", (code) => resolve({ status: code ?? 1, output: Buffer.concat(chunks).toString().replaceAll(\"\\r\\n\", \"\\n\").replace(/\\n+$/, \"\") }));",
    "    if (host) {", "      child.stdin.on(\"error\", () => {}); // the exit status tells the story", "      child.stdin.end([...prelude, \"{\", command, \"} </dev/null\", \"\"].join(\"\\n\"));", "    }", "  });", "}", "",
    "async function sh(command, variables, settings) {", "  const { status } = await execute(command, variables, settings);", "  if (status) throw new StepError(`This failed (exit ${status}): ${command}`);", "}", "");
  if (uses.has("capture") || uses.has("appendOut")) o.push("async function capture(command, variables, settings) {", "  const { status, output } = await execute(command, variables, { ...settings, capture: true });", "  if (status) throw new StepError(`This failed (exit ${status}): ${command}`);", "  return output;", "}", "");
  if (uses.has("cond-sh")) o.push("async function succeeds(command, variables, settings) {", "  return (await execute(command, variables, settings)).status === 0;", "}", "");
  if (uses.has("cond-call")) o.push("/** True unless the step returns false or throws StepError. */", "async function attempt(step) {", "  try {", "    return (await step()) !== false;", "  } catch (error) {", "    if (error instanceof StepError) return false;", "    throw error;", "  }", "}", "");
  if (uses.has("try")) o.push("/** Runs a step that has a failure arrow. */", "async function works(step) {", "  try {", "    await step();", "    return true;", "  } catch (error) {", "    console.error(error.message);", "    return false;", "  }", "}", "");
  o.push("function text(value) {", '  if (value === undefined) throw new StepError("A variable was used before it was set.");', "  return String(value);", "}", "",
    "function number(value) {", "  if (!/^-?\\d+$/.test(text(value))) throw new StepError(`Not a whole number: ${value}`);", "  return Number(value);", "}", "");
  let needsEnv = false;
  x.walk(x.functions.flatMap((f) => f.body), (s) => {
    for (const parts of [s.value, s.on, s.fallback, ...x.condsOf(s).flatMap((c) => [c.value, c.on])]) if (Array.isArray(parts) && parts.some((p) => p.v && outside(p.v))) needsEnv = true;
  });
  if (needsEnv) o.push("function env(name) {", "  if (process.env[name] === undefined) throw new StepError(`The environment variable ${name} is not set.`);", "  return process.env[name];", "}", "");
  if (uses.has("todo")) o.push("/** Unwritten steps stop the script, unless you pass --skip-todo. */", "function todo(what) {", "  console.error(`TODO, not written yet: ${what}`);", "  if (!options.skip_todo) process.exit(1);", "}", "");
  if (uses.has("ask") || uses.has("confirm") || uses.has("secret")) o.push("function readLine(prompt) {", "  process.stderr.write(prompt);", "  const bytes = [];", "  const byte = Buffer.alloc(1);", "  for (;;) {", "    let count;",
    "    try {", "      count = readSync(0, byte);", "    } catch (error) {", '      if (error.code === "EOF") count = 0;', '      else if (error.code !== "EAGAIN") throw error;', "      else {", "        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);", "        continue;", "      }", "    }",
    "    if (!count && !bytes.length) return null;", "    if (!count || byte[0] === 10) return Buffer.from(bytes).toString().replace(/\\r$/, \"\");", "    bytes.push(byte[0]);", "  }", "}", "");
  if (uses.has("confirm") || uses.has("cond-truthy")) o.push("const isYes = (value) => /^(y|yes|true|1|o|oui|vrai)$/i.test(text(value));", "");
  if (uses.has("ask")) o.push("function ask(name, label, { choices, fallback } = {}) {", "  let value = options[name];", "  delete options[name];", "  if (value === undefined) {", "    value = readLine(`${label}${choices ? ` (${choices.join(\" \")})` : \"\"}${fallback ? ` [${fallback}]` : \"\"}: `);",
    "    if (value === null) die(`No answer for: ${label}`);", "  }", "  value ||= fallback;", "  if (!value) die(`An answer is needed for: ${label}`);", "  if (choices && !choices.includes(value)) die(`\"${value}\" is not a valid answer for: ${label} (${choices.join(\" \")})`);", "  return value;", "}", "");
  if (uses.has("secret")) o.push("/** Reads from the keyboard without showing the characters. */", "function typeHidden(prompt) {", "  process.stderr.write(prompt);", "  const { stdin } = process;", "  stdin.setRawMode(true);", "  return new Promise((resolve) => {", '    let typed = "";', "    const finish = (value) => {", '      stdin.off("data", read);', "      stdin.setRawMode(false);", "      stdin.pause();", "      console.error();", "      resolve(value);", "    };",
    "    const read = (data) => {", "      for (const char of data.toString()) {", '        if (char === "\\r" || char === "\\n") return finish(typed);', '        if (char === "\\u0003" || char === "\\u0004") return finish("");', '        typed = char === "\\b" || char === "\\u007f" ? typed.slice(0, -1) : typed + char;', "      }", "    };", '    stdin.on("data", read);', "    stdin.resume();", "  });", "}", "");
  if (uses.has("secret")) o.push("/** Environment variable (upper case name) or hidden prompt. */", "async function readSecret(name, label) {", "  let value = process.env[name.toUpperCase()];", "  if (!value) {",
    "    const prompt = `${label} (hidden): `;", "    value = process.stdin.isTTY ? await typeHidden(prompt) : readLine(prompt);", "  }",
    "  if (!value) die(`A value is needed for: ${label}`);", "  return value;", "}", "");
  if (uses.has("confirm")) o.push("function confirm(what) {", "  if (options.yes) return;", "  if (!isYes(readLine(`About to: ${what}. Continue? [y/N] `) ?? \"\")) die(\"Cancelled.\");", "}", "");
  if (uses.has("start")) o.push("function start(job) {", "  jobs.push(job.then(() => null, (error) => error));", "}", "", "/** Waits for the background steps and stops if one of them failed. */", "async function waitJobs() {", "  const errors = (await Promise.all(jobs)).filter(Boolean);", "  jobs = [];",
    "  for (const error of errors) console.error(error.message);", '  if (errors.length) die("A background step failed.");', "}", "");
  const usage = [...x.inputs.map((n) => `[${option(n)} VALUE]`), ...(uses.has("confirm") ? ["[--yes]"] : []), ...(uses.has("todo") ? ["[--skip-todo]"] : [])].join(" ");
  o.push("function parseArgs(args) {", "  while (args.length) {", "    const arg = args.shift();", '    const name = arg.slice(2).replaceAll("-", "_");', '    if (arg === "--help") {', `      console.log(\`Usage: \${process.argv[1]} ${usage}\`);`, "      process.exit(0);", "    }",
    '    if (arg === "--yes" || arg === "--skip-todo") options[name] = true;', '    else if (arg.startsWith("--") && INPUTS.includes(name)) {', "      if (!args.length) die(`${arg} needs a value.`);", "      options[name] = args.shift();", "    } else die(`Unknown option: ${arg} (try --help)`);", "  }", "}", "");
  if (x.stubs.length) o.push("// --- Steps to write ---");
  for (const s of x.stubs) o.push(...s.comments.map((c) => "// " + c), ...(s.question ? ["// Return true for yes, false for no."] : []), `async function ${x.fn(s.name)}() {`, `  todo(${s_(s.text)});`, "}", "");
  const rest = x.functions.filter((f) => !f.main);
  if (rest.length) o.push("// --- Functions ---");
  for (const f of rest) o.push(`// ${f.title.replace(/\s+/g, " ")}`, `async function ${x.fn(f.name)}() {`, ...indent(render(f.body), "  "), "}", "");
  o.push("// --- Main ---", "async function main() {", ...indent(render(x.main.body), "  "), "}", "", "parseArgs(process.argv.slice(2));", "try {", "  await main();", ...(uses.has("start") ? ["  await waitJobs();"] : []),
    "} catch (error) {", "  if (!(error instanceof StepError)) throw error;", "  die(`Stopped: ${error.message}`);", "}");
  return o.join("\n") + "\n";
}

// ------------------------------------------------------------------ API ----
const LANGUAGES = {
  bash: { label: "Bash", extension: "sh" },
  javascript: { label: "JavaScript", extension: "mjs" },
  python: { label: "Python", extension: "py" },
};

/** elements: what to convert. all: the whole scene (for labels and the legend). rules: see DEFAULT_RULES. */
function convert(elements, language, { all = elements, rules } = {}) {
  if (!LANGUAGES[language]) throw new Error(`Unknown language "${language}". Use: ${Object.keys(LANGUAGES).join(", ")}.`);
  const model = readDrawing(elements, all, completeRules(rules));
  const failed = () => model.diagnostics.some((d) => d.level === "error");
  let code = null;
  if (model.nodes.size) {
    understand(model);
    const functions = failed() ? [] : structure(model);
    if (!failed()) code = generate(model, functions, language);
  }
  const rank = { error: 0, warning: 1, info: 2 };
  model.diagnostics.sort((a, b) => rank[a.level] - rank[b.level]);
  return { code: failed() ? null : code, diagnostics: model.diagnostics };
}

return { convert, completeRules, DEFAULT_RULES, LANGUAGES };
})();

// ---------------------------------------------------------------------------
// OBSIDIAN PLUGIN: command, ribbon button, preview window and settings.
// Reads the drawing, never changes it. No network access.
// ---------------------------------------------------------------------------
const { Plugin, PluginSettingTab, Setting, Modal, Notice, SuggestModal, normalizePath } = require("obsidian");

const DEFAULT_SETTINGS = { language: "ask", after: "preview", folder: "", rules: SchemaToCode.DEFAULT_RULES };
const languageLabels = () => Object.fromEntries(Object.entries(SchemaToCode.LANGUAGES).map(([id, l]) => [id, l.label]));

function completeSettings(saved) {
  const s = saved && typeof saved === "object" ? saved : {};
  return {
    language: s.language in SchemaToCode.LANGUAGES ? s.language : DEFAULT_SETTINGS.language,
    after: s.after === "save" ? "save" : "preview",
    folder: typeof s.folder === "string" ? s.folder : "",
    rules: SchemaToCode.completeRules(s.rules),
  };
}

class LanguageChooser extends SuggestModal {
  constructor(app, choose) { super(app); this.choose = choose; this.setPlaceholder("Generate which language?"); }
  getSuggestions(query) {
    return Object.entries(languageLabels()).filter(([, label]) => label.toLowerCase().includes(query.toLowerCase()));
  }
  renderSuggestion([, label], el) { el.setText(label); }
  onChooseSuggestion([id]) { this.choose(id); }
}

class ResultModal extends Modal {
  constructor(app, { title, code, diagnostics, show, save }) { super(app); Object.assign(this, { title, code, diagnostics, show, save }); }
  onOpen() {
    this.modalEl.addClass("schema-to-code-modal");
    this.titleEl.setText(this.title);
    const list = this.contentEl.createDiv({ cls: "schema-to-code-messages" });
    const labels = { error: "Error", warning: "Warning", info: "Info" };
    for (const d of this.diagnostics) {
      const row = list.createDiv({ cls: `schema-to-code-message is-${d.level}` });
      row.createEl("strong", { text: labels[d.level] });
      row.createSpan({ text: d.message });
      if (d.ids.length) row.createEl("button", { text: "Show" }).addEventListener("click", () => { this.close(); this.show(d.ids); });
    }
    if (this.code === null) return;
    const area = this.contentEl.createEl("textarea", { cls: "schema-to-code-result" });
    area.value = this.code;
    area.spellcheck = false;
    new Setting(this.contentEl)
      .addButton((b) => b.setButtonText("Copy").onClick(async () => {
        await navigator.clipboard.writeText(area.value);
        new Notice("Code copied");
      }))
      .addButton((b) => b.setButtonText("Save").setCta().onClick(async () => { if (await this.save(area.value)) this.close(); }));
  }
  onClose() { this.contentEl.empty(); }
}

class SchemaToCodePlugin extends Plugin {
  async onload() {
    this.settings = completeSettings(await this.loadData());
    this.addSettingTab(new SettingsTab(this.app, this));
    this.addRibbonIcon("file-code", "Schema to Code", () => {
      if (!this.excalidrawView()) new Notice("Open an Excalidraw drawing first.");
      else this.start();
    });
    // Commands appear only while a drawing is open.
    const command = (id, name, language) => this.addCommand({
      id, name, checkCallback: (checking) => {
        if (!this.excalidrawView()) return false;
        if (!checking) this.start(language);
        return true;
      },
    });
    command("generate", "Generate code from the selection");
    for (const [id, label] of Object.entries(languageLabels())) command("generate-" + id, `Generate ${label} from the selection`, id);
  }

  async saveSettings() { await this.saveData(this.settings); }

  excalidrawView() {
    const leaf = this.app.workspace.getMostRecentLeaf();
    return leaf && leaf.view.getViewType() === "excalidraw" ? leaf.view : null;
  }

  start(language = this.settings.language) {
    const view = this.excalidrawView();
    if (language === "ask") new LanguageChooser(this.app, (id) => this.generate(view, id)).open();
    else this.generate(view, language);
  }

  async generate(view, language) {
    if (!window.ExcalidrawAutomate) { new Notice("Schema to Code needs the Excalidraw plugin. Install and enable it first."); return; }
    try {
      const ea = window.ExcalidrawAutomate.getAPI(view);
      const all = [...ea.getViewElements()], selected = ea.getViewSelectedElements();
      const { code, diagnostics } = SchemaToCode.convert(selected.length ? selected : all, language, { all, rules: this.settings.rules });
      const save = (text) => this.save(view.file, language, text);
      if (code !== null && this.settings.after === "save" && !diagnostics.some((d) => d.level === "warning")) { await save(code); return; }
      const show = (ids) => ea.selectElementsInView(all.filter((e) => ids.includes(e.id)));
      const title = code === null ? "The schema needs a few fixes" : `Schema to ${languageLabels()[language]}`;
      new ResultModal(this.app, { title, code, diagnostics, show, save }).open();
    } catch (error) {
      console.error("Schema to Code", error);
      new Notice("Schema to Code failed: " + error.message);
    }
  }

  /** Never overwrites: an earlier version may contain steps written by hand. */
  async save(drawing, language, text) {
    const { adapter } = this.app.vault;
    const folder = this.settings.folder.trim() || drawing.parent.path;
    const base = drawing.basename.replace(/\.excalidraw$/, "");
    const { extension } = SchemaToCode.LANGUAGES[language];
    if (folder.split(/[\\/]/).includes("..")) { new Notice("The output folder must be inside the vault."); return false; }
    try {
      if (!(await adapter.exists(normalizePath(folder)))) await this.app.vault.createFolder(normalizePath(folder));
      let path = normalizePath(`${folder}/${base}.${extension}`);
      for (let i = 2; await adapter.exists(path); i++) path = normalizePath(`${folder}/${base}-${i}.${extension}`);
      await adapter.write(path, text);
      new Notice(`Saved: ${path}`);
      return true;
    } catch (error) {
      new Notice("Could not save the code: " + error.message);
      return false;
    }
  }
}

class SettingsTab extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }

  display() {
    const { containerEl: el } = this, { settings } = this.plugin, { rules } = settings;
    const save = () => this.plugin.saveSettings();
    el.empty();

    new Setting(el).setName("Language").setDesc("What the ribbon button and the main command generate.")
      .addDropdown((d) => d.addOption("ask", "Ask every time").addOptions(languageLabels()).setValue(settings.language)
        .onChange((v) => { settings.language = v; return save(); }));
    new Setting(el).setName("After generating").setDesc("Drawings with errors or warnings always open the window.")
      .addDropdown((d) => d.addOptions({ preview: "Show the code", save: "Save the file directly" }).setValue(settings.after)
        .onChange((v) => { settings.after = v; return save(); }));
    new Setting(el).setName("Output folder").setDesc("Folder inside the vault. Leave empty to save next to the drawing. Existing files are never overwritten.")
      .addText((t) => t.setPlaceholder("Next to the drawing").setValue(settings.folder)
        .onChange((v) => { settings.folder = v; return save(); }));

    const group = (key, title, desc, rows, options) => {
      new Setting(el).setName(title).setDesc(desc).setHeading();
      for (const [id, name] of Object.entries(rows)) {
        new Setting(el).setName(name).addDropdown((d) => d.addOptions(options).setValue(rules[key][id])
          .onChange((v) => { rules[key][id] = v; return save(); }));
      }
    };
    group("colors", "Stroke colors", "Any shade counts. A frame named \"legend\" in a drawing overrides these rules.",
      { black: "Black", red: "Red", orange: "Orange and yellow", green: "Green", blue: "Blue", violet: "Violet", grey: "Grey" },
      { normal: "Normal", destructive: "Ask for confirmation", todo: "Not written yet", input: "User input", secret: "Secret", check: "Check", disabled: "Disabled" });
    group("shapes", "Shapes", "What each shape means.",
      { rectangle: "Rectangle, sharp corners", rounded: "Rectangle, rounded corners", dashed: "Rectangle, dashed border", ellipse: "Ellipse", diamond: "Diamond" },
      { action: "Step", call: "Function call", pool: "Pool (list of values)", terminal: "Start or end", decision: "Decision or loop" });
    group("arrows", "Arrows", "Arrows without a head are always notes.",
      { solid: "Solid line", circle: "Solid line, circle head", bar: "Solid line, bar head", dashed: "Dashed line", dotted: "Dotted line" },
      { next: "Next step", background: "Run in the background", wait: "Wait for background steps", data: "Data to or from a pool", failure: "On failure", note: "Note" });

    new Setting(el).setName("Arrow labels").setDesc("Words the arrows can carry, separated by commas.").setHeading();
    for (const [id, name] of Object.entries({ yes: "Yes", no: "No", else: "Anything else", each: "Each item of a loop", done: "Loop finished" })) {
      new Setting(el).setName(name).addText((t) => {
        t.setPlaceholder(SchemaToCode.DEFAULT_RULES.words[id].join(", ")).setValue(rules.words[id].join(", "));
        t.onChange((v) => {
          const words = v.split(",").map((w) => w.trim().toLowerCase()).filter(Boolean);
          rules.words[id] = words.length ? words : [...SchemaToCode.DEFAULT_RULES.words[id]];
          return save();
        });
      });
    }

    new Setting(el).setName("Places").setDesc("Steps with this background color run on another machine over SSH. Leave the address empty for this machine.").setHeading();
    rules.places.forEach((place, i) => {
      new Setting(el)
        .addColorPicker((c) => c.setValue(place.color).onChange((v) => { place.color = v.toLowerCase(); return save(); }))
        .addText((t) => t.setPlaceholder("user@host").setValue(place.host).onChange((v) => { place.host = v.replace(/\s+/g, ""); return save(); }))
        .addExtraButton((b) => b.setIcon("trash").setTooltip("Remove").onClick(async () => { rules.places.splice(i, 1); await save(); this.display(); }));
    });
    new Setting(el).addButton((b) => b.setButtonText("Add a place").onClick(async () => { rules.places.push({ color: "#ffc9c9", host: "" }); await save(); this.display(); }));

    new Setting(el).setName("Reset").setDesc("Go back to the default rules.").setHeading()
      .addButton((b) => b.setButtonText("Reset rules").setWarning().onClick(async () => {
        settings.rules = SchemaToCode.completeRules();
        await save();
        this.display();
      }));
  }
}

module.exports = SchemaToCodePlugin;
