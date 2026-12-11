/**
 * Discord presence plugin client entry: exports the page for dynamic loading by the core client.
 */

export const routes = [{ path: '', component: 'DiscordPage', title: 'Discord' }];

export const defaultNav = { section: null, title: 'Discord', icon: 'bot' };

export const componentMap = {
  DiscordPage: () => import('./pages/DiscordPage'),
};
