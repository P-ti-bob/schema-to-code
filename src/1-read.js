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
