import toast from 'react-hot-toast';

const FAILED = 'Could not copy: select the text and copy it by hand';

// Copy text and toast the outcome. Resolves true when copied, false when the browser refused
// (no clipboard API, insecure context or permission denied). `success` / `failure` set the wording.
export const copyText = async (
  text,
  { success = 'Copied to clipboard', failure = FAILED } = {}
) => {
  const copied = await Promise.resolve(navigator.clipboard?.writeText(String(text))).then(
    () => !!navigator.clipboard,
    () => false
  );
  if (copied) toast.success(success);
  else toast.error(failure);
  return copied;
};
