# 0027. Local dictation: whisper.cpp on the owner's machine, set up like an audio engine

**Status:** Accepted

## Context

[0025](0025-chat-retries-reasoning-and-local-voice.md) made chat voice local first. Dictation used the browser's speech recognition: on the device where the browser can, otherwise only after the owner allows the browser vendor's cloud recognition. Most browsers today only have the cloud path, so dictation usually needed that consent. 0025 left a server-side engine as a follow-up ([#356](https://github.com/ClawedCode/void-server/issues/356)).

whisper.cpp (MIT) runs OpenAI's Whisper models on a CPU or GPU with no network. It is an external program, like SuperCollider ([0015](0015-audio-engines.md)), and its models are files of 78 to 488 MB. Taking it on raises the same questions SuperCollider did: how it gets onto the machine, what it may touch, and what exactly is installed. It also adds something new: the server receives audio.

## Decision

1. **Dictation runs on the owner's server when it is set up, ahead of the browser.** The Chat page records the mic with `AudioContext`, downsamples to 16 kHz mono and encodes a 16-bit WAV itself (no ffmpeg), and sends it to `POST /api/speech/transcribe` (owner only) when the owner stops. The text comes back into the message box. Voice settings offer **On your server (whisper.cpp)** and **In the browser**; the server is the default, and the browser's cloud recognition still needs its consent. 0025's "void-server never receives audio" now reads "void-server never stores audio".
2. **The recording is checked, rewritten, used once and dropped.** Only 16-bit PCM, mono, 16 kHz, 0.3 to 180 seconds is accepted; the samples are written out again with a fresh header, so whisper.cpp reads only a file the server wrote. It lives in a temporary directory for the one run. It is never stored, logged or audited, and near-silence is not transcribed at all (whisper invents words for silence). One transcription runs at a time and one waits.
3. **whisper.cpp is installed like SuperCollider: a sandbox image built here, or the owner's own install.** The default is a Docker image, `void-whisper:local`, built on this machine from `docker/whisper` when the owner clicks **Build image** in Settings › AI › Software. The base image is pinned by digest and the source by release and SHA-256. The build runs at most two compile jobs, so it stays within about 1.5 GB in the Docker VM beside the owner's other containers. Each transcription is a throwaway container with no network, a read-only root, no capabilities, an unprivileged user, capped memory, CPU, processes and time, and only the recording and the model mounted, read-only. **Native** mode runs the owner's own `whisper-cli` (it can use the GPU). It is an explicit, confirmed, audited choice with a minimal environment and a process group killed as a whole, and the path is checked to be a `whisper-cli` that answers `--version` as whisper.cpp's does. The processes are run with argument arrays, never a shell. Nothing is installed automatically.
4. **Models are pinned files in `data/speech/models/`.** Four are offered (Tiny and Base English-only, Base and Small multilingual). Each is downloaded only on the owner's click, from one pinned revision of the whisper.cpp model repository, and kept only if its SHA-256 matches. The owner picks the model and, for multilingual ones, the language.
5. **The microphone is allowed for the app's own pages.** The server's `Permissions-Policy` had `microphone=()`, which blocked dictation of either kind. It is now `microphone=(self)`: Void Server's own pages may ask, frames from elsewhere may not.

## Consequences

- Dictation works with no cloud on any browser that has `getUserMedia` and `AudioContext`, Firefox included, once whisper.cpp and a model are on the server. Phones dictate through the owner's own server over the tailnet.
- The owner pays for it in disk (the image, about 100 MB, and 78 to 488 MB per model) and in a one-time build of a few minutes. Docker mode runs on the CPU in the Docker VM, so on a Mac native mode is faster.
- The text appears when recording stops, not word by word as the browser's recognition shows it.
- Tests use a fake `docker` and `whisper-cli`. One test runs a real `whisper-cli` when it is installed and a model is named. One runs the image only when the owner opts in with `VOID_TEST_WHISPER_DOCKER=1`, and none builds it.
