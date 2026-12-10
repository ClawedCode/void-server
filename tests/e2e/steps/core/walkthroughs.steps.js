const { Given, When, Then, After } = require('@cucumber/cucumber');
const { expect } = require('@playwright/test');

const SESSION_TIMEOUT_MS = 25000;

Given('a walkthrough scenario targeting {string} with a step waiting for event {string} for {int} ms', async function (route, event, timeout) {
  const id = `e2e-wt-${Date.now()}`;
  const res = await this.request.post('/api/walkthroughs/scenarios', {
    data: {
      id,
      name: 'E2E timeout walkthrough',
      target: { route, frames: 1 },
      phases: [{ name: 'Wait', steps: [{ description: 'Wait for an event that never fires', wait: { event }, timeout }] }],
    },
  });
  expect(res.status()).toBe(201);
  this.testData.walkthroughScenarioId = id;
});

Given('a session for that walkthrough', async function () {
  const res = await this.request.post('/api/walkthroughs/sessions', {
    data: { scenarioId: this.testData.walkthroughScenarioId },
  });
  expect(res.status()).toBe(201);
  this.testData.walkthroughSessionId = (await res.json()).session.id;
});

When('I open the walkthrough stream view', async function () {
  await this.page.goto(`${this.config.appUrl}/walkthroughs/${this.testData.walkthroughSessionId}/stream`);
  await expect(this.page.getByTestId('stream-hud')).toBeVisible({ timeout: 10000 });
});

Then('the walkthrough session should end {string} with {string}', async function (status, message) {
  const deadline = Date.now() + SESSION_TIMEOUT_MS;
  let session;
  while (Date.now() < deadline) {
    const res = await this.request.get(`/api/walkthroughs/sessions/${this.testData.walkthroughSessionId}`);
    session = (await res.json()).session;
    if (['completed', 'failed', 'stopped'].includes(session.status)) break;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  expect(session.status).toBe(status);
  expect(session.error).toContain(message);
});

// Runs before the generic After hook in support/hooks.js disposes this.request.
After(async function () {
  if (this.testData.walkthroughSessionId) {
    await this.request.delete(`/api/walkthroughs/sessions/${this.testData.walkthroughSessionId}`);
  }
  if (this.testData.walkthroughScenarioId) {
    await this.request.delete(`/api/walkthroughs/scenarios/${this.testData.walkthroughScenarioId}`);
  }
});
