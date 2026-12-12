const { When, Then } = require('@cucumber/cucumber');
const { expect } = require('@playwright/test');

Then('the response should contain backup status', async function () {
  const response = this.testData.lastResponse;
  expect(response.success).toBe(true);
  expect(response).toHaveProperty('enabled');
  expect(response).toHaveProperty('backupPath');
});

// The route answers 200 either way: healthy with stats when Neo4j answers, otherwise success and
// healthy false with the reason as `message`
Then('the response should contain health check results', async function () {
  const response = this.testData.lastResponse;
  expect(typeof response.healthy).toBe('boolean');
  expect(response.success).toBe(response.healthy);
  if (response.healthy) {
    expect(response.stats).toEqual(expect.objectContaining({
      memories: expect.any(Number),
      users: expect.any(Number),
      relationships: expect.any(Number)
    }));
  } else {
    expect(typeof response.message).toBe('string');
  }
});

When('I POST to {string} with backup settings', async function (endpoint) {
  const response = await this.request.post(`${this.config.appUrl}${endpoint}`, {
    data: {
      schedule: 'daily',
      retention: { keepDays: 7 }
    }
  });
  this.testData.lastResponse = await response.json();
  this.testData.lastStatus = response.status();
});

Then('the response should indicate backup automation is disabled', async function () {
  const response = this.testData.lastResponse;
  expect(response.success).toBe(true);
  expect(response.enabled).toBe(false);
});

Then('the response should indicate backup automation is enabled', async function () {
  const response = this.testData.lastResponse;
  expect(response.success).toBe(true);
  expect(response.enabled).toBe(true);
});

Then('the response should contain backup result', async function () {
  const response = this.testData.lastResponse;
  expect(response.success).toBe(true);
  // May have filename or message depending on Neo4j availability
  expect(response.fileName || response.message).toBeDefined();
});

Then('I store the backup filename', async function () {
  const response = this.testData.lastResponse;
  this.testData.backupFileName = response.fileName;
});

Then('the stored backup should be in the list', async function () {
  const response = this.testData.lastResponse;
  expect(response.success).toBe(true);
  expect(Array.isArray(response.backups)).toBe(true);

  if (this.testData.backupFileName) {
    const found = response.backups.some(b => b.fileName === this.testData.backupFileName);
    expect(found).toBe(true);
  }
});
