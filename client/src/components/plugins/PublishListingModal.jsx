import { useId, useRef, useState } from 'react';
import { Megaphone } from 'lucide-react';
import { Modal, Spinner } from '../ui';

const MAX_NOTE = 2000;

// Sign a listing of a plugin release: the server downloads the archive, scans it and signs the SHA-256,
// name, version and capabilities the archive itself declares. Peers that pull from this server then find it.
const PublishListingModal = ({ initial = {}, saving, onClose, onSubmit }) => {
  const [archive, setArchive] = useState(initial.archive || '');
  const [repository, setRepository] = useState(initial.repository || '');
  const [category, setCategory] = useState(initial.category || '');
  const [note, setNote] = useState('');
  const ids = { archive: useId(), repository: useId(), category: useId(), note: useId() };
  const archiveRef = useRef(null);
  const ready = archive.trim().startsWith('https://') && repository.trim().startsWith('https://');

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={initial.archive ? 'Vouch for this release' : 'Publish a listing'}
      description="A listing is your signed statement that this release is worth installing. Only list code you have read or run."
      icon={<Megaphone className="w-5 h-5" />}
      initialFocusRef={archiveRef}
      testId="publish-listing-modal"
      footer={
        <>
          <button onClick={onClose} className="btn btn-secondary touch-target">
            Cancel
          </button>
          <button
            onClick={() =>
              onSubmit({
                archive: archive.trim(),
                repository: repository.trim(),
                category: category.trim() || undefined,
                note: note.trim() || undefined,
              })
            }
            disabled={!ready || saving}
            className="btn btn-primary flex items-center gap-2 touch-target disabled:opacity-50"
          >
            {saving && <Spinner size={16} inline />}
            {saving ? 'Downloading and signing...' : 'Sign listing'}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="form-group">
          <label htmlFor={ids.archive} className="form-label">
            Release archive (zip)
          </label>
          <input
            id={ids.archive}
            ref={archiveRef}
            type="url"
            value={archive}
            onChange={e => setArchive(e.target.value)}
            placeholder="https://github.com/org/void-plugin-example/archive/refs/tags/v1.0.0.zip"
            className="form-input"
          />
          <p className="text-xs text-text-tertiary mt-1">
            Downloaded and scanned now; its SHA-256 goes into the listing, so a changed archive is
            refused at install.
          </p>
        </div>
        <div className="form-group">
          <label htmlFor={ids.repository} className="form-label">
            Source repository
          </label>
          <input
            id={ids.repository}
            type="url"
            value={repository}
            onChange={e => setRepository(e.target.value)}
            placeholder="https://github.com/org/void-plugin-example"
            className="form-input"
          />
        </div>
        <div className="form-group">
          <label htmlFor={ids.category} className="form-label">
            Category
          </label>
          <input
            id={ids.category}
            value={category}
            onChange={e => setCategory(e.target.value.toLowerCase())}
            placeholder="plugins"
            className="form-input"
          />
        </div>
        <div className="form-group">
          <label htmlFor={ids.note} className="form-label">
            Why you vouch for it (optional)
          </label>
          <textarea
            id={ids.note}
            value={note}
            maxLength={MAX_NOTE}
            onChange={e => setNote(e.target.value)}
            rows={3}
            className="form-input"
          />
        </div>
      </div>
    </Modal>
  );
};

export default PublishListingModal;
