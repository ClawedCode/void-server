import toast from 'react-hot-toast';
import { apiJson } from '@void/utils/api';

// World lab API calls. Failures show as a toast (unless quiet) and resolve to null, so callers branch
// without try/catch.
export const request = (path, { method = 'GET', body, quiet = false } = {}) =>
  apiJson(`/api/mud${path}`, { method, body }).catch(err => {
    if (!quiet) toast.error(err.message);
    return null;
  });
