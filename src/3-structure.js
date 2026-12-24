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
