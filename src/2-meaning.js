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
