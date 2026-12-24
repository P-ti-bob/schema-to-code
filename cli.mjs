#!/usr/bin/env node
// node cli.mjs drawing.excalidraw bash > script.sh
import { readFileSync } from "node:fs";
import SchemaToCode from "./dist/schema-to-code.mjs";

const [file, language = "bash"] = process.argv.slice(2);
if (!file) {
  console.error(`Usage: node cli.mjs <drawing.excalidraw> [${Object.keys(SchemaToCode.LANGUAGES).join("|")}]`);
  process.exit(2);
}
let source = readFileSync(file, "utf8");
if (file.endsWith(".md")) {
  const block = /```json\n([\s\S]*?)\n```/.exec(source);
  if (!block) {
    console.error("This Obsidian drawing is compressed. Export it as .excalidraw, or use the Obsidian script.");
    process.exit(2);
  }
  source = block[1];
}
const { code, diagnostics } = SchemaToCode.convert(JSON.parse(source).elements, language);
for (const d of diagnostics) console.error(`${d.level}: ${d.message}`);
if (code === null) process.exit(1);
process.stdout.write(code);
