# 0025. Chat: retries are branches, reasoning is kept apart, voice stays on the device

**Status:** Accepted; dictation on the owner's server added by [0032](0032-local-dictation-with-whisper-cpp.md)

## Context

Chat already keeps a conversation as a message tree with branches (the Loom), rates replies and records forks as quality signals ([0018](0018-response-quality-signals.md)), and cites the memories a reply drew on ([0019](0019-explainable-memory-recall.md)). Two issues asked for more: chat enhancements ([#297](https://github.com/ClawedCode/void-server/issues/297): branch comparison, citation highlights, reasoning expansion controls, voice) and a **Try again** action on a reply, optionally with another preset ([#346](https://github.com/ClawedCode/void-server/issues/346)).

Three of these touch decisions that outlive the UI:

- **Try again** could replace a reply, or add one. The manifesto keeps memory append-only ("never deleted—only annotated, contextualized, or superseded"), and 0018 said a regenerate action should count the reply it replaces as **re-asked**.
- **Reasoning**: since the call chain learned to strip `<think>` blocks, every caller gets only the answer. That kept reasoning out of history, memory extraction and JSON parsing, but also meant chat's collapsible reasoning block was never filled for new replies, so there was nothing to expand.
- **Voice**: browsers offer speech synthesis and recognition, but where the work happens varies. Chrome's network voices send text to Google, and its speech recognition sends audio to Google unless the page asks for on-device recognition, which newer versions offer after a one-time language model download. The manifesto asks that each participant's cognition run locally; no speech-to-text engine ships in the stack today (the Vocals plugin's engines speak, they do not listen).

## Decision

1. **Try again adds a branch; it never rewrites.** `POST /api/chat/:id/messages/:messageId/retry` forks a new branch at the question the reply answered (no new user message) and answers the question again on it, with the chat's preset or one picked for this reply only (`providerOverride`; the chat's own setting is untouched). The new reply is stored as a child of the question, carries `retryOf` (the id of the reply it was tried against), and only then is its branch made active, so messages sent meanwhile keep going to the branch the owner was on. If the retry branch gained messages in the meantime, the reply goes on a fresh retry branch instead of moving that branch's tip. Branch names number on from the highest existing `Try again N`. The replaced reply gets a `re-asked` signal, the same kind a fork back to before the question gives, so it feeds the same Quality column; it is recorded once the new reply exists. A failed attempt (preset not ready, provider error) removes its still-empty branch and makes the previous branch active again, so the tree looks as it did.
2. **Replies to one question are siblings, and branches can be compared.** Chat shows `‹ 2/3 ›` under a reply that has siblings and switches to the branch holding the one picked. `/chat/:id/compare` sets two branches side by side from where they part, with each reply's preset, model, time, citations and rating, computed in the browser from the chat already loaded; there is no new server state and no score.
3. **Reasoning is kept beside the answer, never inside it.** The call chain still strips reasoning blocks from `content` for every caller, and now returns the removed text as `reasoning`. Only chat keeps it, as the reply's `thinking` field (at most 20,000 characters). It is never put back into history, memory extraction, citations, exports or federation. Chat folds it by default; a header control unfolds all of it, a per-reply toggle overrides that, and the choice is remembered in the browser.
4. **Citation highlights are found again in the shown text.** Stored citation spans are offsets into the stored content; the shown text can differ (wrappers and tags removed), so each cited bracket is located again in the shown text by its exact text, in order, and drawn as a chip that opens the memory list with those memories marked. A bracket that is no longer shown is skipped; nothing is guessed.
5. **Voice is local first and opt-in beyond the device.**
   - Reading aloud uses the browser's on-device voices only (`SpeechSynthesisVoice.localService`). Network voices appear only after the owner allows them in Voice settings, with a note that they send the reply text to the browser vendor.
   - Dictation uses on-device recognition (`SpeechRecognition.available({ processLocally: true })`, `processLocally = true`) when the browser has it; when it needs a language model first, the owner can ask the browser to install it. Where only cloud recognition exists (or until that install), the mic stays off until the owner allows cloud recognition on that device, with a note saying the audio goes to the browser vendor.
   - Voice settings live in the browser (they describe the device and its browser, not the server). void-server never receives, stores or forwards audio.

## Consequences

- A chat with many retries has many branches; they are named `Try again N` and listed, compared and deleted like any other branch. Deleting a branch with its messages is still the only way to remove a reply.
- Quality counts stay honest: a retry is a re-ask of the reply it replaced, never a down-rating, and a failed retry counts as nothing.
- Turn numbers repeat across branches already; a retry reuses the turn number of the question it answers, so the newest turn log for that number is the retry's.
- Reasoning makes chat files larger for models that think aloud; the 20,000-character cap bounds it per reply. Models whose reasoning is turned off (Ollama is called with `think: false`) store none.
- Browsers without on-device recognition (most today) need the owner's explicit consent before dictation works. A local speech-to-text engine on the server (for example whisper.cpp, run like the Vocals engines) would remove that dependency; it is a follow-up, not part of this decision.
