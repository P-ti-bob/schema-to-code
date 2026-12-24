// Rebuilds the example: npm run build && node examples/make.mjs
import { writeFileSync } from "node:fs";
import SchemaToCode from "../dist/schema-to-code.mjs";
import { drawing } from "../test/draw.mjs";
const d = drawing();
const at = (x, y, width = 200, height = 80) => ({ x, y, width, height });
const dashed = { style: "dashed" };

const start = d.end("Deploy website", { raw: at(0, 240, 180) });
const envs = d.pool("environments\nstaging\nproduction", { raw: at(260, 60, 200, 90) });
const env = d.step("environment", { color: "blue", raw: at(260, 240) });
const build = d.step("build the site", { raw: at(540, 240) });
const live = d.ask("environment = production?", { raw: at(820, 205, 280, 150) });
const backup = d.step("back up\nthe live site", { color: "red", raw: at(1220, 60) });
const servers = d.pool("servers\nweb1\nweb2", { raw: at(1220, 420, 200, 90) });
const each = d.ask("for each server", { raw: at(1210, 215, 220, 130) });
const upload = d.step("$ echo \"upload to $server\"", { raw: at(1560, 60, 270) });
const check = d.step("site answers", { color: "green", raw: at(1560, 240) });
const rollback = d.step("roll back", { raw: at(1560, 420) });
const failed = d.end("Failed (1)", { raw: at(1860, 420, 180) });
const done = d.end("Done", { raw: at(1860, 240, 180) });
d.note("Asks before touching production", { raw: { x: 1180, y: 25 } });

d.chain(start, env, build, live);
d.arrow(envs, env, "", dashed); d.arrow(servers, each, "", dashed);
d.arrow(live, backup, "yes"); d.arrow(live, each, "no"); d.arrow(backup, each);
d.arrow(each, upload, "each"); d.arrow(each, check, "done");
d.arrow(check, done); d.arrow(check, rollback, "", { style: "dotted" }); d.arrow(rollback, failed);

const here = (f) => new URL(f, import.meta.url);
writeFileSync(here("deploy.excalidraw"), JSON.stringify({ type: "excalidraw", version: 2, source: "schema-to-code", elements: d.elements, appState: { viewBackgroundColor: "#ffffff", gridSize: null }, files: {} }, null, 1) + "\n");
for (const [language, { extension }] of Object.entries(SchemaToCode.LANGUAGES)) {
  const { code, diagnostics } = SchemaToCode.convert(d.elements, language);
  for (const x of diagnostics) console.error(language, x.level, x.message);
  if (code) writeFileSync(here("deploy." + extension), code);
}
