# void-plugin-finetune

Fine-tuning for void-server: build a curated training dataset from your own chats and memories, then train a QLoRA (or LoRA) adapter with [Axolotl](https://github.com/axolotl-ai-cloud/axolotl) on this machine, on an ssh host or on an HTTP runner you configure.

The plugin ships in-tree and loads by default, but it does nothing until you act: no environment probe, export or job runs on its own. Everything is on the **Fine-tune** page (owner only), in three tabs.

## Datasets

1. **Sources.** Chats (all, or the ones you pick; by space; by message date) and memories (by category and scope). A chat becomes one item per conversation or one item per question and answer; only user and assistant turns of the chat's active branch are used, same-role runs are merged, a leading assistant turn and a trailing user turn are dropped. A memory becomes a fixed question and the memory as the answer: *What do you remember about &lt;tags&gt;?*, or *Share a memory from the &lt;category&gt; category.* when it has no tags.
2. **Curation.** Preview shows every item with its status, size and token estimate (about four characters per token, plus four per turn). Untick an item to exclude it. Duplicates (same text after lower-casing and collapsing whitespace) are dropped, as are items outside the minimum and maximum character counts. Kept items are split into train and validation by a seeded shuffle of their ids, so the same items and seed always give the same split.
3. **Export.** Writes `train.jsonl`, `val.jsonl` and `manifest.json` (see [Files](#files)). With **Rewrite memory items with AI** on, your AI provider (light tier) turns each memory into a natural question and answer, one call per memory and at most 500 per export; the memory goes to the model as untrusted data, and an unusable answer keeps the fixed template.

### Safety

- **Secrets.** Every turn is checked with the core secret scrubber's patterns (API keys, JWTs, GitHub and AWS tokens, private-key blocks, bearer headers, URL passwords, BIP39 mnemonics and any secret value the server knows). The plugin adds stricter dataset-only shapes: long base58 strings (signing keys), JSON byte arrays (keypair files), 64-hex keys next to a key word, `password=`-style assignments, and mnemonics written as numbered or comma-separated lists. An item with any match is **dropped**, not redacted; the preview counts them per kind and shows no text for them. AI rewrites are checked again.
- **Untrusted memories.** Memories from federation peers and the marketplace were written by someone else and are left out unless you turn on **Include untrusted memories**.
- **No wallet data.** The plugin reads chats and memories through the read-only `datasets` capability; it has no access to wallets, keys or the secrets store beyond its own runner token.

### Formats and Axolotl types

| Format | One JSONL line | Axolotl dataset `type:` |
|--------|----------------|-------------------------|
| `chat` | `{"messages": [{"role": "system"?, ...}, {"role": "user", "content": "..."}, {"role": "assistant", "content": "..."}]}` | `chat_template` with `field_messages: messages` |
| `alpaca` | `{"instruction": "...", "input": "...", "output": "..."}`: the last user turn, the earlier turns as a transcript, the last assistant turn | `alpaca` |
| `sharegpt` | `{"conversations": [{"from": "system"?, ...}, {"from": "human", "value": "..."}, {"from": "gpt", "value": "..."}]}` | `chat_template` with `field_messages: conversations`, `message_property_mappings: {role: from, content: value}` and `roles: {user: [human], assistant: [gpt], system: [system]}` (Axolotl releases before 0.8 also accepted `type: sharegpt`) |

The optional system prompt goes into `chat` and `sharegpt` records only (Alpaca has no system field). The generated config trains on assistant turns only (`roles_to_train: [assistant]`, `train_on_eos: turn`). In your own Axolotl config, point `datasets[].path` at `train.jsonl` with `ds_type: json`, and `test_datasets[].path` at `val.jsonl` with `split: train` and `val_set_size: 0`.

## Training

The **Training** tab generates an Axolotl YAML from a small form and shows it before you run anything (**Show YAML**):

| Field | Bounds | Default |
|-------|--------|---------|
| Base model | Hugging Face id `owner/name` | (required) |
| Adapter | `qlora` (4-bit base, `paged_adamw_8bit`) or `lora` | `qlora` |
| Chat template | `tokenizer_default`, `chatml`, `llama3`, `mistral_v1`, `gemma`, `qwen_25`, `phi_3` (not for Alpaca) | `tokenizer_default` |
| LoRA r / alpha / dropout | 1-256 / 1-1024 / 0-0.5 | 16 / 32 / 0.05 |
| Sequence length | 128-32768 | 2048 |
| Micro batch / gradient accumulation | 1-64 / 1-256 | 2 / 4 |
| Epochs | 1-50 | 3 |
| Learning rate | 0.000001-0.01 | 0.0002 |

Base models without a chat template of their own need a named template such as `chatml`.

### Targets

- **This machine.** Needs Python 3, PyTorch with CUDA and Axolotl (the `axolotl` command, or the `axolotl` and `accelerate` packages, run as `accelerate launch -m axolotl.cli.train`). The page probes these with a fixed script (`python3 -c ...`, argument array, 30 s timeout) when you open it and on **Check again**. Without CUDA it says so (on a Mac: *This Mac has no CUDA GPU*) and the page is export-only for this target.
- **ssh host.** Pick a `Host` alias from your `~/.ssh/config` (explicit names only; `Include`d files and wildcard patterns are not read), and a remote directory (default `void-finetune`, relative to the remote home). A job runs `ssh -o BatchMode=yes -o ConnectTimeout=15 -- <host> mkdir -p <dir>/<job>`, `scp -B -q -- train.jsonl val.jsonl config.yml <host>:<dir>/<job>/` and `ssh ... -- <host> axolotl train <dir>/<job>/config.yml`; the config names the remote paths and the output goes to `<dir>/<job>/out` on the host. Cancel stops the local ssh process and runs `pkill -TERM -f <dir>/<job>/config.yml` on the host. Users, keys, ports and jump hosts stay in your ssh config; batch mode means a host that asks for a password fails instead of hanging.
- **HTTP runner.** A service you run next to a GPU, reached over https (plain http only to localhost, for example through an ssh tunnel). Its bearer token is stored encrypted as the named secret `void-plugin-finetune/RUNNER_TOKEN` and never shown.

### HTTP runner contract

All requests carry `Authorization: Bearer <token>` and JSON bodies; answers are JSON (at most 1 MiB).

| Request | Body | Answer |
|---------|------|--------|
| `POST <url>/jobs` | `{ "name": "<job id>", "config": "<Axolotl YAML>", "files": { "train.jsonl": "...", "val.jsonl": "..." } }` | `{ "id": "<runner job id>" }` (`^[A-Za-z0-9_-]{1,80}$`) |
| `GET <url>/jobs/<id>` | | `{ "state": "queued" \| "running" \| "succeeded" \| "failed" \| "cancelled", "progress": { "step", "total", "loss", "evalLoss", "epoch" }?, "adapterPath": "..."?, "error": "..."? }` |
| `GET <url>/jobs/<id>/logs?since=<n>` | | `{ "lines": ["..."], "next": <n> }` (new log lines after cursor `n`) |
| `POST <url>/jobs/<id>/cancel` | | any 2xx |

The YAML names the files relative to the job's working directory (`train.jsonl`, `val.jsonl`, `out`, `prepared`), so the runner writes the files into a fresh directory and runs `axolotl train config.yml` there. void-server polls every two seconds while the job runs; after 30 failed polls in a row the job fails.

## Jobs

One job runs at a time; the rest wait in a queue. States: `queued`, `preparing` (copying files, submitting), `running`, `succeeded`, `failed`, `cancelled`, `interrupted`. The **Jobs** tab shows each job's progress parsed from the trainer's log (step / total from the training progress bar, loss, eval loss, epoch), the last 200 log lines (scrubbed of secrets), and a cancel button. You get a notification when a job finishes, fails or is interrupted.

Local and ssh jobs run through a small launcher (`server/launch.js`) in their own process group, with output going to the job's `train.log`, so they keep running across a server restart; the launcher writes `exit.json` when the trainer ends. On restart a running job is reattached when its process is alive and is our launcher for that job, finished from `exit.json` when the process ended meanwhile, and marked `interrupted` otherwise (also for a job that was still preparing). Cancel sends SIGTERM to the process group and SIGKILL 15 seconds later.

Jobs are followed by the plugin's worker, so they only advance while the **Plugin workers** feature (Settings › Features) is on.

### After training

A successful local job shows its adapter directory (`jobs/<id>/out`). **Register with Ollama** writes a `Modelfile` next to the job:

```
FROM <Ollama base model, e.g. llama3.2:1b>
ADAPTER <absolute path of the adapter directory>
```

and runs `ollama create <name> -f <Modelfile>` when the `ollama` command is installed and answers `ollama list` (the endpoint comes from `OLLAMA_URL`, without `/v1`). Otherwise it shows that command for you to run. The Ollama base must be the same model the adapter was trained on; Ollama imports safetensors adapters for Llama, Mistral and Gemma architectures. Remote jobs show the adapter's remote path; copy it back (for example with `scp -r <host>:<dir>/<job>/out .`) before registering it yourself.

## Files

Under `data/void-plugin-finetune/`:

| Path | Contents |
|------|----------|
| `datasets/<id>/train.jsonl`, `val.jsonl` | One record per line in the chosen format (0600) |
| `datasets/<id>/manifest.json` | Name, format, Axolotl type, counts (train, validation, excluded, dropped per reason, secret kinds, untrusted skipped), token estimate, sources and filters used, split ratio and seed, rewrite counts, and bytes, lines and sha256 of each JSONL file |
| `jobs/<id>/job.json` | The job record: state, target, dataset, form, times, pid, progress, last 200 log lines, exit code, error, adapter path, remote host and directory or runner job id (never the token) |
| `jobs/<id>/config.yml` | The generated Axolotl config |
| `jobs/<id>/train.log`, `exit.json` | Trainer output and exit record (local and ssh jobs) |
| `jobs/<id>/out/`, `prepared/` | The adapter and Axolotl's tokenized dataset cache (local jobs) |
| `jobs/<id>/Modelfile` | Written by Register with Ollama |
| `settings.json` | ssh host alias, remote directory and runner URL |

Deleting a dataset or a finished job from the page removes its directory.

## API

All routes are owner-only, under `/api/finetune`: `GET /status`, `POST /environment/refresh`, `GET /sources`, `POST /preview`, `GET`/`POST /datasets`, `GET`/`DELETE /datasets/:id`, `GET /datasets/:id/files/:file`, `POST /config/preview`, `PUT /settings`, `PUT`/`DELETE /runner-token`, `GET`/`POST /jobs`, `GET`/`DELETE /jobs/:id`, `POST /jobs/:id/cancel`, `POST /jobs/:id/ollama`. Exports, deletions, launches, cancels, Ollama registrations, settings and token changes are audited as `plugin.finetune.*`.

## Tests

`plugins/void-plugin-finetune/tests/` runs with `npm run test:unit`: dataset building per format, the secret and untrusted filters, dedupe, split determinism, YAML generation and bounds, command construction (argument arrays, injection attempts refused), the job state machine with a fake trainer (`support/fake-axolotl.js`, a node script printing Axolotl-shaped progress), cancel, restart recovery, the ssh steps with faked commands and the HTTP runner against a fake fetch. Nothing trains, opens a network connection or runs ssh.

`VOID_FINETUNE_FAKE_TRAINER=1` (off unless set) makes local jobs run that fake trainer instead of Axolotl, for trying the page on a machine without a GPU. The page shows a **Test trainer** badge while it is on.
