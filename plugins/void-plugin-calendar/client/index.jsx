/**
 * Calendar plugin client entry: exports the page for dynamic loading by the core client.
 */

export const routes = [{ path: '', component: 'CalendarPage', title: 'Calendar' }];

export const componentMap = {
  CalendarPage: () => import('./pages/CalendarPage'),
};
