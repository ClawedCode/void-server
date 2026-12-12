import { useId } from 'react';
import { RotateCw, Save, X } from 'lucide-react';
import IconPicker from '../IconPicker';
import { SECTION_PRESETS } from './sectionPresets';

// Mount path, navigation title / section / icon for an installed plugin
const PluginConfigModal = ({
  plugin,
  formData,
  setFormData,
  customSection,
  setCustomSection,
  handleSectionChange,
  saving,
  handleSave,
  closeEditModal,
}) => {
  const id = useId();

  return (
    <div
      className="fixed inset-0 bg-black/80 z-[100] flex items-center justify-center p-4"
      onClick={closeEditModal}
    >
      <div
        className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-lg w-full max-w-lg"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between p-4 border-b border-[var(--color-border)]">
          <h2 className="text-lg font-semibold text-[var(--color-text-primary)]">
            Configure {plugin.name}
          </h2>
          <button
            onClick={closeEditModal}
            className="p-2 text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          <div className="form-group">
            <label htmlFor={`${id}-mount-path`} className="form-label">
              Mount Path
            </label>
            <input
              id={`${id}-mount-path`}
              type="text"
              value={formData.mountPath}
              onChange={e => setFormData(prev => ({ ...prev, mountPath: e.target.value }))}
              className="form-input"
              placeholder="/audio"
            />
            <p className="text-xs text-[var(--color-text-secondary)] mt-1">
              URL path where the plugin is accessible. Requires restart.
            </p>
          </div>

          <div className="form-group">
            <label htmlFor={`${id}-nav-title`} className="form-label">
              Navigation Title
            </label>
            <input
              id={`${id}-nav-title`}
              type="text"
              value={formData.navTitle}
              onChange={e => setFormData(prev => ({ ...prev, navTitle: e.target.value }))}
              className="form-input"
              placeholder="Audio"
            />
          </div>

          <div className="form-group">
            <label htmlFor={`${id}-nav-section`} className="form-label">
              Navigation Section
            </label>
            <select
              id={`${id}-nav-section`}
              value={customSection ? '__custom__' : formData.navSection}
              onChange={handleSectionChange}
              className="form-input"
            >
              {SECTION_PRESETS.map(preset => (
                <option key={preset.value} value={preset.value}>
                  {preset.label}
                </option>
              ))}
              <option value="__custom__">Custom section...</option>
            </select>

            {(customSection !== '' || formData.navSection === '__custom__') && (
              <input
                type="text"
                aria-label="Custom section name"
                value={customSection}
                onChange={e => setCustomSection(e.target.value)}
                className="form-input mt-2"
                placeholder="Enter custom section name"
                autoFocus
              />
            )}
          </div>

          <div className="form-group">
            <label htmlFor={`${id}-nav-icon`} className="form-label">
              Navigation Icon
            </label>
            <IconPicker
              id={`${id}-nav-icon`}
              value={formData.navIcon}
              onChange={iconValue => setFormData(prev => ({ ...prev, navIcon: iconValue }))}
            />
          </div>
        </div>

        <div className="flex justify-end gap-3 p-4 border-t border-[var(--color-border)]">
          <button onClick={closeEditModal} className="btn btn-secondary">
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={saving}
            className="btn btn-primary flex items-center gap-2"
          >
            {saving ? (
              <>
                <RotateCw className="w-4 h-4 animate-spin" />
                Saving...
              </>
            ) : (
              <>
                <Save className="w-4 h-4" />
                Save Configuration
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};

export default PluginConfigModal;
