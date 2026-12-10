const assert = require('assert');
const { Given, When, Then, Before, After } = require('@cucumber/cucumber');
const { expect } = require('@playwright/test');

const NAV_TIMEOUT = 15000;
// Generation against the mock is quick, but each saved turn also renders its card
const GENERATION_TIMEOUT = 120000;

const listGameIds = async (world) => {
  const res = await world.request.get('/api/mud/games');
  assert.ok(res.ok(), `listing games failed with ${res.status()}`);
  return (await res.json()).games.map(game => game.gameId);
};

// MUD generation runs on the active provider: point it at the LM Studio mock for these scenarios
Before({ tags: '@mud-ai' }, async function () {
  const active = await (await this.request.get('/api/ai-providers/active')).json();
  this.testData.previousAiProvider = active.provider?.key || null;
  const res = await this.request.post('/api/ai-providers/switch', { data: { provider: 'lmstudio' } });
  assert.ok(res.ok(), `switching to the LM Studio mock failed with ${res.status()}`);
  this.testData.mudGamesBefore = await listGameIds(this);
});

// Runs before the generic After hook in support/hooks.js disposes this.request
After({ tags: '@mud-ai' }, async function () {
  const before = new Set(this.testData.mudGamesBefore || []);
  for (const gameId of (await listGameIds(this)).filter(id => !before.has(id))) {
    const res = await this.request.delete(`/api/mud/games/${gameId}`);
    assert.ok(res.ok(), `cleanup of game ${gameId} failed with ${res.status()}`);
  }
  const previous = this.testData.previousAiProvider;
  if (previous && previous !== 'lmstudio') {
    const res = await this.request.post('/api/ai-providers/switch', { data: { provider: previous } });
    assert.ok(res.ok(), `restoring AI provider ${previous} failed with ${res.status()}`);
  }
});

const waitUntilIdle = async (page) => {
  await expect(page.getByTestId('mud-game-status')).toHaveAttribute('data-status', 'idle', { timeout: GENERATION_TIMEOUT });
};

Given('I am on the MUD dashboard', async function () {
  await this.page.goto(`${this.config.appUrl}/mud`, { timeout: NAV_TIMEOUT });
  await expect(this.page.getByTestId('mud-new-game-form')).toBeVisible({ timeout: NAV_TIMEOUT });
});

When('I create a MUD game with theme {string}', { timeout: GENERATION_TIMEOUT + 10000 }, async function (theme) {
  const form = this.page.getByTestId('mud-new-game-form');
  await expect(form.locator('#mud-new-theme option[value="' + theme + '"]')).toHaveCount(1, { timeout: NAV_TIMEOUT });
  await form.locator('#mud-new-theme').selectOption(theme);
  // Starter player records
  await form.locator('#mud-new-host').selectOption('narrator');
  await form.locator('#mud-new-player').selectOption('adventurer');
  await form.getByTestId('mud-create-game').click();
  await expect(this.page.getByTestId('mud-game-view')).toBeVisible({ timeout: NAV_TIMEOUT });
  this.testData.mudGameId = this.page.url().match(/\/game\/([A-Za-z0-9_-]+)/)?.[1];
  assert.ok(this.testData.mudGameId, `no game id in ${this.page.url()}`);
  await waitUntilIdle(this.page);
});

Then('the MUD game should have {int} turn(s)', async function (count) {
  const view = this.page.getByTestId('mud-game-view');
  await expect(view.getByTestId('mud-turn-count')).toHaveText(String(count));
  await expect(view.getByTestId(`mud-turn-${count}-narration`)).toBeVisible();
});

When('I play the next MUD turn', { timeout: GENERATION_TIMEOUT + 10000 }, async function () {
  const count = this.page.getByTestId('mud-turn-count');
  const next = Number(await count.textContent()) + 1;
  await this.page.getByTestId('mud-next-turn').click();
  await expect(count).toHaveText(String(next), { timeout: GENERATION_TIMEOUT });
  await waitUntilIdle(this.page);
});

When('I open MUD turn {int}', async function (n) {
  await this.page.getByTestId(`mud-turn-${n}-narration`).click();
  await expect(this.page).toHaveURL(new RegExp(`/game/${this.testData.mudGameId}/${n}(/|$)`));
});

// The PNG loads when chromium can render; otherwise the 503 is shown and the HTML card still exists
Then('the MUD turn {int} card should load', { timeout: GENERATION_TIMEOUT }, async function (turn) {
  const card = this.page.locator(`[data-testid="turn-card"][data-turn="${turn}"]`);
  await expect(card).toHaveAttribute('data-status', /^(loaded|error)$/, { timeout: GENERATION_TIMEOUT });
  if ((await card.getAttribute('data-status')) === 'loaded') {
    const image = card.getByTestId('turn-card-image');
    await expect.poll(() => image.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
    console.log(`MUD turn ${turn} card: PNG rendered`);
    return;
  }
  await expect(card.getByTestId('turn-card-error')).toContainText('Renderer unavailable');
  const html = await this.request.get(`/api/mud/games/${this.testData.mudGameId}/renders/turn-${turn}.html`);
  assert.ok(html.ok(), `turn ${turn} HTML card missing (${html.status()})`);
  console.log(`MUD turn ${turn} card: renderer unavailable, HTML card present`);
});

Given('a walkthrough session for scenario {string}', async function (scenarioId) {
  const res = await this.request.post('/api/walkthroughs/sessions', { data: { scenarioId } });
  expect(res.status()).toBe(201);
  this.testData.walkthroughSessionId = (await res.json()).session.id;
});

Then('the walkthrough session should complete within {int} seconds', { timeout: 310000 }, async function (seconds) {
  const deadline = Date.now() + seconds * 1000;
  let session;
  while (Date.now() < deadline) {
    const res = await this.request.get(`/api/walkthroughs/sessions/${this.testData.walkthroughSessionId}`);
    session = (await res.json()).session;
    if (['completed', 'failed', 'stopped'].includes(session.status)) break;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  expect(session.error || null).toBeNull();
  expect(session.status).toBe('completed');
});
