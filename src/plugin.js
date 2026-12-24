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
