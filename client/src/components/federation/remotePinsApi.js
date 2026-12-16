import toast from 'react-hot-toast';
import { apiJson } from '../../utils/api';
import { reusedPinMessage } from './remotePinsView.js';

// Requests behind remote pins on Pinata, with the toasts the owner sees: of records by default, or of what `base`
// names (the owner's plugin statements use /api/plugins/directory/remote-pins), called `noun` in the toasts

export const RECORD_REMOTE_PINS = '/api/federation/records/remote-pins';

const remotePinPath = (cid, base) => `${base}/${encodeURIComponent(cid)}`;

// Ask Pinata to pin a held record (or statement) by its CID; resolves the job, or null after a toast saying why not
export const requestRemotePin = (cid, base = RECORD_REMOTE_PINS, noun = 'record') =>
  apiJson(remotePinPath(cid, base), { method: 'POST' }).then(
    answer => {
      toast.success(reusedPinMessage(answer, noun));
      return answer.job;
    },
    err => {
      toast.error(err.message || 'Pinata did not take the pin');
      return null;
    }
  );

// Ask Pinata now how a remote pin is doing; resolves the job, or null after a toast
export const checkRemotePin = (cid, base = RECORD_REMOTE_PINS) =>
  apiJson(`${remotePinPath(cid, base)}/check`, { method: 'POST' }).then(
    answer => answer.job,
    err => {
      toast.error(err.message || 'Could not ask Pinata');
      return null;
    }
  );
