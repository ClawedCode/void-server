import toast from 'react-hot-toast';
import { apiJson } from '@void/utils/api';
import { API } from './view.js';

// apiJson under /api/finetune that shows a failure as a toast and resolves to null instead of rejecting
export const request = (path, options) =>
  apiJson(`${API}${path}`, options).catch(error => {
    toast.error(error.message);
    return null;
  });
