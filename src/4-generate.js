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
