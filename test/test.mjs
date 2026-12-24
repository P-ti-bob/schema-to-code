import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import SchemaToCode from "../dist/schema-to-code.mjs";
import { drawing } from "./draw.mjs";

const dir = mkdtempSync(join(tmpdir(), "schema-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
const windows = process.platform === "win32";
const gitBash = join(process.env.ProgramFiles || "", "Git", "bin", "bash.exe");
const RUN = { bash: [windows ? gitBash : "bash", "sh"], python: [windows ? "python" : "python3", "py"], javascript: ["node", "mjs"] };
const ALL = Object.keys(RUN);

// A fake ssh that runs the script it receives locally, and logs the destination.
mkdirSync(join(dir, "bin"));
writeFileSync(join(dir, "bin/ssh"), `#!/usr/bin/env bash\necho "[ssh $2]"\nexec bash -c "$3"\n`, { mode: 0o755 });

function run(d, language, { args = [], input = "", env = {}, edit = (c) => c } = {}) {
  const { code, diagnostics } = SchemaToCode.convert(d.elements, language);
  assert.ok(code, "refused: " + JSON.stringify(diagnostics.filter((x) => x.level === "error").map((x) => x.message)));
  const [program, ext] = RUN[language], file = join(dir, "script." + ext);
  writeFileSync(file, edit(code));
  const r = spawnSync(program, [file, ...args], { input, encoding: "utf8", cwd: dir, timeout: 20000, env: { ...process.env, PATH: join(dir, "bin") + delimiter + process.env.PATH, ...env } });
  return { out: r.stdout.trim().split("\n").filter(Boolean).join(" "), err: r.stderr, status: r.status, code };
}
/** Same drawing, three languages, same behaviour. */
function same(name, build, cases, { skip = [] } = {}) {
  for (const language of ALL.filter((l) => !skip.includes(l))) {
    test(`${name} [${language}]`, () => {
      const d = drawing();
      build(d);
      for (const { out, status = 0, err, ...options } of cases) {
        const r = run(d, language, options);
        const info = `${JSON.stringify(options)}\n${r.err}\n${r.code}`;
        assert.equal(r.out, out, info);
        assert.equal(r.status, status, info);
        if (err) assert.match(r.err, err, info);
      }
    });
  }
}
const errors = (build) => {
  const d = drawing();
  build(d);
  const r = SchemaToCode.convert(d.elements, "bash");
  assert.equal(r.code, null);
  return r.diagnostics.filter((x) => x.level === "error").map((x) => x.message).join("\n");
};

same("choice with a shared next step, asked or passed as option", (d) => {
  const s = d.end("Install"), q = d.ask("Machine type?"), a = d.step("$ echo laptop"), b = d.step("$ echo rack"), z = d.step("$ echo done $machine_type");
  d.chain(s, q); d.arrow(q, a, "employee"); d.arrow(q, b, "server, blade"); d.chain(a, z); d.chain(b, z);
}, [{ input: "server\n", out: "rack done server" }, { args: ["--machine-type", "employee"], out: "laptop done employee" },
  { args: ["--machine-type", "blade"], out: "rack done blade" }, { input: "toaster\n", out: "", status: 1, err: /not a valid answer/ }, { out: "", status: 1, err: /No answer/ }]);

same("variables, quoting and arithmetic", (d) => {
  const a = d.step("name = it's a \"test\" {x} `y`\nn = 2\nn = n + 3\nn += 1\ncopy = <$name>\nkernel = $ echo 'a  b'"), b = d.step("$ echo \"$copy|$n|$kernel\"");
  d.chain(a, b);
}, [{ out: "<it's a \"test\" {x} `y`>|6|a  b" }]);

same("retry loop with counter", (d) => {
  const s = d.step("tries = 0"), t = d.step("tries += 1\n$ echo try $tries"), q = d.ask("tries < 3"), z = d.step("$ echo end");
  d.chain(s, t, q); d.arrow(q, t, "yes"); d.arrow(q, z, "no");
}, [{ out: "try 1 try 2 try 3 end" }]);

same("while loop", (d) => {
  const s = d.step("i = 0"), q = d.ask("i < 2 ?"), t = d.step("$ echo $i\ni += 1"), z = d.step("$ echo end");
  d.chain(s, q); d.arrow(q, t, "yes"); d.arrow(q, z, "no"); d.chain(t, q);
}, [{ out: "0 1 end" }]);

same("for each over a pool, nested, without arrows back", (d) => {
  const p = d.pool("providers pool\nAWS\nOVH cloud"), q = d.ask("for each provider"), r = d.ask("for each zone in $ printf '1\\n2\\n'"), t = d.step("$ echo \"$provider/$zone\""), z = d.step("$ echo end ${#providers[@]}");
  d.arrow(p, q, "", { style: "dashed" }); d.arrow(q, r, "each"); d.arrow(q, z, "done"); d.arrow(r, t, "each");
}, [{ out: "AWS/1 AWS/2 OVH cloud/1 OVH cloud/2 end 2" }]);

same("leaving a loop early", (d) => {
  const p = d.pool("hosts\na\nb\nc"), q = d.ask("for each host in hosts"), c = d.ask("host = b"), t = d.step("$ echo skip $host"), f = d.step("$ echo found $host"), z = d.step("$ echo end");
  d.arrow(q, c, "each"); d.arrow(c, f, "yes"); d.arrow(c, t, "no"); d.chain(t, q); d.chain(f, z); d.arrow(q, z, "done");
}, [{ out: "skip a found b end" }]);

same("failure arrow, including inside a function", (d) => {
  const f = d.frame("deploy"), i = d.step("$ echo one", { frame: f }), j = d.step("$ false", { frame: f }), k = d.step("$ echo never", { frame: f });
  d.chain(i, j, k);
  const c = d.fn("deploy"), ok = d.step("$ echo good"), bad = d.step("$ echo rollback"), z = d.step("$ echo end");
  d.arrow(c, ok); d.arrow(c, bad, "", { style: "dotted" }); d.chain(ok, z); d.chain(bad, z);
}, [{ out: "one rollback end" }]);

same("a failing command stops the script", (d) => { d.chain(d.step("$ echo a"), d.step("$ (exit 3)"), d.step("$ echo b")); }, [{ out: "a", status: 1, err: /Stopped/ }]);

same("exit codes", (d) => {
  const q = d.ask("ready?", { color: "blue" }), e = d.end("Not ready (4)"), z = d.step("$ echo go"), f = d.end("End");
  d.arrow(q, e, "no"); d.arrow(q, z, "yes"); d.chain(z, f);
}, [{ input: "no\n", out: "", status: 4 }, { input: "yes\n", out: "go" }]);

same("red asks for confirmation", (d) => { d.chain(d.step("$ echo wipe", { color: "red" }), d.step("$ echo end")); },
  [{ input: "n\n", out: "", status: 1, err: /Cancelled/ }, { out: "", status: 1 }, { input: "y\n", out: "wipe end" }, { args: ["--yes"], out: "wipe end" }]);

same("green checks", (d) => { d.chain(d.step("mode = fast"), d.step("mode = fast", { color: "green" }), d.step("$ echo ok"), d.step("$ test 1 = 2", { color: "green" }), d.step("$ echo no")); },
  [{ out: "ok", status: 1, err: /Check failed/ }]);

same("violet secrets come from the environment and stay quiet", (d) => { d.chain(d.step("api token", { color: "violet" }), d.step("$ echo loud $api_token", { color: "violet" }), d.step("$ echo ${#api_token}")); },
  [{ env: { API_TOKEN: "s3cret" }, out: "6" }, { input: "abc\n", out: "3" }, { out: "", status: 1 }]);
same("upper case secret", (d) => { d.chain(d.step("API_TOKEN", { color: "violet" }), d.step("$ echo ${#API_TOKEN}")); }, [{ env: { API_TOKEN: "s3cret" }, out: "6" }]);

same("grey is commented out, orange stops", (d) => { d.chain(d.step("$ echo a"), d.step("$ echo b", { color: "grey" }), d.step("$ echo c", { color: "orange" }), d.step("$ echo d")); },
  [{ out: "a", status: 1, err: /TODO/ }, { args: ["--skip-todo"], out: "a d" }]);

same("unwritten steps stop instead of taking a branch", (d) => {
  const q = d.ask("is the disk encrypted?"), a = d.step("$ echo yes"), b = d.step("$ echo no");
  d.arrow(q, a, "yes"); d.arrow(q, b, "no");
}, [{ out: "", status: 1, err: /TODO/ }]);

same("choose from a pool, write into a pool", (d) => {
  const p = d.pool("providers\nAWS\nOVH"), i = d.step("provider = OVH", { color: "blue" }), w = d.step("$ printf 'x y\\nz\\n'"), r = d.pool("found"), l = d.ask("for each item in found"), t = d.step("$ echo \"$item-$provider\"");
  d.arrow(p, i, "", { style: "dashed" }); d.chain(i, w, l); d.arrow(w, r, "", { style: "dashed" }); d.arrow(l, t, "each");
}, [{ input: "\n", out: "x y-OVH z-OVH" }, { input: "AWS\n", out: "x y-AWS z-AWS" }, { input: "GCP\n", out: "", status: 1 }]);

same("parallel loop, then wait", (d) => {
  const p = d.pool("hosts\na\nb\nc"), q = d.ask("for each host in hosts"), t = d.step("$ sleep 0.2; echo $host >> par.txt"), z = d.step("$ sort par.txt; rm par.txt");
  d.arrow(q, t, "each", { head: "circle" }); d.arrow(q, z, "done", { head: "bar" });
}, [{ out: "a b c" }]);

same("background step beside the main path; its failure is reported", (d) => {
  const a = d.step("$ echo a"), b = d.step("$ echo b"), c = d.step("$ sleep 0.1; exit 1"), z = d.step("$ echo never");
  d.arrow(a, b); d.arrow(a, c, "", { head: "circle" }); d.arrow(b, z); d.arrow(c, z, "", { head: "bar" });
}, [{ out: "a b", status: 1, err: /background step failed/ }]);

same("remote steps from the legend", (d) => {
  const f = d.frame("legend"); d.step("run: ssh root@$target", { frame: f, raw: { backgroundColor: "#ffc9c9" } });
  d.chain(d.step("target = host1"), d.step("word = it's $target"), d.step("$ echo \"remote $word\"", { raw: { backgroundColor: "#ffc9c9" } }), d.step("$ echo local"));
}, [{ out: "[ssh root@host1] remote it's host1 local" }],
  { skip: windows ? ["python", "javascript"] : [] }); // Windows programs can't start the fake ssh, a Bash script

same("legend can redefine arrows and colours", (d) => {
  const f = d.frame("Legend"), x = d.step("", { frame: f }), y = d.step("", { frame: f });
  d.arrow(x, y, "arrow: next", { frame: f, style: "dashed" }); d.step("role: normal", { frame: f, color: "red" });
  d.arrow(d.step("$ echo a", { color: "red" }), d.step("$ echo b"), "", { style: "dashed" });
}, [{ out: "a b" }]);

same("names that clash with commands and keywords", (d) => {
  const f = d.frame("reboot"); d.step("$ echo now", { frame: f }); const g = d.frame("echo"); d.step("$ echo inside", { frame: g });
  d.chain(d.step("class = x\nlist = y\nsh = z\ntext = t"), d.step("$ echo $class $list $sh $text"), d.fn("reboot"), d.fn("echo"));
}, [{ out: "x y z t now inside" }]);

same("capitals: a question is a sentence, an assignment is exact", (d) => {
  const s = d.step("Name = bob"), q = d.ask("Network?"), a = d.step("$ echo $Name $network"), b = d.step("$ echo b");
  d.chain(s, q); d.arrow(q, a, "wired"); d.arrow(q, b, "wireless");
}, [{ args: ["--network", "wired"], out: "bob wired" }]);

same("text comparison across types", (d) => {
  const s = d.step("n = 1\nn += 1"), q = d.ask("n = 2"), a = d.step("$ echo two"), b = d.step("$ echo other");
  d.chain(s, q); d.arrow(q, a, "oui"); d.arrow(q, b, "non");
}, [{ out: "two" }]);

test("raw code goes through untouched", () => {
  const code = { bash: "> for i in 1 2; do\n>   echo $i\n> done", python: "> for i in (1, 2):\n>     print(i)", javascript: "> for (const i of [1, 2]) {\n>   console.log(i);\n> }" };
  for (const l of ALL) { const d = drawing(); d.chain(d.step(code[l]), d.end("End")); assert.equal(run(d, l).out, "1 2"); }
});

test("comments reach the code", () => {
  const d = drawing(); d.chain(d.step("# why\n$ echo a", { raw: { x: 0 } }), d.step("$ echo b", { raw: { x: 900 } })); d.note("careful here", { raw: { x: 900, y: 90 } });
  const { code } = run(d, "bash"); assert.match(code, /# why\n  echo a\n  # careful here\n  echo b/);
});

test("a shared step is written only once", () => {
  const d = drawing(), q = d.ask("kind"), r = d.ask("size"), c = d.step("$ echo shared\n$ echo more"), x = d.step("$ echo x"), y = d.step("$ echo y"), z = d.step("$ echo last");
  d.arrow(q, c, "a"); d.arrow(q, r, "b"); d.arrow(r, c, "big"); d.arrow(r, x, "small"); d.arrow(r, y, "none"); d.chain(c, z);
  for (const l of ALL) { const r1 = run(d, l, { args: ["--kind", "b", "--size", "big"] }); assert.equal(r1.out, "shared more last"); assert.equal(r1.code.match(/^ *(await )?(sh\(")?echo shared/gm).length, 1, r1.code); }
});

test("unclear drawings are refused with a reason", () => {
  assert.match(errors((d) => { const a = d.step("a"); d.arrow(a, d.step("b")); d.arrow(a, d.step("c")); }), /several ways out but asks no question/);
  assert.match(errors((d) => { const q = d.ask("ok?"); d.arrow(q, d.step("b"), "yes"); }), /"yes" and "no"/);
  assert.match(errors((d) => { const q = d.ask("kind?"); d.arrow(q, d.step("b"), "x"); d.arrow(q, d.step("c")); }), /no label/);
  assert.match(errors((d) => { d.chain(d.step("a"), d.pool("p")); }), /pool is data/);
  assert.match(errors((d) => { d.chain(d.step("a"), d.step("b")); d.chain(d.step("c"), d.step("d")); }), /different starting points/);
  assert.match(errors((d) => { d.chain(d.step("token = abc", { color: "violet" }), d.step("b")); }), /written in the drawing/);
  assert.match(errors((d) => { d.chain(d.step("$ a\n-v x"), d.step("b")); }), /follows a command/);
  assert.match(errors((d) => { const a = d.step("a"); d.arrow(a, d.step("b"), "", { raw2: { endBinding: null } }); }), /not attached/);
  assert.match(errors(() => {}), /Nothing to convert/);
});

test("selecting shapes only brings their labels and legend along", () => {
  const d = drawing(), a = d.step("$ echo a"), b = d.step("$ echo b"), c = d.step("$ echo c"); d.chain(a, b, c);
  const arrow = d.elements.find((e) => e.type === "arrow");
  const r = SchemaToCode.convert(d.elements.filter((e) => [a, b, arrow.id].includes(e.id)), "bash", { all: d.elements });
  assert.match(r.code, /echo a\n  echo b\n}/); assert.doesNotMatch(r.code, /echo c/);
});

// Random flowcharts: walking the drawing by hand must match running the code.
test("random flowcharts behave like the drawing", { timeout: 600000 }, () => {
  let seed = Number(process.env.SEED || 1);
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  writeFileSync(join(dir, "bin/bit"), `#!/usr/bin/env bash\nread -r t < tape || true\nprintf '%s\\n' "\${t:1}" > tape\n[[ \${t:0:1} != 0 ]]\n`, { mode: 0o755 });
  const total = Number(process.env.RANDOM_CHARTS || 400), refused = {};
  let compared = 0, accepted = 0;
  for (let g = 0; g < total; g++) {
    const size = 4 + rnd(8), d = drawing(), ids = [], next = [];
    const loops = rnd(2);
    for (let i = 0; i < size; i++) ids.push(i % 5 === 4 && rnd(3) === 0 ? d.end("exit 7") : rnd(2) && i < size - 1 ? d.ask("$ bit") : d.step(`$ echo s${i}\n$ echo t${i}`));
    for (let i = 0; i < size; i++) {
      const type = d.elements.find((e) => e.id === ids[i]).type;
      const target = () => (loops && rnd(4) === 0 ? rnd(size) : Math.min(size - 1, i + 1 + rnd(3)));
      if (type === "diamond") { next[i] = { yes: target(), no: target() }; }
      else if (type === "ellipse" || i === size - 1 || rnd(6) === 0) next[i] = {};
      else next[i] = { to: target() };
      next[i].type = type;
    }
    // Draw only what can be reached, as a person would.
    const seen = new Set(), todo = [0];
    while (todo.length) { const i = todo.pop(); if (i === undefined || seen.has(i)) continue; seen.add(i); todo.push(next[i].to, next[i].yes, next[i].no); }
    const gone = new Set(ids.filter((_, i) => !seen.has(i)));
    d.elements.splice(0, Infinity, ...d.elements.filter((e) => !gone.has(e.id) && !gone.has(e.containerId)));
    d.arrow(d.end("Go"), ids[0]);
    for (const i of seen) for (const k of ["to", "yes", "no"]) if (next[i][k] !== undefined) d.arrow(ids[i], ids[next[i][k]], k === "to" ? "" : k);
    const { code, diagnostics } = SchemaToCode.convert(d.elements, "bash");
    if (!code) { for (const x of diagnostics.filter((y) => y.level === "error")) { const k = x.message.replace(/".*"|\d+/g, "_").slice(0, 60); refused[k] = (refused[k] || 0) + 1; } continue; }
    accepted++;
    for (let k = 0; k < 4; k++) {
      const tape = Array.from({ length: 30 }, () => rnd(2)).join("");
      const expected = []; let at = 0, bit = 0, status = 0, moves = 0;
      while (at !== undefined && moves++ < 60) {
        const n = next[at];
        if (n.type === "ellipse") { status = 7; at = undefined; }
        else if (n.type === "diamond") at = tape[bit++] === "0" ? n.no : n.yes;
        else { expected.push(`s${at}`, `t${at}`); at = n.to; }
      }
      if (at !== undefined || bit > 30) continue; // endless on this tape
      for (const language of g % 8 === 0 && k === 0 ? ALL : ["bash"]) {
        writeFileSync(join(dir, "tape"), tape + "\n");
        const r = run(d, language);
        assert.equal(r.out, expected.join(" "), `chart ${g} ${language} ${JSON.stringify(next)}\n${r.code}`);
        assert.equal(r.status, status);
        compared++;
      }
    }
  }
  console.log(`${accepted}/${total} charts accepted, ${compared} runs compared, refused:`, refused);
  assert.ok(accepted > total / 4);
});

test("rules can be changed, and invalid saved rules are ignored", () => {
  const d = drawing(), q = d.ask("$ true"), a = d.step("$ echo a", { color: "red" }), b = d.step("$ echo b");
  d.arrow(q, a, "ja"); d.arrow(q, b, "nein");
  const rules = { colors: { red: "normal", blue: "<nope>" }, words: { yes: ["Ja"], no: ["nein"], each: [] }, arrows: null, places: [{ color: "red", host: "x y" }] };
  const { code } = SchemaToCode.convert(d.elements, "bash", { rules });
  assert.match(code, /if true; then\n    echo a/); assert.doesNotMatch(code, /confirm/);
  const clean = SchemaToCode.completeRules(rules);
  assert.equal(clean.colors.blue, "input"); assert.deepEqual(clean.places, []); assert.deepEqual(clean.words.each, SchemaToCode.DEFAULT_RULES.words.each);
  assert.deepEqual(SchemaToCode.completeRules("garbage"), SchemaToCode.DEFAULT_RULES);
});

// Only "$" and "> " lines may become code. Everything else is text, whatever it contains.
test("text in a drawing can't inject code", () => {
  const evil = ["'; touch PWNED; '", '"; touch PWNED; "', "$(touch PWNED)", "`touch PWNED`", "x\u2028import('fs').then(f => f.writeFileSync('PWNED', ''))", "x\rtouch PWNED",
    "${require('fs').writeFileSync('PWNED','')}", "{open('PWNED','w')}", '"""\nopen("PWNED","w")\n"""', "*/ touch PWNED /*", "\\", "\\'; touch PWNED #", "\u0001x\u0002", "${x[$(touch PWNED)]}"];
  const refused = [];
  for (const text of evil) {
    for (const l of ALL) {
      const d = drawing(), flat = text.replace(/[\n\r\u2028]/g, " ");
      const f = d.frame("fn " + text); d.step("$ true", { frame: f });
      const s = d.end(text), p = d.pool("items\n" + flat), loop = d.ask("for each it in items"), body = d.step("copy = " + flat);
      const q = d.ask("copy?"), t = d.step("a " + text), call = d.fn("fn " + text), red = d.step("r " + text, { color: "red" });
      d.note(text, { raw: { x: 0, y: 90 } });
      d.chain(s, call, loop); d.arrow(loop, body, "each"); d.arrow(loop, red, "done"); d.chain(red, t, q);
      d.arrow(q, d.end("exit 3"), flat.replaceAll(",", " ")); d.arrow(q, d.end(text), "else");
      const { code, diagnostics } = SchemaToCode.convert(d.elements, l);
      if (!code) { refused.push([l, text, diagnostics[0].message]); continue; } // refusing is safe too
      run(d, l, { args: ["--yes", "--skip-todo"] });
      assert.ok(!existsSync(join(dir, "PWNED")), l + " " + text + "\n" + code);
      const ast = { bash: ["bash", ["-n"]], python: [RUN.python[0], ["-m", "py_compile"]], javascript: ["node", ["--check"]] }[l];
      const r = spawnSync(l === "bash" ? RUN.bash[0] : ast[0], [...ast[1], join(dir, "script." + RUN[l][1])], { encoding: "utf8" });
      assert.equal(r.status, 0, l + " " + JSON.stringify(text) + r.stderr + code);
    }
  }
  assert.deepEqual(refused, [], "every hostile drawing must really be tested");
});

test("a value that looks like a number expression is not evaluated", () => {
  const d = drawing(), i = d.step("n", { color: "blue" }), q = d.ask("n > 3"); d.chain(i, q); d.arrow(q, d.step("n += 1"), "yes"); d.arrow(q, d.end("End"), "no");
  for (const l of ALL) {
    const r = run(d, l, { args: ["--n", "a[$(touch PWNED)]"] });
    assert.equal(r.status, 1); assert.match(r.err, /Not a whole number/); assert.ok(!existsSync(join(dir, "PWNED")));
  }
});

test("the committed plugin matches the sources", () => {
  const main = readFileSync(new URL("../main.js", import.meta.url), "utf8");
  assert.ok(main.includes("module.exports = SchemaToCodePlugin"));
  assert.doesNotMatch(main.slice(main.indexOf('require("obsidian")')), /innerHTML|\beval\b|new Function|fetch\(|requestUrl|child_process/);
  const version = (f) => JSON.parse(readFileSync(new URL("../" + f, import.meta.url), "utf8")).version;
  assert.equal(version("manifest.json"), version("package.json"));
});
