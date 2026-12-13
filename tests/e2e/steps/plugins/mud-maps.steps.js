const { Given, When, Then, Before, After } = require('@cucumber/cucumber');
const { expect } = require('@playwright/test');

const NAV_TIMEOUT = 15000;
const MAP_NAME = 'E2E Seed 42 Map';
const TEMPLATE_ID = 'e2e-template';

// Delete what these scenarios save so reruns start clean
const cleanUp = async (world) => {
  const base = `${world.config.appUrl}/api/mud/library`;
  const response = await world.request.get(`${base}/maps`).catch(() => null);
  const maps = response?.ok() ? await response.json() : [];
  for (const map of maps.filter(entry => entry.name === MAP_NAME)) {
    await world.request.delete(`${base}/maps/${map.id}`).catch(() => null);
  }
  await world.request.delete(`${base}/templates/${TEMPLATE_ID}`).catch(() => null);
};

Before({ tags: '@mud' }, async function () {
  await cleanUp(this);
});

After({ tags: '@mud' }, async function () {
  await cleanUp(this);
});

Given('I am on the MUD maps library', async function () {
  await this.page.goto(`${this.config.appUrl}/mud/library/maps`, { timeout: NAV_TIMEOUT });
  await expect(this.page.getByTestId('library-create')).toBeVisible({ timeout: NAV_TIMEOUT });
});

When('I generate a MUD map with theme {string} and seed {int}', async function (theme, seed) {
  await this.page.getByTestId('library-create').click();
  await this.page.locator('#generate-theme').selectOption(theme);
  await this.page.locator('#generate-seed').fill(String(seed));
  await this.page.getByTestId('map-generate-submit').click();
});

Then('the MUD map preview should show at least {int} area(s)', async function (min) {
  const areas = this.page.locator('[data-testid="map-preview"] svg [data-area-id]');
  await expect(areas.first()).toBeVisible({ timeout: NAV_TIMEOUT });
  expect(await areas.count()).toBeGreaterThanOrEqual(min);
});

When('I save the generated MUD map as {string}', async function (name) {
  await this.page.locator('#generated-map-name').fill(name);
  await this.page.getByRole('button', { name: 'Save to Library' }).click();
  await expect(this.page.getByRole('dialog', { name: 'Generated Map' })).toBeHidden({ timeout: NAV_TIMEOUT });
});

Then('the MUD map list should show {string}', async function (name) {
  await expect(this.page.getByTestId('map-list').getByText(name, { exact: true })).toBeVisible({ timeout: NAV_TIMEOUT });
});

Given('I am on the MUD template builder', async function () {
  await this.page.goto(`${this.config.appUrl}/mud/library/templates/builder`, { timeout: NAV_TIMEOUT });
  await expect(this.page.getByTestId('template-builder')).toBeVisible({ timeout: NAV_TIMEOUT });
});

When('I add a {string} to the template', async function (label) {
  await this.page.getByRole('button', { name: label }).click();
  await expect(this.page.locator('[data-testid="template-builder"] svg [data-area-id]')).toHaveCount(1);
});

When('I save the template as {string}', async function (name) {
  await this.page.locator('#template-name').fill(name);
  await this.page.getByRole('button', { name: 'Save Template' }).click();
});

Then('the MUD template list should show {string}', async function (id) {
  await expect(this.page.getByTestId(`template-item-${id}`)).toBeVisible({ timeout: NAV_TIMEOUT });
  await expect(this.page).toHaveURL(new RegExp(`/mud/library/templates/${id}$`));
});
