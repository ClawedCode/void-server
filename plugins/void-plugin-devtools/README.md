# void-plugin-devtools

Owner-only operations on the machine and checkout void-server runs from, on one page with three tabs: **Processes**, **Git** and **Agent**.

> **This plugin grants whoever holds the owner session control over processes, git and CLI agents.** It ships enabled, like every in-tree plugin (the plugin system has no "off until switched on" flag). If you don't want it, turn it off on the Plugins page (`/plugins`) and restart the server; its routes are then gone. Everything below needs the owner key or an owner session, and every action that changes something is written to the audit log.

## What this can do

| Tab | Can | Cannot |
|-----|-----|--------|
| Processes | List every process owned by the same OS user as the server (pid, parent, name, CPU, memory, elapsed time, command line cut at 300 characters), with the server, its PM2 daemon, the process that started it and the server's children marked. Stop one with SIGTERM, then, if it is still running, force it with SIGKILL. | Signal pid 1, the server itself, the process that started it, its PM2 daemon or another user's process; send any other signal; kill anything while the server runs as root. |
| Git | For the void-server checkout only: show the branch and whether it is ahead of or behind its upstream (as of the last fetch), list changes (`git status`), show a file's staged or unstaged diff, stage and unstage files, and commit what is staged with a message, as the configured git identity, with the repository's hooks. | Pick another repository or path, push, pull, fetch, amend, skip hooks (`--no-verify`), switch branches, reset, or check out or restore working-tree files. |
| Agent | Run one of your AI presets that uses a CLI harness (Claude Code, Codex, OpenCode, Antigravity) with a prompt, in the checkout, and watch its output as it arrives. One session at a time, cancellable, with a timeout (5 to 60 minutes). Past sessions are kept with their output. | Pass any permission-bypass flag. The harness runs with exactly the arguments chat gives it (Claude Code and OpenCode with tools off, Codex in its read-only sandbox, Antigravity in plan mode), so an agent here can read and answer but not change files. Built-in (HTTP API) presets are not offered. |

## How it stays contained

- **Commands.** `ps` and `git` run through one wrapper (`server/exec.js`): `execFile` with a program from a fixed list, an argument array and `shell: false`. No request ever names a program, and no value is ever read as shell syntax.
- **Processes.** `ps -A -ww -o pid=,ppid=,uid=,pcpu=,pmem=,etime=,comm=` and `ps -A -ww -o pid=,args=` with `LC_ALL=C`. A pid must be a plain positive whole number (a negative pid would signal a process group); the signal must be `SIGTERM` or `SIGKILL`. Before signalling, the process list is read again: the pid must still belong to the server's user, must not be protected, and its command line must still match the one the confirm dialog showed (otherwise 409, refresh and retry).
- **Git.** The repository is the directory the server runs from, and it must be the top of its work tree. Every call is `git --literal-pathspecs -c core.fsmonitor=false ...` with fixed arguments; variables that would point git elsewhere (`GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE` and similar) are dropped. A path from a request must be relative, without `..`, `.` or empty segments, must not start with `-` or `:`, must not be inside `.git`, must be listed in the current `git status`, and must not resolve outside the repository through a symlink; paths always follow `--`. Diffs use `--no-ext-diff --no-textconv` and stop at 512 KiB (4000 lines on the page). The commit message (at most 10000 characters, no control characters other than newlines and tabs) goes to `git commit -F -` on stdin.
- **Agent.** Runs go through the core `checkout` capability, which uses the same harness runner as chat (`server/services/ai/run-harness.js`); only the working directory changes. A harness whose invocation would carry a permission-bypass flag is not offered (the page lists every preset that is not offered and why), and the runner refuses such a flag again just before it starts the CLI. The prompt (at most 20000 characters) is scrubbed of known secrets before the CLI sees it; the output is scrubbed before it is shown or stored.
- **Audit.** `plugin.devtools.process.kill` (pid; signal, process name, `sent` or `refused` with the status, whether it is still alive), `plugin.devtools.git.stage` and `git.unstage` (path count), `plugin.devtools.git.commit` (commit sha; file count, message length), `plugin.devtools.agent.start` (session id; preset, harness, prompt length, timeout) and `plugin.devtools.agent.cancel`. Never command lines, paths, messages, prompts or output.

## API

All routes are under `/api/devtools` (the mount path follows the plugin's), owner only:

| Route | What it does |
|-------|--------------|
| `GET /status` | The checkout root and whether the test checkout is in use |
| `GET /processes` | `{ self, processes }` |
| `POST /processes/:pid/kill` | `{ signal: 'SIGTERM' \| 'SIGKILL', expectedCommand? }` -> `{ pid, signal, name, alive }` |
| `GET /git/status` | `{ branch, detached, oid, upstream, ahead, behind, files }` |
| `GET /git/diff?path=&staged=1` | `{ path, staged, lines, truncated }` (lines as the DiffViewer takes them) |
| `POST /git/stage`, `POST /git/unstage` | `{ paths }` |
| `POST /git/commit` | `{ message }` -> `{ sha, files }`; 409 when nothing is staged, 422 when git or a hook refuses |
| `GET /agent/presets` | Every preset with `offered` and, when not offered, `reason` |
| `GET`/`POST /agent/sessions` | History (newest first, without output) and the running session; start one with `{ preset, prompt, timeoutMinutes }` (409 while one runs) |
| `GET /agent/sessions/:id` | One session with its output |
| `GET /agent/sessions/:id/stream` | Server-sent events: `snapshot`, then `output` chunks, then `end` |
| `POST /agent/sessions/:id/cancel` | Stops the running session |

## Data

`data/void-plugin-devtools/sessions/<id>.json` (directory 0700, files 0600), one per agent session: prompt, preset and harness, start and end, status (`running`, `done`, `failed`, `timeout`, `cancelled`, `interrupted`), exit code, error and output (scrubbed, at most 256 KiB). The newest 100 are kept. See [DATA.md](../../docs/DATA.md#devtools-plugin-datavoid-plugin-devtools).

## Limits

- Processes needs `ps` and user ids (macOS, Linux). The slim Docker image may not have `ps`; the tab then says so.
- In Docker only built-in presets exist, so the Agent tab offers nothing there.
- A server restart does not stop a running harness (it runs in its own process group); the session is marked `interrupted` at the next start.
- A pid can in theory be reused between the check and the signal; the command-line match narrows that window, it does not close it.

## Tests

`npm run test:unit` runs `plugins/void-plugin-devtools/tests/`: argument building and validation with an injected runner (hostile pids and signals, protected pids, `..`, leading dashes, absolute paths, symlinks out of the repository, commit messages with quotes and newlines), porcelain v2 and diff parsing, the session store, and the routes. Git tests run real git only in temporary repositories with the global and system config shut out; process tests never signal a real process.

**Test seam:** `VOID_TEST_CHECKOUT_DIR` (unset by default; tests only) makes the `checkout` capability report that directory as the checkout, so a throwaway server works on a temporary repository instead of the real one. The server logs a warning and the page shows a **Test checkout** banner while it is set.
