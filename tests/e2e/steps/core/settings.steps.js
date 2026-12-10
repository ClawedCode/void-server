const { When, Then } = require('@cucumber/cucumber');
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
