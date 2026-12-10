import { When, Then } from '@cucumber/cucumber';
import { expect } from '@playwright/test';
import { VoidWorld } from '../../support/world';

When('I select the {string} theme', async function (this: VoidWorld, themeName: string) {
  await this.page.click(`text=${themeName}`);
});

When('I toggle the auto-collapse navigation setting', async function (this: VoidWorld) {
  const toggle = this.page.locator('text=Auto-collapse').locator('..').locator('input, button');
  await toggle.click();
});

Then('I should see the AI recommendation card', async function (this: VoidWorld) {
  await expect(this.page.getByTestId('card-recommendation')).toBeVisible({ timeout: 15000 });
  await expect(this.page.getByTestId('recommendation-chain')).toContainText('→');
});

Then('I should see the AI setup step checklist', async function (this: VoidWorld) {
  await expect(this.page.getByTestId('setup-steps')).toBeVisible();
  await expect(this.page.getByTestId('setup-step-runtime')).toBeVisible();
});

When('I open the legacy settings providers URL', async function (this: VoidWorld) {
  await this.page.goto(`${this.config.appUrl}/settings/providers`);
  await this.page.waitForLoadState('load');
});

Then('I should be on the settings AI tab', async function (this: VoidWorld) {
  await this.page.waitForURL(/\/settings\/ai/, { timeout: 5000 });
  await expect(this.page.getByTestId('ai-settings')).toBeVisible();
});
