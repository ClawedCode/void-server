import {
  Before,
  After,
  BeforeAll,
  AfterAll,
  setDefaultTimeout,
  Status,
  ITestCaseHookParameter,
} from '@cucumber/cucumber';
import { chromium, Browser, request } from '@playwright/test';
import { VoidWorld } from './world';
import { MemoryStatusResponse, IPFSStatusResponse } from './types';

let browser: Browser;

setDefaultTimeout(60000);

BeforeAll(async function () {
  browser = await chromium.launch({
    args: ['--remote-debugging-port=0'],
  });
  console.log('Browser launched');
});

AfterAll(async function () {
  await browser?.close();
  console.log('Browser closed');
});

Before(async function (this: VoidWorld) {
  this.context = await browser.newContext({
    baseURL: this.config.appUrl,
  });
  this.page = await this.context.newPage();
  this.request = await request.newContext({
    baseURL: this.config.appUrl,
  });
});

After(async function (this: VoidWorld, { result }: ITestCaseHookParameter) {
  if (result?.status === Status.FAILED && this.page) {
    const screenshot = await this.page.screenshot();
    this.attach(screenshot, 'image/png');
  }

  // Clean up any chat sessions created during the test
  if (this.testData.chatId && this.request) {
    await this.request.delete(`${this.config.appUrl}/api/chat/${this.testData.chatId}`);
    console.log(`🧹 Cleaned up test chat: ${this.testData.chatId}`);
  }

  // Clean up multiple chats if stored as array
  if (Array.isArray(this.testData.chatIds) && this.request) {
    for (const chatId of this.testData.chatIds) {
      await this.request.delete(`${this.config.appUrl}/api/chat/${chatId}`);
      console.log(`🧹 Cleaned up test chat: ${chatId}`);
    }
  }

  await this.page?.close();
  await this.context?.close();
  await this.request?.dispose();
});

Before({ tags: '@requires-neo4j' }, async function (this: VoidWorld) {
  if (this.shouldMock('neo4j')) {
    return 'skipped';
  }
  const response = await this.request.get(`${this.config.appUrl}/api/memories/status`);
  const status: MemoryStatusResponse = await response.json();
  if (!status.neo4j?.connected) {
    return 'skipped';
  }
});

Before({ tags: '@requires-mock-llm' }, async function (this: VoidWorld) {
  if (this.shouldMock('mockLlm')) {
    return 'skipped';
  }
  const response = await this.request.post(`${this.config.appUrl}/api/ai/presets/e2e-mock/test`);
  const body = await response.json().catch(() => ({}));
  if (!response.ok() || !body.success) {
    return 'skipped';
  }
});

Before({ tags: '@requires-ipfs' }, async function (this: VoidWorld) {
  if (this.shouldMock('ipfs')) {
    return 'skipped';
  }
  const response = await this.request.get(`${this.config.appUrl}/api/ipfs/status`);
  const status: IPFSStatusResponse = await response.json();
  if (!status.online) {
    return 'skipped';
  }
});
