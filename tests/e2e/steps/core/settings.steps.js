const { When, Then, After } = require('@cucumber/cucumber');
const { expect } = require('@playwright/test');

When('I select the {string} theme', async function (themeName) {
  // Click on theme selector option
  const themeButton = this.page.locator(`button:has-text("${themeName}"), [data-theme="${themeName.toLowerCase()}"]`).first();
  await themeButton.click();
});

Then('I should see the AI recommendation card', async function () {
  await expect(this.page.getByTestId('card-recommendation')).toBeVisible({ timeout: 15000 });
  await expect(this.page.getByTestId('recommendation-chain')).toContainText('→');
});

Then('I should see the AI setup step checklist', async function () {
  await expect(this.page.getByTestId('setup-steps')).toBeVisible();
  await expect(this.page.getByTestId('setup-step-runtime')).toBeVisible();
});

When('I open the legacy settings providers URL', async function () {
  await this.page.goto(`${this.config.appUrl}/settings/providers`);
  await this.page.waitForLoadState('load');
});

Then('I should be on the settings AI tab', async function () {
  await this.page.waitForURL(/\/settings\/ai/, { timeout: 5000 });
  await expect(this.page.getByTestId('ai-settings')).toBeVisible();
});

When('I open the AI {string} view', async function (view) {
  await this.page.goto(`${this.config.appUrl}/settings/ai?view=${view}`);
  await expect(this.page.getByTestId('ai-settings')).toBeVisible({ timeout: 15000 });
});

Then('I should see preset cards with readiness pills', async function () {
  await expect(this.page.getByTestId('ai-presets')).toBeVisible({ timeout: 15000 });
  const pills = this.page.locator('[data-testid^="preset-pill-"]');
  await expect(pills.first()).toBeVisible();
  expect(await pills.count()).toBe(await this.page.locator('[data-testid^="preset-card-"]').count());
});

Then('I should see the Splash and Ollama cards', async function () {
  await expect(this.page.getByTestId('card-splash')).toBeVisible({ timeout: 15000 });
  await expect(this.page.getByTestId('card-ollama')).toBeVisible();
  await expect(this.page.getByTestId('splash-state')).toBeVisible();
  await expect(this.page.getByTestId('ollama-state')).toBeVisible();
});

Then('I should see software rows for Claude Code, Antigravity, Codex and Ollama', async function () {
  await expect(this.page.getByTestId('ai-software')).toBeVisible({ timeout: 15000 });
  for (const id of ['claude', 'antigravity', 'codex', 'ollama']) {
    await expect(this.page.getByTestId(`software-row-${id}`)).toBeVisible();
    await expect(this.page.getByTestId(`software-pill-${id}`)).toBeVisible();
  }
});

When('I create the preset {string} on Claude Code and Splash', async function (id) {
  this.testData.aiPresetId = id;
  await this.page.getByTestId('new-preset').click();
  await this.page.getByTestId('harness-claude').click();
  await this.page.getByTestId('editor-next').click();
  await this.page.getByTestId('backend-splash').click();
  await this.page.getByTestId('editor-next').click();
  await this.page.getByTestId('model-medium').fill('inkling2-mini');
  await this.page.getByTestId('editor-next').click();
  await this.page.getByTestId('preset-name').fill(id);
  await expect(this.page.getByTestId('preset-id')).toHaveValue(id);
  await this.page.getByTestId('editor-save').click();
});

Then('I should see the {string} preset card with a pill naming Splash', async function (id) {
  await expect(this.page.getByTestId(`preset-card-${id}`)).toBeVisible({ timeout: 10000 });
  await expect(this.page.getByTestId(`preset-pill-${id}`)).toContainText('Splash');
  await expect(this.page.getByTestId(`preset-pill-${id}`)).not.toHaveText('Ready');
});

When('I delete the {string} preset in the UI', async function (id) {
  const del = this.page.getByTestId(`preset-delete-${id}`);
  await del.click();
  await del.click();
});

Then('the {string} preset card should be gone', async function (id) {
  await expect(this.page.getByTestId(`preset-card-${id}`)).toHaveCount(0, { timeout: 10000 });
});

// Safety net: the editor scenario deletes its preset itself; remove it if the scenario failed midway.
After({ tags: '@ai-editor' }, async function () {
  if (this.testData.aiPresetId && this.request) {
    await this.request.delete(`${this.config.appUrl}/api/ai/presets/${this.testData.aiPresetId}`);
  }
});
