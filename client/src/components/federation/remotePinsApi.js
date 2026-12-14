import toast from 'react-hot-toast';
import { apiJson } from '../../utils/api';

// Requests behind remote pins of records on Pinata, with the toasts the owner sees

const remotePinPath = cid => `/api/federation/records/remote-pins/${encodeURIComponent(cid)}`;

// Ask Pinata to pin a held record by its CID; resolves the job, or null after a toast saying why not
export const requestRemotePin = cid =>
  apiJson(remotePinPath(cid), { method: 'POST' }).then(
    answer => {
      toast.success(
        answer.reused
          ? 'A remote pin of this record is already under way'
          : 'Pinata is looking for the record'
      );
      return answer.job;
    },
    err => {
      toast.error(err.message || 'Pinata did not take the pin');
      return null;
    }
  );

// Ask Pinata now how a record's pin is doing; resolves the job, or null after a toast
export const checkRemotePin = cid =>
  apiJson(`${remotePinPath(cid)}/check`, { method: 'POST' }).then(
    answer => answer.job,
    err => {
      toast.error(err.message || 'Could not ask Pinata');
      return null;
    }
  );
