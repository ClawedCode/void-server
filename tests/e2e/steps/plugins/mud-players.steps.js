const path = require('path');
const assert = require('assert');
const { Given, When, Then, After } = require('@cucumber/cucumber');
const { expect } = require('@playwright/test');

const NAV_TIMEOUT = 15000;
const PLAYER_NAME = 'E2E Hero';
const AVATAR_FIXTURE = path.join(__dirname, '../../fixtures/avatar.png');

// The form's own dialog: the closed notification panel is a dialog too and stays in the page
const saveForm = async (world) => {
  const save = world.page.getByRole('button', { name: 'Save' });
  const form = world.page.getByRole('dialog').filter({ has: save });
  await save.click();
  await expect(form).toBeHidden();
};

Given('I am on the MUD players page', async function () {
  await this.page.goto(`${this.config.appUrl}/mud/players`, { timeout: NAV_TIMEOUT });
  await expect(this.page.getByTestId('player-create')).toBeVisible({ timeout: NAV_TIMEOUT });
});

When('I create a MUD player {string} with persona prompt {string}', async function (name, prompt) {
  await this.page.getByTestId('player-create').click();
  await this.page.locator('#player-name').fill(name);
  await this.page.locator('#player-persona').fill(prompt);
  await saveForm(this);
  await expect(this.page.getByTestId('player-detail')).toContainText(prompt);
});

When('I upload the avatar fixture for the MUD player', async function () {
  await this.page.getByTestId('player-detail').getByRole('button', { name: 'Edit' }).click();
  await this.page.locator('#player-avatar-file').setInputFiles(AVATAR_FIXTURE);
  await saveForm(this);
});

Then('the MUD player {string} should show an avatar', async function (name) {
  const detail = this.page.getByTestId('player-detail');
  await expect(detail).toContainText(name);
  const avatar = detail.getByTestId('player-avatar');
  await expect(avatar).toBeVisible();
  await expect.poll(() => avatar.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
});

// Leave no test player behind, whichever step failed
After({ tags: '@mud' }, async function () {
  const list = await this.request.get(`${this.config.appUrl}/api/mud/players`);
  if (!list.ok()) return;
  const { players } = await list.json();
  for (const player of players.filter(p => p.name === PLAYER_NAME)) {
    const res = await this.request.delete(`${this.config.appUrl}/api/mud/players/${player.id}`);
    assert.ok(res.ok(), `cleanup of player ${player.id} failed with ${res.status()}`);
  }
});
