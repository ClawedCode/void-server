const { Then } = require('@cucumber/cucumber');
const { expect } = require('@playwright/test');

Then('the health check should return ok', async function () {
  const response = await this.request.get(`${this.config.appUrl}/health`);
  const data = await response.json();
  expect(data.status).toBe('ok');
});

Then('I should see the {string} service indicator', async function (service) {
  // Use a more specific selector to find service cards
  await expect(
    this.page.locator(`.card:has-text("${service}"), [data-testid="${service.toLowerCase()}"]`).first()
  ).toBeVisible();
});

Then(
  'the {string} service should show {string} status',
  async function (service, status) {
    // Find the service card more specifically
    const serviceCard = this.page.locator(`.card:has-text("${service}")`).first();
    await expect(serviceCard).toContainText(status, { ignoreCase: true });
  }
);

// Structure only: whichever state this machine is in, each runtime reports one of the known labels.
Then('the Local AI indicator should show a state for Splash and for Ollama', async function () {
  const states = /Running|Stopped|Loading|Not installed|Not running|Not available here|Unsupported|Port in use|Unrecognized/i;
  for (const id of ['local-ai-splash', 'local-ai-ollama']) {
    await expect(this.page.locator(`[data-testid="${id}"]`)).toContainText(states, { timeout: 5000 });
  }
});

// Structure only: a ready chat preset shows Open Chat; otherwise a reason and a setup link are shown.
Then('the dashboard should show chat readiness', async function () {
  const ready = this.page.getByText('Open Chat');
  const blocked = this.page.locator('[data-testid="ai-not-ready"]');
  await expect(ready.or(blocked).first()).toBeVisible({ timeout: 5000 });
  if (await blocked.count()) {
    await expect(blocked.locator('a[href="/settings/ai?view=setup"]')).toBeVisible();
  }
});
