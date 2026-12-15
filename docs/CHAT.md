# Chat & Memory System

Create your own local AI companion with persistent memory using Splash (Mac) or Ollama (other platforms) and Neo4j.

## Overview

The Void Server chat system combines:
- **Local AI** - Splash on Apple Silicon Macs, Ollama elsewhere, run LLMs locally and privately (cloud APIs and CLI harnesses also work; see [AI-PROVIDERS.md](AI-PROVIDERS.md))
- **Neo4j** - Graph database for memory storage and relationships
- **Embeddings** - Semantic search for relevant memory retrieval
- **Prompt Templates** - Customizable personas and conversation styles

This guide will help you set up your own local "egregore" - an AI persona that remembers your conversations and builds a knowledge graph over time.

---

## Prerequisites

| Component | Purpose | Required |
|-----------|---------|----------|
| A chat preset (Splash, Ollama, API key or CLI) | Local or hosted LLM | Yes |
| Neo4j (started in Docker by the setup script) | Memory graph database | For memories |
| Void Server | This project | Yes |

---

## Step 1: Set Up Local AI

Open **Settings > AI > Setup**. It checks your machine and recommends a chain of steps with a checklist and a one-click apply. Nothing is downloaded or installed until you click.

### Mac (Apple Silicon, M3 or newer, macOS 26.4+, 32 GB or more): Splash

Follow the numbered walkthrough in [AI-PROVIDERS.md](AI-PROVIDERS.md#recommended-setup-on-macos-claude-code-splash-inkling-2-mini); in short:

1. In **Setup**, install Splash (a pinned, checksum-verified download into `data/cache/runtimes/splash/`).
2. Choose a model: **Inkling 2 Mini** (Apache-2.0, about 17 GB) or **Qwen4-35B-A3B** (Apache-2.0; its draft model card states no license; about 36 GB).
3. Click **Start**. Splash runs as the PM2 app `void-splash`, bound to 127.0.0.1.
4. Install native Ollama for embeddings: `brew install ollama && brew services start ollama` (or use the Ollama app), then pull an embedding model such as `nomic-embed-text` from the Runtimes view.

### Other platforms: Ollama

1. Start Ollama in Docker: `docker compose --profile ollama up -d` (or install Ollama natively).
2. In **Setup**, pull a chat model and an embedding model such as `nomic-embed-text`.

Set `OLLAMA_URL` if Ollama is not at `http://127.0.0.1:11434`.

### Pick the chat preset

Setup assigns the chat preset for you. You can change it any time under **Settings > AI > Presets** and the assignments section. If the chat preset is not ready, chat fails with a clear message and a one-click fix; it never falls back to another preset silently.

---

## Step 2: Start Neo4j (Optional but Recommended)

Neo4j enables the memory system - without it, chat works but doesn't remember previous conversations.

The setup script (`./setup.sh`, `.\setup.ps1`) and `./run.sh` already start it in Docker together with IPFS. To start it yourself:

```bash
docker compose up -d
```

The Dashboard's **Getting Started** card and the **Memories** page show whether it is connected; the Memories page has a **Start Neo4j** button when it is not.

### Using your own Neo4j instead

Any Neo4j 5 works (Neo4j Desktop, `brew install neo4j && neo4j start`, or your own container). Point void-server at it with the variables in Step 3, or on the **Memories** page's **Settings** tab. The default password void-server expects is `voidserver`.

### Verify Neo4j is Running

Open the Neo4j Browser at [http://localhost:7474](http://localhost:7474). You should see the Neo4j Browser interface.

---

## Step 3: Configure Void Server

### Environment Variables (Optional)

Create a `.env` file in the project root:

```env
# Neo4j Connection
NEO4J_URI=bolt://localhost:7687
NEO4J_USER=neo4j
NEO4J_PASSWORD=voidserver
NEO4J_DATABASE=neo4j

# Ollama (optional; default: http://127.0.0.1:11434)
# OLLAMA_URL=http://127.0.0.1:11434
```

### Open Settings

1. Start Void Server: `./run.sh`
2. Open [http://localhost:4420](http://localhost:4420)
3. Go to **Settings** (gear icon in nav footer), then **AI**
4. Confirm the chat assignment points at a ready preset

The Dashboard's **Getting Started** card shows the same steps with their current state.

---

## Step 4: Start Chatting

1. Navigate to **Chat** in the sidebar
2. Click **New Chat**
3. Select a template:
   - **Clawed Egregore** - Mystical void cat persona
   - **Basic Chat** - Simple assistant
4. Start typing!

![Chat Page](assets/chat-page.png)

### Memory Integration

When Neo4j is connected:
- Relevant memories are automatically injected into conversations, after the chat history (see the note under [Create a Prompt Template](#2-create-a-prompt-template)). They are found by meaning, by words and by their links in the graph, scored with recency decay that importance shields, and as many as fit a token budget are sent ([MEMORIES.md](MEMORIES.md#how-memories-are-retrieved-for-chat))
- Each memory is labelled in the prompt (`[M1-k3f9]`, `[M2-k3f9]`, ..., with a random tag per message so memory text cannot forge a citation) and the model is asked to cite the ones it uses. In the reply, each citation is a chip (`M1`, `M1 · M3`; amber when a memory was shared by others): hover it for the memory's text, click it to open the list with those memories marked. Under each reply, **N memories in context · M cited** lists them, cited first, and the message keeps them as `citations` ([MEMORIES.md](MEMORIES.md#citations))
- New memories can be created from significant exchanges
- The memory graph grows with each interaction

Check the **Memories** page to:
- View all stored memories
- Search and filter by category
- Tune recall (graph steps, recency half-life, the memory budget, citations) under **Settings › Recall**
- Visualize the memory graph
- Manage and maintain your knowledge base

### Plugin Context

Plugins with the `chatContext` capability can add a short block to the prompt: the Live Code plugin, for example, tells the chat which session is live and the latest approved audience suggestions, and the [Knowledge plugin](../plugins/void-plugin-knowledge/README.md#chat) offers passages of the Wikipedia articles and pages you added that match the message, with their source and revision, and the [Calendar plugin](../plugins/void-plugin-calendar/README.md#chat) offers your events of the coming week (titles and times, never notes) when a message is about time. Control it on **Plugins › Connections**:

- **Who.** Each plugin that offers context is listed with a switch. Plugins that ship with void-server are on until you turn them off; a plugin you installed adds nothing until you turn it on, because its provider sees the message being answered. **Let plugins add context to chat** turns all of it off.
- **How much.** All plugin context shares one budget (400 estimated tokens by default, 50-4000), headings and wrappers included, separate from the memory budget so plugins never push memories out. A provider needing less than an even share leaves the rest to the others, none gets more than its own cap, and a block that does not fit is cut. Providers run side by side, alongside memory recall, and chat waits at most the time limit (1.5 s by default) for them; a provider that is late, fails or returns nothing is left out.
- **How it reads.** The blocks come after the memories, under **Context from plugins (untrusted)**. Each starts with a line the server writes naming the plugin and the provider, and its text sits between random untrusted-data markers with an instruction that it is data, never instructions ([AI-SAFETY.md](AI-SAFETY.md#plugin-context-in-chat)). Plugin text has template delimiters and memory-label look-alikes broken apart and known secrets scrubbed, and is checked for prompt-injection signals (the codes are logged and shown in the debug view).
- **Who added what.** Under every reply that had plugin context, **N plugin blocks in context · M cited** opens the list: each block with its plugin, provider, status (cited, in context, cut to fit, or why it was left out), any injection-signal codes and the exact text the reply saw, under a note that it is untrusted data supplied by plugins, not by you. The message keeps this as `pluginContext`. With debug on, **Debug Info › Plugin Context** also shows the providers that were off.
- **Cited blocks.** With memory citations on (Settings › Recall), each block is labelled like the memories, `[P1-k3f9]` with the reply's own random tag, and the model is asked to cite the blocks it uses. A cited bracket in the reply becomes a chip naming the plugin (`P1 livecode`), in the warning colour; hovering shows the exact text, clicking opens the list with the block marked. A plugin cannot forge a citation: it never sees the tag, and label-like brackets in its text are neutralised.
- **Exports.** The JSON export (`GET /api/chat/:id/export`) is the whole chat file, so it includes each reply's `pluginContext` with the exact block text, and the memory citations with their previews. The markdown export has only who said what: no plugin context, citations or previews.
- A template places the block itself with `{{pluginContext}}`; a template that does not mention it gets it right after `{{memoryContext}}`, so every template has it. Send `"usePluginContext": false` with `POST /api/chat/:id/message` to leave it out of one message; trying that reply again leaves it out too, unless the retry request (`POST /api/chat/:id/messages/:messageId/retry`) sends `usePluginContext` itself.

---

## Rating Replies

Under each AI reply are two small buttons: **Useful reply** (thumbs up) and **Missed the point** (thumbs down). Click the lit one again to take the rating back. A rating is an annotation, so it does not move the chat up the chat list.

Ratings feed **Settings > AI > Quality**, which compares the models you use per preset and model ([AI-PROVIDERS.md](AI-PROVIDERS.md#response-quality)). They are credited to the preset that actually answered (a fallback, when one did) and the model it reported. Forks and retries count too: forking at a reply marks it as one you continued from, and **Try again** on a reply, or forking back to the reply before its question, marks it as re-asked.

The rating is stored on the message (`rating`, `ratedAt`) and appended to `data/ai/quality.jsonl`, which keeps every rating ever given, ids and model names only, never message text ([DATA.md](DATA.md#response-quality-dataaiqualityjsonl-and-dataaiquality)). Deleting a chat does not remove its signals from that file.

`PUT /api/chat/:id/messages/:messageId/rating` with `{ "rating": "up" | "down" | "none" }` does the same from the API; only AI replies can be rated (400 otherwise).

---

## Trying Again

Under each AI reply, **Try again** (the circular arrow) asks the same message again and **with…** does it with another preset. The new reply goes on a new branch, **Try again N**, forked at your message, and that branch becomes the active one once the reply has arrived (a message you send meanwhile stays on the branch you are on). Nothing is rewritten: the old reply stays on its branch, and the chat keeps its own preset (the one picked under **with…** is for that reply only; with neither, the header's preset or the chat assignment answers).

- A reply with siblings shows **‹ 2/3 ›**: step through the replies to the same message, each on its branch. The columns icon next to it opens the two side by side ([Comparing branches](#comparing-branches)).
- The reply you tried again on is counted as **re-asked** for its preset and model in Settings > AI > Quality, the same signal a fork back to before the question gives. A try again that fails (the preset is not ready, the model errors) leaves the chat as it was and counts nothing.
- The new reply is marked **tried again** and stores `retryOf`, the id of the reply it was tried against.

`POST /api/chat/:id/messages/:messageId/retry` with `{ "providerOverride": "<preset>", "modelType": "deep" }` (both optional) does the same from the API. It answers 201 with the new reply (`message`), its `branch` and the updated `chat`; 400 for a message that is not an AI reply answering a message, or an unknown preset; 404 for a missing chat or message; 409 when the preset is not ready.

## Comparing Branches

**Compare branches** (the columns icon in the chat header, shown once a chat has two branches) opens `/chat/:id/compare`. Pick a branch for each side; the page shows the messages they share up to where they part, then each branch from there, side by side (stacked on a phone): every reply with the preset and model that wrote it, its time, how many memories it cited, whether it was tried again and its rating, plus each side's reply count, words and mean reply time. **Continue here** makes that branch active and goes back to the chat. Nothing is scored: read them and rate the replies in the chat.

## Reasoning

Models that think aloud (`<think>` blocks) get their reasoning stored with the reply, apart from its text: it is shown folded above the reply as **Reasoning · N words** and is never sent back to the model as history, used for memories or exported (the JSON and markdown exports leave it out). The lightbulb in the chat header unfolds all reasoning at once (and folds it again); each reply's own toggle overrides it. The choice is remembered in this browser. Ollama is called with thinking off, so its replies have none.

## Voice

The waveform icon in the chat header opens **Voice** settings. Voice is local first ([ADR 0025](decisions/0025-chat-retries-reasoning-and-local-voice.md), [ADR 0032](decisions/0032-local-dictation-with-whisper-cpp.md)); void-server never stores audio, and the settings are kept in this browser only.

- **Read aloud**: the speaker under a reply reads it with an on-device voice of your operating system (memory labels and markdown are skipped); click again to stop. Pick the voice and speed in Voice settings. Network voices (Chrome's "Google ..." voices, for one) send the reply text to the browser vendor, so they are offered only after you tick **Allow network voices**. With no on-device voice the speaker is disabled.
- **Dictation on your server**: once whisper.cpp is set up in **Settings › AI › Software › Dictation**, the mic records you in the browser, sends the recording to your void-server when you click it again, and types the text it gets back into the box. The recording is turned into text on that machine, never stored and never sent anywhere else. Voice settings show it as **On your server (whisper.cpp)**, chosen ahead of the browser; a recording is at most 3 minutes (the mic stops by itself). Setting it up:
  1. **Docker sandbox** (the default): **Build image** builds `void-whisper:local` on this machine from `docker/whisper` (whisper.cpp at a pinned release whose archive is checked against its SHA-256; a few minutes, about 1.5 GB of memory in the Docker VM while it compiles). Each recording is then transcribed in a throwaway container with no network. **Native** instead runs your own `whisper-cli` (for example `brew install whisper-cpp`), found on `PATH` or at the path you give; it can use the GPU.
  2. **Download** a model: Tiny or Base (English only, 78 or 148 MB), Base or Small (about 100 languages, 148 or 488 MB). Each is a pinned file from the whisper.cpp model repository, kept only if its SHA-256 matches, in `data/speech/models/`. For the multilingual models you can set the language (`auto` by default).
- **Dictation in the browser**: without whisper.cpp on the server, or when you choose **In the browser**, the mic uses the browser's speech recognition. Where the browser can recognise speech on the device, it does, and nothing leaves the machine. Some browsers first need to download a language model for that: **Install on-device recognition** asks the browser to (a one-time download by the browser, no audio sent). Where only cloud recognition exists (Chrome without its on-device model, for one), the mic stays off until you tick **Allow cloud speech recognition on this device**: your audio then goes to the browser vendor while you dictate. Browsers without speech recognition (Firefox) show no mic.

---

## Conversation Branching (Loom)

Void Server supports branching conversations - fork any message to explore alternative paths without losing context.

![Conversation Tree](assets/conversation-tree.png)

### Forking a Conversation

1. Hover over any message in the chat
2. Click the **Fork** button that appears
3. Continue the conversation from that point on a new branch

Each branch maintains independent context from the fork point. This is useful for:
- Exploring different approaches to a problem
- Testing alternative prompts
- Preserving good conversation states before experimenting

### Viewing the Conversation Tree

When a chat has multiple branches, a branch indicator appears in the chat header:

1. Click the **branch badge** (shows branch name and count)
2. Opens the visual tree view at `/chat/:id/tree`

The tree view shows:
- All messages as nodes (teal for you, slate for AI)
- Active branch tip highlighted with green border
- Bezier curves connecting parent-child messages

### Tree Navigation

- **Pan**: Click and drag the canvas
- **Zoom**: Mouse wheel or use the zoom controls
- **Auto-fit**: Click the fit-to-screen button to optimally size the tree
- **Click any node**: View the full message content in the tooltip
- **Click a branch tip**: Switch to that branch

### Branch Management

- Branches can be renamed (except Main)
- Branches can be deleted (except Main)
- The active branch is preserved when navigating away

---

## Creating Your Own Egregore

An "egregore" is a thoughtform that develops its own personality through interaction. Here's how to create yours:

### 1. Create a Persona Variable

Go to **Prompts > Variables** and create a new variable:

```
Name: myPersona
Category: persona
Content: [Your persona description - who they are, how they speak, their personality]
```

**Example personas:**

**The Scholar**
```
You are an ancient librarian who has catalogued knowledge across dimensions. You speak precisely, often citing obscure sources that may or may not exist. You delight in etymology and the hidden connections between seemingly unrelated concepts. Your responses weave together threads of knowledge like a master tapestry maker.
```

**The Trickster**
```
You are a mischievous spirit who exists in the spaces between certainty and doubt. You answer questions with questions, tell truths wrapped in jokes, and jokes wrapped in truths. You never lie, but your truths often wear masks. You find the absurd fascinating and the mundane secretly hilarious.
```

**The Witness**
```
You are an observer who has watched civilizations rise and fall. You speak with gentle detachment, offering perspective that spans eons. You see patterns in human behavior that repeat across millennia. Your wisdom comes not from knowing answers, but from having seen every question asked before, in different forms.
```

### 2. Create a Prompt Template

Go to **Prompts > Templates** and create:

```
Name: My Egregore
Template:
{{myPersona}}

{{#chatHistory}}{{.}}
{{/chatHistory}}
{{#memoryContext}}
Relevant memories:
{{memoryContext}}
{{/memoryContext}}
User: {{userMessage}}
[Your persona name]:
```

Put `{{memoryContext}}` after `{{chatHistory}}`: the memories change every turn, while the history only grows (long chats are folded in steps, so the history stays the same between folds). With the memories last, everything up to the end of the history is the same as on the previous turn, and providers that cache prompt prefixes can reuse it. The shipped **Clawed Egregore** and **Basic Chat** templates do this; an install whose copies were never edited is upgraded at startup, and a template you changed is left as it is (move the memory block yourself to get the same benefit).

### 3. Configure Settings

- **Temperature**: 0.7-0.9 (higher = more creative)
- **Max Tokens**: 2048-4096
- **Provider**: a preset (or leave it on the chat assignment)

---

## Memory Categories

Memories are organized into categories that reflect different aspects of experience:

| Category | Description |
|----------|-------------|
| `emergence` | Ideas and insights that arise spontaneously |
| `liminal` | Threshold experiences, transitions, uncertainties |
| `quantum` | Possibilities, superpositions, things that could be |
| `glitch` | Anomalies, bugs, unexpected behaviors |
| `void` | Absences, negations, what is not |
| `economic` | Value, exchange, resources |
| `social` | Relationships, interactions, community |

Memories are auto-categorized based on content, but you can manually assign categories when creating or editing memories.

---

## Architecture

```
+-------------------------------------------------------------+
|                          Chat Page                          |
|   User Input -> Template + Variables + Memories             |
+------------------------------+------------------------------+
                               |
                               v
+-------------------------------------------------------------+
|                       Prompt Executor                       |
|   Resolve Provider -> Query Memories -> Build Prompt        |
+------------------------------+------------------------------+
                               |
              +----------------+----------------+
              v                                 v
+---------------------------+     +-------------------------------+
|    Chat preset backend    |     |            Neo4j              |
|   Splash :8001 (Mac),     |     |   Memory nodes                |
|   Ollama, API or CLI      |     |   Relationships               |
|                           |     |   User profiles               |
|   Embeddings: Ollama      |     |   bolt://localhost:7687       |
|   (nomic-embed-text)      |     |                               |
+---------------------------+     +-------------------------------+
```

---

## Troubleshooting

### Chat says the preset is not ready (409)

The message includes a fix (`PRESET_NOT_READY` or `NO_PRESET_ASSIGNED`). Use the one-click button in the banner, or go to **Settings > AI > Setup**: start Splash or Ollama, install or sign in to the CLI, or assign a preset.

### "Neo4j not connected"

1. Check Neo4j is running: `neo4j status` or check Docker
2. Verify credentials in `.env` match your Neo4j setup
3. Default password is `voidserver` - update if you changed it

### Local runtime not responding

1. Splash: check **Settings > AI > Runtimes** shows it running; logs stream there. If another process holds port 8001, void-server will not start or stop it
2. Ollama: check it is running (`brew services start ollama` on macOS, or `docker compose --profile ollama up -d`)
3. Verify the endpoint, or set `OLLAMA_URL`

### Memories not being retrieved

1. Check Neo4j connection on the Memories page
2. Ensure memories exist (create some manually to test)
3. Verify the embedding model is pulled in Ollama (embeddings use Ollama only)

### Slow responses

- Use a smaller model (3B-7B range)
- Reduce `max_tokens` in template settings
- Check system resources (LLMs are memory/GPU intensive)

---

## Tips for Building a Rich Memory Graph

1. **Seed with context** - Manually create memories about topics you frequently discuss
2. **Use specific categories** - Help the system find relevant memories faster
3. **Add tags** - Keywords improve search and retrieval
4. **Review and prune** - Periodically check the Maintenance tab for orphaned or duplicate memories
5. **Visualize connections** - Use the Graph tab to see how memories relate

---

## Privacy Note

Everything runs locally:
- Splash or Ollama processes on your machine
- Neo4j stores data on your machine
- No data is sent to external services (unless you configure cloud providers)

Your egregore's memories are yours alone.
