# Schema to Code

An Obsidian plugin that turns [Excalidraw](https://github.com/zsviczian/obsidian-excalidraw-plugin) flowcharts into Bash, JavaScript or Python scripts.
It never changes the drawing, and refuses unclear drawings instead of guessing.

![Example flowchart](examples/deploy.png)

This drawing becomes [deploy.sh](examples/deploy.sh), [deploy.mjs](examples/deploy.mjs) or [deploy.py](examples/deploy.py). The heart of the Bash version:

```bash
ask environment environment '' "${environments[@]}"
build_the_site
if [[ $environment == production ]]; then
  confirm 'back up the live site'
  back_up_the_live_site
fi
for server in "${servers[@]}"; do
  echo "upload to $server"
done
```

## Everything you can draw

Shapes, arrows, colours, loops and refused drawings on one page, each with the Bash it produces. Click the image to zoom.

[![Every drawing action of Schema to Code](examples/features.svg)](examples/features.svg)

## Install

You need Obsidian 1.8.7 or later with the Excalidraw plugin.

1. Create the folder `.obsidian/plugins/schema-to-code` in your vault.
2. Copy `main.js`, `manifest.json` and `styles.css` from this repository into it.
3. Restart Obsidian and enable **Schema to Code** in Settings → Community plugins.

## Use

1. Open a drawing and select a part of it, or nothing for the whole drawing.
2. Click the ribbon button, or run **Schema to Code: Generate code from the selection** from the command palette.
3. Copy the code, or save it in the vault. Existing files are never overwritten.

If something is unclear, you get a list of problems instead. **Show** selects the shape concerned.

Without Obsidian: `npm run build`, then `node cli.mjs drawing.excalidraw python > script.py`

## Rules

These are the defaults. Change them for every drawing in the plugin settings, or for one drawing with a [legend](#legend).

### Shapes

| Shape | Meaning |
|---|---|
| Ellipse | Start or end. `exit 3`, `Failed (3)` or `error` stop the script with an error code |
| Rectangle | Step. If its text is the name of a frame, it calls that function (sharp or rounded corners both work) |
| Frame | Function. The frame name is the function name |
| Diamond, `yes` / `no` arrows | `if` |
| Diamond, other labelled arrows | Choice. `AWS, GCP` on one arrow means either; `else` catches the rest |
| Diamond `for each x in pool` | Loop, with `each` and `done` arrows. The arrow back is optional |
| Dashed rectangle | Pool: name on the first line, then one item per line |
| Loose text | Comment on the shape it points to, is grouped with, or is nearest to |

### Text inside shapes

| Text | Meaning |
|---|---|
| `$ command` | Shell command, in all three languages |
| `> code` | Raw code in the target language |
| `x = value`, `x = $ command`, `x += 1` | Variable. Use it as `$x` |
| `# text` | Comment |
| Any sentence | A function for you to write |

Questions: `retries < 3`, `os = linux`, `$ test -f file`, a variable name, or a sentence (a function for you to write).
If a question uses a variable that nothing sets, the script asks for it, or takes it as an option (`--machine-type server`).

### Arrows

| Arrow | Meaning |
|---|---|
| Solid | Next step |
| Dashed | Data. Pool to blue step: list of choices. Pool to loop: items. Step to pool: add the result |
| Dotted | Where to go if the step fails. Without one, a failure stops the script |
| Circle head | Run the target in the background |
| Bar head | Wait for background steps first |
| No head | Note, not part of the flow |

### Stroke colours (any shade)

| Colour | Meaning |
|---|---|
| Black | Normal |
| Red | Asks for confirmation (`--yes` skips it) |
| Orange | Not written yet: stops the script (`--skip-todo` continues) |
| Blue | User input: a variable name, or `name = default` |
| Violet | Secret: read from an environment variable or a hidden prompt; command output is hidden |
| Green | Check: stops the script if it is false |
| Grey | Disabled, kept as a comment |

### Legend

Add a frame named `legend`. It applies even when it isn't selected. Inside it, draw an example and write:

- `run: ssh user@host` or `run: local`: meaning of that **background** colour
- `role: destructive` (or `todo`, `input`, `secret`, `check`, `disabled`, `normal`): meaning of that **stroke** colour
- `kind: pool` (or `action`, `call`, `decision`, `terminal`): meaning of that **shape**
- `arrow: failure` (or `next`, `data`, `background`, `wait`, `note`) as an arrow's label: meaning of that **arrow**

## Running the scripts

- **Linux:** Bash 4.4 or later; Python 3.9 or Node.js 20 for those languages.
- **Windows:** install [Git for Windows](https://gitforwindows.org), which includes Bash. Run `.sh` files from Git Bash. The Python and JavaScript scripts find Git Bash themselves; set `SCHEMA_BASH` to use another one.
- `$` commands always run with Bash, and remote steps use `ssh`.
- In JavaScript and Python each `$` command gets a new shell: write `$ cd folder && command` on one line.
- Remote commands can't ask questions such as a `sudo` password.

## Security

- The plugin only reads the drawing and writes the file you save. It makes no network requests and never runs the generated code.
- Only lines starting with `$` or `>` become code. Other text is quoted, whatever it contains, and [tests](test/test.mjs) check it.
- **Read a script before running it**, especially if the drawing comes from someone else: its `$` and `>` lines are real commands.
- Don't write passwords in a drawing. Use a violet shape, which reads the value when the script runs.

## Development

No dependencies: `npm test` builds `main.js` from `src/` and runs the tests. It needs Node.js 22, Python 3 and Bash.

## License

[MIT](LICENSE)
