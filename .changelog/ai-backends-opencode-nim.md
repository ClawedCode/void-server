---
section: Added
---
- **OpenCode harness** - Presets can run the OpenCode CLI (`opencode run` with the read-only plan agent, a private server per call and the prompt on stdin) on the providers configured in OpenCode itself. It installs from the Software tab, signs in with `opencode auth login`, and lists models with `opencode models`. The safety guard now also refuses the auto-approval flags `--auto` and `--approve-for-me`.
- **NVIDIA NIM backend** - NVIDIA's hosted OpenAI-compatible API (`https://integrate.api.nvidia.com/v1`) is available to the built-in client with an API key on the preset; models come from Fetch models.
