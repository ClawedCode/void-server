# 0022. Plugins add chat context as labelled, budgeted data and talk over a declared, typed bus

**Status:** Accepted

## Context

Plugins could not tell the chat anything (a live session, what is playing) and could not use each other: a plugin that wanted another's work had to duplicate it or load its code, which [ADR 0004](0004-plugin-capabilities.md) rules out. Both gaps are real, and both open a path past a plugin's own routes: text from plugin code into prompts the owner's model reads, and calls from one plugin into another that has different capabilities. Chat context is also token-budgeted and cited since [ADR 0019](0019-explainable-memory-recall.md), and the project wants every significant action visible and attributable.

## Decision

**Chat context is a capability (`chatContext`), bounded, labelled and switchable per plugin.**

- A plugin registers up to 3 providers (`provide({ message, chat, maxTokens, signal })`). They run on each chat turn side by side and alongside memory recall, within one time limit (1.5 s default); late or failing providers are left out and reported by code.
- All plugin context shares one token budget (400 default) with the same characters / 4 estimate as memory recall, paid after its headings and wrappers, separate from the memory budget so plugins never displace memories. The budget is shared fairly (smaller needs first, even shares of the rest, each capped by its provider's `maxTokens`); a block that does not fit is cut.
- Plugin text is data: cleaned, scrubbed of known secrets, stripped of template and memory-label syntax, checked for injection signals, and wrapped per provider in random untrusted-data markers after a server-written line naming the plugin and provider, under **Context from plugins (untrusted)**. It follows the memories in the prompt; a template may place `{{pluginContext}}` itself.
- Owner control lives on **Plugins › Connections** (`data/config/plugin-context.json`): one switch for all, budget and time limit, and a switch per plugin. In-tree plugins default on; a user-installed plugin defaults off, because its provider sees the chat message.
- Attribution: each reply stores every provider's outcome (status, tokens, cut, timing, signal codes; not the text) as `pluginContext`; the debug view adds the text.

**Cross-plugin communication is a bus capability (`bus`) with declared, typed links.**

- Each manifest's `bus` section lists what the plugin `provides` (methods with input and output schemas) and `emits` (events with payload schemas), and what it `requests` and `subscribes` to by `<short-name>.<name>`. A link works only when both ends declare it. Schemas use a strict JSON Schema subset with closed objects and no regex.
- Only JSON data crosses (copied, at most 64 KiB, validated in both directions); identities are bound by the bus (`from`), never taken from arguments. Requests and events are bounded in time, in flight and per minute; event delivery is asynchronous and isolated per listener.
- The bus lives in the server process, so `worker` plugins use it directly; a worker thread gets the same API over a MessagePort with every check on the main-thread side. The message shapes are plain data, so a future process boundary needs a transport, not a new contract.
- A provider acts with its own capabilities for a caller (a deliberate, declared deputy) and must treat bus input as untrusted. The Connections tab shows every declaration, link and counter.

**Examples in tree.** Live Code provides chat context while a session is live, emits `session-opened` and requests `cards.render`; Cards provides `render` (literal text, no inline tool calls, its own rate limit); Discord subscribes to `livecode.session-opened` to announce sessions (off by default, through its output policy and dry-run sender).

## Consequences

- A plugin can shape what the chat model reads, so the owner decides which plugins may, sees the cost per turn and can trace any reply to the plugins that shaped it. Wrapping is a hint to the model, not a guarantee, as for shared memories.
- Prompts carry up to one more budget of context and a turn may wait up to the time limit for providers.
- Plugins can build on each other without loading code or widening capabilities, at the price of declaring schemas; a manifest typo shows up at load, in `npm run doctor` and as a broken link on the Connections tab.
- Bus counters and providers' last runs are in memory and reset on restart; the durable record of plugin context is the chat message.
- Plugin context is not cited like memories; a provider's text is attributed by the server's heading and the stored outcome, not by labels the model echoes. (Changed by the amendment below.)

## Amendment: plugin context under each reply, and cited

Added with [#364](https://github.com/ClawedCode/void-server/issues/364) and [#365](https://github.com/ClawedCode/void-server/issues/365).

- **The reply keeps the text it saw.** `pluginContext` on the message now holds each sent block's exact text (after cleaning and cutting), so the owner can see what shaped a reply without debug mode and after the turn log is pruned. It is bounded by the plugin context budget and was already in the prompt; providers that were off are still not recorded.
- **Blocks are cited like memories.** With memory citations on (Settings › Recall), each sent block is labelled `P1`, `P2`, ... with the same random per-reply tag as the memories (`[P1-k3f9]`), and the prompt asks the model to cite the blocks it uses. The tag is drawn after the providers can see anything and they never see it; label-like brackets of either kind (`[M…`, `[P…`) in plugin and memory text are neutralised, so neither can forge a citation of the other or of itself. Only brackets with the reply's own tag count.
- **Shown as plugin-supplied, untrusted data.** Under each reply that had plugin context, a line counts the blocks in context, cited and left out; opened, it lists each block with its plugin, provider, status, signal codes and exact text, under a note that this is untrusted data from plugins, not the owner. A citation chip names the plugin and shows the exact text, in the warning style used for memories shared by others.

Sources: [#291](https://github.com/ClawedCode/void-server/issues/291), [PLUGINS.md](../PLUGINS.md#chat-context-chatcontext-capability), [CHAT.md](../CHAT.md#plugin-context), `server/services/plugin-context.js`, `server/services/plugin-api/plugin-bus.js`.
