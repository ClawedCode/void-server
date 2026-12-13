const { Given, When, Then, After } = require('@cucumber/cucumber');
const { expect } = require('@playwright/test');

const ITEM_ID = 'e2e_test_lantern';
const NAV_TIMEOUT = 15000;

const rowFor = (world, name) => world.page.locator('[data-testid="library-table"] tbody tr').filter({ hasText: name });

// The form's own dialog: the closed notification panel is a dialog too and stays in the page
const saveForm = async (world) => {
  const save = world.page.getByRole('button', { name: 'Save' });
  const form = world.page.getByRole('dialog').filter({ has: save });
  await save.click();
  await expect(form).toBeHidden();
};

Given('I am on the MUD items library', async function () {
  await this.page.goto(`${this.config.appUrl}/mud/library/items`, { timeout: NAV_TIMEOUT });
  await expect(this.page.getByTestId('library-create')).toBeVisible({ timeout: NAV_TIMEOUT });
});

When('I create a MUD item {string}', async function (name) {
  await this.page.getByTestId('library-create').click();
  await this.page.locator('#field-id').fill(ITEM_ID);
  await this.page.locator('#field-name').fill(name);
  await this.page.locator('#field-description').fill('A lantern created by an end-to-end test');
  await saveForm(this);
});

Then('the MUD library list should show {string}', async function (name) {
  await expect(rowFor(this, name)).toBeVisible();
});

When('I rename the MUD item {string} to {string}', async function (oldName, newName) {
  await rowFor(this, oldName).getByRole('button', { name: 'Edit' }).click();
  await this.page.locator('#field-name').fill(newName);
  await saveForm(this);
});

When('I delete the MUD item {string}', async function (name) {
  const row = rowFor(this, name);
  await row.getByRole('button', { name: 'Delete' }).click();
  await row.getByRole('button', { name: 'Confirm?' }).click();
});

Then('the MUD library list should not show {string}', async function (name) {
  await expect(rowFor(this, name)).toHaveCount(0);
});

// Leave no test item behind if a step failed before the delete
After({ tags: '@mud' }, async function () {
  await this.request.delete(`${this.config.appUrl}/api/mud/library/items/${ITEM_ID}`).catch(() => null);
});
