// Installs the browser error reporter as a side effect of being imported. main.jsx imports it first,
// so it listens before any other module runs (errors while the app's modules load are caught too) and
// captures the browser's own fetch before the owner-credential interceptor wraps it.
import { installErrorReporter } from './error-reporter.js';
import { getOwnerKey } from './owner.js';

installErrorReporter({ getCredential: getOwnerKey });
