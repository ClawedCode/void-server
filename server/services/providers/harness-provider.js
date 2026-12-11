const { execFile } = require('child_process');
const BaseProvider = require('./base-provider');
const { runHarness, baseEnv } = require('../ai/run-harness');
const { materialize, HARNESS_CWD } = require('../ai/materialize');
const fs = require('fs');
const { harnessById } = require('../ai/harnesses');
const { backendById } = require('../ai/backends');

const parseTsv = (text) => text.split('\n')
  .map((l) => l.trim()).filter(Boolean)
  .map((l) => { const [id, ...rest] = l.split('\t'); return { id, label: rest.join('\t') || id }; })
  .filter((m) => m.id);

class HarnessProvider extends BaseProvider {
  constructor(preset, deps = {}) {
    super({
      name: preset.name || preset.id,
      type: 'harness',
      enabled: preset.enabled !== false,
      timeout: preset.timeout,
      models: preset.models,
    });
    this.preset = preset;
    this.deps = deps;
  }

  async generate(prompt, options = {}) {
    return runHarness(this.preset, prompt, {
      tier: options.modelType || 'medium',
      timeoutMs: options.timeout || this.timeout,
      spawnImpl: this.deps.spawnImpl,
      runtimes: this.deps.runtimes,
      images: options.images,
    });
  }

  async testConnection() {
    const r = await this.generate('Reply with OK', { modelType: 'light' });
    return r.success ? { success: true, message: r.content } : { success: false, error: r.error };
  }

  async getModels() {
    const harness = harnessById(this.preset.harness);
    const backend = backendById(this.preset.backend);

    if (harness?.listModels) {
      const exec = this.deps.execFileImpl || execFile;
      await fs.promises.mkdir(HARNESS_CWD, { recursive: true }).catch(() => {});
      return new Promise((resolve) => {
        exec(harness.command, harness.listModels.args, { timeout: 10000, env: baseEnv(), cwd: HARNESS_CWD, windowsHide: true }, (e, stdout) => {
          if (e) return resolve({ success: false, error: e.message });
          resolve({
            success: true,
            models: parseTsv(String(stdout)).map((m) => ({ type: m.id, model: m.id, description: m.label })),
          });
        });
      });
    }

    if (backend?.family === 'local') {
      const m = materialize(this.preset, { runtimes: this.deps.runtimes || {} });
      if (!m.ok || !m.resolved.endpoint) return super.getModels();
      const base = m.resolved.endpoint.replace(/\/+$/, '');
      const url = base.endsWith('/v1') ? `${base}/models` : `${base}/v1/models`;
      const res = await (this.deps.fetchImpl || fetch)(url, { signal: AbortSignal.timeout(5000) })
        .catch((e) => ({ ok: false, error: e }));
      if (!res.ok) return { success: false, error: res.error?.message || `HTTP ${res.status}` };
      const body = await res.json().catch(() => null);
      if (!body) return { success: false, error: 'Invalid response from model server' };
      return { success: true, models: (body.data || []).map((x) => ({ type: x.id, model: x.id, description: x.id })) };
    }
    return super.getModels();
  }
}

module.exports = HarnessProvider;
