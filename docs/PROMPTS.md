# Prompts

Prompt templates, their syntax, lint, and staged prompts. Templates and variables are edited on the **Templates** and **Variables** pages; where they are stored is in [DATA.md](DATA.md#prompt-history-and-shipped-defaults). The renderer is `server/lib/prompt-template.js`.

## Template syntax

| Syntax | Renders |
|--------|---------|
| `{{name}}` | The value of `name`. Whitespace inside the braces is ignored: `{{ name }}` is the same. |
| `{{a.b.c}}` | A dotted path into objects and arrays (`{{items.0}}` is the first item). |
| `{{.}}` | The current item inside a section. |
| `{{#name}}...{{/name}}` | A section. Skipped when the value is missing, `false`, `null`, `0`, `""` or an empty array. An array renders the body once per item, with the item as the context; any other value renders it once, with the value as the context. |
| `{{^name}}...{{/name}}` | An inverted section: renders only when the value is missing, falsy or an empty array. |
| `{{! note }}` | A comment. Renders nothing; may span lines. |

Names are letters, digits, `_` and `-`, joined by dots. Inside a section a name is looked up on the current item first, then outward to the top level. A dotted name stops at the first level that has its first part: inside `{{#item}}`, `{{a.b}}` reads `item.a.b` when `item` has an `a`, and does not fall back to the top-level `a.b`.

How values become text:

- Strings as they are; numbers and booleans as `String(value)`; `null` and missing values as nothing.
- An array as its items, one per line.
- An object as indented JSON.

**Values are inserted literally.** There is no HTML escaping, `$&` and `$1` stay as typed, and a value is never read as a template: a memory or a message that contains `{{secret}}` reaches the model as those characters.

**Unknown names render as nothing.** Strict rendering (`render(template, view, { strict: true })`) throws instead, listing each unknown name with its line and column.

**Standalone lines.** A section, inverted, closing or comment tag alone on its line (only spaces or tabs around it) removes the whole line, newline included, so this:

```
Start
{{#memory}}
Memory: {{memory}}
{{/memory}}
End
```

renders `Start\nMemory: bees\nEnd` or `Start\nEnd`, with no blank lines. A variable alone on its line is content and stays. Staged prompt templates always work this way. Templates on the Templates page do when **Remove the line of a section or comment tag that stands alone on it** is ticked (`"trimStandalone": true`), which is the default for new templates; existing templates without it keep every newline, so their output is unchanged.

Not supported, and reported by lint: partials `{{> name}}`, delimiter changes `{{= =}}`, triple braces `{{{name}}}` and `{{& name}}` (values are never escaped, so `{{name}}` already inserts them as they are).

## Lint

Lint reports, each with a 1-based line and column:

- a section that is never closed, a closing tag with no open section, and a closing tag that does not match the open one;
- a tag with no closing `}}`, an empty tag, and an invalid name;
- the unsupported syntax above.

Saving a template with lint errors is refused (the Templates page shows them under the editor), and a stored template that does not lint (edited by hand, say) fails to build with its errors instead of sending broken tags to the model. Unit tests check that every shipped template and staged prompt lints clean (`tests/unit/guards/prompt-lint.test.js`) and that the shipped templates render byte-for-byte as before (`tests/unit/prompt-golden.test.js`).

## Staged prompts

A staged prompt runs as a series of AI calls. Each stage renders its own template, calls the model, and its output can be used by the stages after it. Each is a directory:

```
stages/short-note/
├── stage-config.json
├── outline.md
├── draft.md
└── tighten.md
```

Shipped ones are in `data_template/prompts/stages/`, yours in `data/prompts/stages/`; yours replace a shipped one of the same name (see [DATA.md](DATA.md#staged-prompts)). Names are lower-case letters, digits, `_` and `-`, at most 48 characters.

### stage-config.json

```json
{
  "description": "Write a short note in three passes",
  "inputs": [
    { "name": "topic", "description": "What the note is about" },
    { "name": "audience", "required": false }
  ],
  "stages": [
    { "name": "outline", "tier": "light", "output": "json", "include": ["topic", "audience"], "maxTokens": 400, "temperature": 0.3 },
    { "name": "draft", "tier": "medium", "include": ["topic", "stages.outline.output"], "preset": "my-preset" }
  ]
}
```

| Key | Meaning |
|-----|---------|
| `description` | Optional text. |
| `inputs` | Values the caller passes to a run. An entry is a name (a required input) or `{ "name", "description"?, "required"? }`; `required` defaults to `true`. `stages` is reserved. |
| `stages` | The stages, in the order they run. At least one. |

Each stage:

| Key | Meaning |
|-----|---------|
| `name` | Required. Its template is `<name>.md` in the same directory. |
| `tier` | Required: `light`, `medium` or `deep` (the preset's model tiers). |
| `preset` | Optional preset id. Without it the stage uses the chat assignment's preset. `provider` is accepted as another name for it; set one or the other. |
| `output` | `text` (default) or `json`. A `json` reply is parsed (a code fence or a sentence before or after the JSON is tolerated); if it does not parse, the stage is asked once more with a reminder to reply with valid JSON only, and fails if the second reply does not parse either. |
| `include` | The elements the template may use: an input name, a stored variable id (the Variables page), or an earlier stage's output as `stages.<name>.output`. Only these are visible to the template. For an input that is also a stored variable, the value passed to the run wins and the variable fills in when it is not passed. |
| `maxTokens` | Optional, 1 to 200000. |
| `temperature` | Optional, 0 to 2. |
| `description` | Optional text. |

A `json` output is an object or array to the later stages, so they can walk it: `{{stages.outline.output.title}}`, or `{{#stages.outline.output.points}}- {{.}}{{/stages.outline.output.points}}`. Inserted whole, it renders as indented JSON.

Validation is strict and runs every time a staged prompt is read. Each problem names its file (`stages/<name>/stage-config.json` or `stages/<name>/<stage>.md`, with a line and column for template problems):

- unknown keys at the top level, in a stage or in an input; an unknown tier or output format; a bad preset id; `maxTokens` or `temperature` out of range; duplicate stage or input names;
- an unknown element: not an input or stored variable, a stage that runs later, the stage's own output, or a stage that does not exist;
- a missing `<stage>.md`, or a `.md` file that is not a stage;
- template lint errors, and a name used outside any section that the stage does not include.

A staged prompt with errors is listed but not run.

### Running

`runStaged(name, inputs, { dryRun })` (`server/services/prompt-stages.js`) runs the stages in order. Each AI call goes through the normal provider path, so retries, fallbacks, cooldowns and the usage ledger apply; ledger lines carry the feature `prompt-stage:<name>`. The first failed stage stops the run. The result:

```json
{
  "success": true,
  "name": "short-note",
  "source": "shipped",
  "dryRun": false,
  "outputs": { "outline": { "title": "...", "points": ["..."] }, "draft": "...", "tighten": "..." },
  "stages": [
    { "name": "outline", "format": "json", "tier": "light", "prompt": "...", "preset": "my-preset", "calls": 1, "model": "...", "usage": {}, "durationMs": 812, "output": {} }
  ],
  "durationMs": 2410
}
```

A failure has `success: false`, `failedStage`, `error`, the error `kind` or `code` when there is one (for example `invalid-json`, `rate-limit`, `PRESET_NOT_READY` with its `fix`), and the stages that ran, the failed one last with its `error`. A missing required input fails before anything runs (`code: "MISSING_INPUTS"`).

A **dry run** renders every stage without calling AI: earlier outputs become `[output of stage "<name>"]` and inputs that were not passed become `[<input>]`. The Templates page lists staged prompts with **Lint** and **Dry render** buttons; staged prompts are edited as files.

The shipped example, `short-note`, outlines a note as JSON (light tier), drafts it from the outline, then tightens the draft.

## API

All under `/api/prompts`, owner only like every `/api` route.

| Route | What it does |
|-------|--------------|
| `POST /lint` | `{ template }` → `{ valid, errors: [{ line, column, message }], names }` |
| `GET /stages` | Staged prompts: `{ name, source, description, inputs, stages, valid, errorCount }` each |
| `GET /stages/:name` | One staged prompt with its stage configs, templates and `errors` |
| `POST /stages/:name/lint` | `{ valid, errors }` |
| `POST /stages/:name/run` | `{ inputs, dryRun }` → the run result above. 400 for an invalid staged prompt or missing inputs, 404 for an unknown name, 409 when a preset is not ready or none is assigned; at most 20 runs a minute. |
