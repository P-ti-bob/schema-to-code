// Joins src/ into main.js (the Obsidian plugin) and dist/ (for the CLI and tests). No dependencies.
import { readFileSync, writeFileSync as write, mkdirSync } from "node:fs";
const src = (name) => readFileSync(new URL(`src/${name}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const parts = ["1-read.js", "2-meaning.js", "3-structure.js", "4-generate.js"].map(src).join("\n");
const core = `const SchemaToCode = (() => {\n${parts}\nreturn { convert, completeRules, DEFAULT_RULES, LANGUAGES };\n})();\n`;
mkdirSync(new URL("dist/", import.meta.url), { recursive: true });
write(new URL("dist/schema-to-code.mjs", import.meta.url), core + "export default SchemaToCode;\n");
write(new URL("main.js", import.meta.url), `"use strict";\n// Built from src/ by build.mjs: edit the files there instead.\n\n${core}\n${src("plugin.js")}`);
