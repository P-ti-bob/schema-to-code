// Small helper to build drawings the way Excalidraw stores them.
export const COLORS = { black: "#1e1e1e", red: "#e03131", orange: "#f08c00", blue: "#1971c2", violet: "#6741d9", green: "#2f9e44", grey: "#868e96" };
export function drawing() {
  const elements = [];
  let n = 0;
  const base = (type, o) => ({ id: o.id || `${type}${++n}`, type, x: 0, y: 0, width: 200, height: 80, angle: 0, strokeColor: COLORS[o.color] || COLORS.black,
    backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: o.frame || null,
    roundness: null, seed: ++n, version: 1, versionNonce: n, isDeleted: false, boundElements: [], updated: 1, link: null, locked: false, ...o.raw });
  const find = (id) => elements.find((e) => e.id === id);
  const textEl = (text, o, container) => {
    const lines = text.split("\n"), size = o.size || 16;
    const width = Math.max(...lines.map((l) => l.length)) * size * 0.56, height = lines.length * size * 1.25;
    return { ...base("text", { raw: {}, ...o, id: undefined }), text, originalText: text, fontSize: size, fontFamily: 3, textAlign: container ? "center" : "left", verticalAlign: container ? "middle" : "top",
      containerId: container ? container.id : null, lineHeight: 1.25, autoResize: true, width, height };
  };
  const shape = (type) => (text, o = {}) => {
    const el = base(type, o);
    elements.push(el);
    if (text) {
      const t = textEl(text, { color: o.color, frame: o.frame }, el);
      t.x = el.x + (el.width - t.width) / 2; t.y = el.y + (el.height - t.height) / 2;
      el.boundElements.push({ id: t.id, type: "text" });
      elements.push(t);
    }
    return el.id;
  };
  const d = {
    elements, step: shape("rectangle"), ask: shape("diamond"), end: shape("ellipse"),
    fn: (t, o = {}) => shape("rectangle")(t, { ...o, raw: { roundness: { type: 3 }, ...o.raw } }),
    pool: (t, o = {}) => shape("rectangle")(t, { ...o, raw: { strokeStyle: "dashed", ...o.raw } }),
    frame: (name, o = {}) => { const el = { ...base("frame", o), name }; elements.push(el); return el.id; },
    note: (text, o = {}) => { const t = textEl(text, o); Object.assign(t, o.raw); elements.push(t); return t.id; },
    arrow: (from, to, label, o = {}) => {
      const a = find(from), b = find(to);
      const mid = (e) => [e.x + e.width / 2, e.y + e.height / 2];
      const edge = (e, [tx, ty]) => { // point on the border of e, towards (tx, ty)
        const [cx, cy] = mid(e), dx = tx - cx, dy = ty - cy, w = e.width / 2 + 4, h = e.height / 2 + 4;
        if (!dx && !dy) return [cx, cy];
        const k = e.type === "diamond" ? 1 / (Math.abs(dx) / w + Math.abs(dy) / h) : e.type === "ellipse" ? 1 / Math.hypot(dx / w, dy / h) : Math.min(w / Math.abs(dx || 1e-9), h / Math.abs(dy || 1e-9));
        return [cx + dx * k, cy + dy * k];
      };
      const via = o.via || [];
      const p = [edge(a, via[0] || mid(b)), ...via, edge(b, via[via.length - 1] || mid(a))];
      const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
      const el = { ...base("arrow", { ...o, raw: { x: p[0][0], y: p[0][1], width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys), ...o.raw } }),
        points: p.map((q) => [q[0] - p[0][0], q[1] - p[0][1]]), strokeStyle: o.style || "solid", startArrowhead: null, endArrowhead: o.head === undefined ? "arrow" : o.head,
        startBinding: { elementId: from, focus: 0, gap: 4 }, endBinding: { elementId: to, focus: 0, gap: 4 }, lastCommittedPoint: null, elbowed: false, ...o.raw2 };
      elements.push(el);
      for (const e of [a, b]) e.boundElements.push({ id: el.id, type: "arrow" });
      if (label) {
        const t = textEl(label, { frame: o.frame }, el), m = p.length > 2 ? p[Math.floor(p.length / 2)] : [(p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2];
        t.x = m[0] - t.width / 2; t.y = m[1] - t.height / 2;
        el.boundElements.push({ id: t.id, type: "text" });
        elements.push(t);
      }
      return el.id;
    },
    chain: (...ids) => ids.slice(1).forEach((id, i) => d.arrow(ids[i], id)),
  };
  return d;
}
