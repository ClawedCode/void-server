import React, { useState, useEffect } from 'react';
import {
  FileCode,
  Plus,
  Edit,
  Trash2,
  Save,
  Play,
  Copy,
  ChevronDown,
  ChevronRight,
  RotateCcw,
  Shield,
  History,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { LoadError, Modal } from '../components/ui';
import HistoryDrawer from '../components/prompts/HistoryDrawer';
import StagedPromptsPanel from '../components/prompts/StagedPromptsPanel';
import { apiJson } from '../utils/api';
import { useVisibleRefetch } from '../hooks/useVisibleRefetch';
import { isEmbeddingsOnly } from '../components/ai/presetFilters';

function TemplatesPage() {
  const {
    data: templatesData,
    error: templatesError,
    refetch: fetchTemplates,
  } = useVisibleRefetch(signal => apiJson('/api/prompts/templates', { signal }));
  const templates = templatesData?.templates ?? [];
  const [providers, setProviders] = useState([]);
  const [editingTemplate, setEditingTemplate] = useState(null);
  const [showModal, setShowModal] = useState(false);
  const [historyFor, setHistoryFor] = useState(null);
  const [testResult, setTestResult] = useState(null);
  const [expandedTemplate, setExpandedTemplate] = useState(null);
  const [lintErrors, setLintErrors] = useState([]);

  // Form state
  const [formData, setFormData] = useState({
    id: '',
    name: '',
    description: '',
    template: '',
    variables: [],
    provider: null,
    settings: { temperature: 0.7, max_tokens: 2048 },
  });

  // Providers for the template's pinned preset
  useEffect(() => {
    apiJson('/api/prompts/providers').then(
      data => setProviders(data.providers.filter(p => !isEmbeddingsOnly(p.key, p))),
      err => toast.error(`Failed to load providers: ${err.message}`)
    );
  }, []);

  // Open modal for new template
  const handleNew = () => {
    setEditingTemplate(null);
    setFormData({
      id: '',
      name: '',
      description: '',
      template: '',
      variables: [],
      provider: null,
      settings: { temperature: 0.7, max_tokens: 2048 },
      trimStandalone: true,
    });
    setTestResult(null);
    setLintErrors([]);
    setShowModal(true);
  };

  // Open modal for editing
  const handleEdit = template => {
    setEditingTemplate(template);
    setFormData({
      id: template.id,
      name: template.name,
      description: template.description || '',
      template: template.template,
      variables: template.variables || [],
      // Older templates may carry a v1 { key } pin: only { preset } counts now.
      provider: template.provider?.preset ? template.provider : null,
      settings: template.settings || { temperature: 0.7, max_tokens: 2048 },
      trimStandalone: template.trimStandalone === true,
    });
    setTestResult(null);
    setLintErrors([]);
    setShowModal(true);
  };

  // Save template: lint first; errors are shown under the editor and block the save.
  const handleSave = async () => {
    const isNew = !editingTemplate;
    const lintResult = await apiJson('/api/prompts/lint', {
      method: 'POST',
      body: { template: formData.template },
    }).catch(err => {
      toast.error(`Lint: ${err.message}`);
      return null;
    });
    if (!lintResult) return;
    setLintErrors(lintResult.errors);
    if (!lintResult.valid) {
      toast.error('Fix the template errors before saving');
      return;
    }
    const url = isNew ? '/api/prompts/templates' : `/api/prompts/templates/${editingTemplate.id}`;
    const method = isNew ? 'POST' : 'PUT';

    const data = await apiJson(url, { method, body: formData }).catch(err => {
      toast.error(err.message);
      return null;
    });
    if (!data) return;
    await fetchTemplates();
    setShowModal(false);
    toast.success(isNew ? 'Template created' : 'Template updated');
  };

  // Delete template
  const handleDelete = async id => {
    const data = await apiJson(`/api/prompts/templates/${id}`, { method: 'DELETE' }).catch(err => {
      toast.error(err.message);
      return null;
    });
    if (!data) return;
    await fetchTemplates();
    toast.success('Template deleted');
  };

  // Reset core template to default
  const handleReset = async id => {
    const data = await apiJson(`/api/prompts/templates/${id}/reset`, { method: 'POST' }).catch(
      err => {
        toast.error(err.message);
        return null;
      }
    );
    if (!data) return;
    await fetchTemplates();
    toast.success('Template reset to default');
  };

  // Test template
  const handleTest = async () => {
    // The test route answers a failed test with a 200 and { success: false, error }
    const result = await apiJson(`/api/prompts/templates/${formData.id || 'test'}/test`, {
      method: 'POST',
      body: { values: { userMessage: 'Hello, this is a test message.' } },
      requireSuccess: true,
    }).then(
      data => {
        toast.success('Template tested successfully');
        return data;
      },
      err => {
        toast.error(err.message);
        return err.data ?? { success: false, error: err.message };
      }
    );
    setTestResult(result);
  };

  // Duplicate template
  const handleDuplicate = template => {
    setEditingTemplate(null);
    setFormData({
      ...template,
      id: `${template.id}-copy`,
      name: `${template.name} (Copy)`,
    });
    setTestResult(null);
    setLintErrors([]);
    setShowModal(true);
  };

  // Extract variables (the first segment of each name, sections included) from a template string
  const extractVariables = templateStr => {
    const matches = [...templateStr.matchAll(/\{\{\s*[#^]?\s*([A-Za-z0-9_-]+)[^}]*\}\}/g)];
    return [...new Set(matches.map(m => m[1]))];
  };

  // Auto-extract variables when template changes
  const handleTemplateChange = value => {
    const extracted = extractVariables(value);
    setFormData(prev => ({
      ...prev,
      template: value,
      variables: extracted,
    }));
    setLintErrors([]);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <FileCode size={28} className="text-primary" />
          <div>
            <h1 className="text-2xl font-bold text-text-primary">Templates</h1>
            <p className="text-sm text-text-secondary">
              Manage prompt templates for provider executions
            </p>
          </div>
        </div>
        <button onClick={handleNew} className="btn btn-primary flex items-center gap-2">
          <Plus size={18} />
          New Template
        </button>
      </div>

      {/* Templates list */}
      <div data-testid="templates" className="space-y-3">
        {templatesError && !templatesData ? (
          <div className="card">
            <LoadError
              title="Could not load templates"
              error={templatesError}
              onRetry={fetchTemplates}
            />
          </div>
        ) : templates.length === 0 ? (
          <div className="card text-center py-8">
            <FileCode size={48} className="mx-auto mb-4 text-text-tertiary opacity-50" />
            <p className="text-text-secondary">No templates yet</p>
            <button onClick={handleNew} className="btn btn-primary mt-4">
              Create your first template
            </button>
          </div>
        ) : (
          templates.map(template => (
            <div
              key={template.id}
              data-testid={`template-${template.id}`}
              className="card template-item"
            >
              <div
                className="flex flex-wrap items-center justify-between gap-2 cursor-pointer"
                onClick={() =>
                  setExpandedTemplate(expandedTemplate === template.id ? null : template.id)
                }
              >
                <div className="flex flex-1 min-w-48 items-center gap-3">
                  {expandedTemplate === template.id ? (
                    <ChevronDown size={18} className="shrink-0 text-text-secondary" />
                  ) : (
                    <ChevronRight size={18} className="shrink-0 text-text-secondary" />
                  )}
                  <div className="min-w-0">
                    <h3 className="font-medium text-text-primary">{template.name}</h3>
                    <p className="text-sm text-text-secondary">{template.description}</p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs px-2 py-1 rounded break-all bg-primary/10 text-primary">
                    {template.id}
                  </span>
                  {template.isCore && (
                    <span className="text-xs px-2 py-1 rounded bg-warning/20 text-warning flex items-center gap-1">
                      <Shield size={12} />
                      Core
                    </span>
                  )}
                  {template.provider?.preset && (
                    <span className="text-xs px-2 py-1 rounded bg-border text-text-secondary">
                      {template.provider.preset}
                    </span>
                  )}
                  <div className="flex items-center">
                    <button
                      onClick={e => {
                        e.stopPropagation();
                        handleDuplicate(template);
                      }}
                      className="touch-target p-2 rounded hover:bg-border/50 text-text-secondary"
                      title="Duplicate"
                    >
                      <Copy size={16} />
                    </button>
                    <button
                      onClick={e => {
                        e.stopPropagation();
                        setHistoryFor(template);
                      }}
                      className="touch-target p-2 rounded hover:bg-border/50 text-text-secondary"
                      title="History"
                      data-testid={`template-history-${template.id}`}
                    >
                      <History size={16} />
                    </button>
                    <button
                      onClick={e => {
                        e.stopPropagation();
                        handleEdit(template);
                      }}
                      className="touch-target p-2 rounded hover:bg-border/50 text-text-secondary"
                      title="Edit"
                    >
                      <Edit size={16} />
                    </button>
                    {template.isCore ? (
                      <button
                        onClick={e => {
                          e.stopPropagation();
                          handleReset(template.id);
                        }}
                        className="touch-target p-2 rounded hover:bg-warning/20 text-warning"
                        title="Reset to default"
                      >
                        <RotateCcw size={16} />
                      </button>
                    ) : (
                      <button
                        onClick={e => {
                          e.stopPropagation();
                          handleDelete(template.id);
                        }}
                        className="touch-target p-2 rounded hover:bg-error/20 text-error"
                        title="Delete"
                      >
                        <Trash2 size={16} />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Expanded content */}
              {expandedTemplate === template.id && (
                <div className="mt-4 pt-4 border-t border-border">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <h4 className="text-sm font-medium text-text-secondary mb-2">
                        Template Content
                      </h4>
                      <pre className="text-xs bg-background p-3 rounded-lg overflow-auto max-h-48 text-text-primary">
                        {template.template}
                      </pre>
                    </div>
                    <div>
                      <h4 className="text-sm font-medium text-text-secondary mb-2">Variables</h4>
                      <div className="flex flex-wrap gap-2">
                        {(template.variables || []).map(v => (
                          <span
                            key={v}
                            className="text-xs px-2 py-1 rounded bg-primary/10 text-primary"
                          >
                            {`{{${v}}}`}
                          </span>
                        ))}
                      </div>
                      {template.settings && (
                        <div className="mt-4">
                          <h4 className="text-sm font-medium text-text-secondary mb-2">Settings</h4>
                          <p className="text-xs text-text-tertiary">
                            Temperature: {template.settings.temperature} | Max tokens:{' '}
                            {template.settings.max_tokens}
                          </p>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {/* Edit Modal */}
      {showModal && (
        <Modal
          open
          onClose={() => setShowModal(false)}
          title={editingTemplate ? 'Edit Template' : 'New Template'}
          size="lg"
          testId="template-edit-modal"
          footer={
            <>
              <button
                onClick={handleTest}
                className="btn btn-secondary flex items-center gap-2 mr-auto"
                disabled={!formData.id && !editingTemplate}
              >
                <Play size={16} />
                Test
              </button>
              <button onClick={() => setShowModal(false)} className="btn btn-secondary">
                Cancel
              </button>
              <button onClick={handleSave} className="btn btn-primary flex items-center gap-2">
                <Save size={16} />
                Save
              </button>
            </>
          }
        >
          <div className="space-y-4">
            {/* ID and Name */}
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="template-id"
                  className="block text-sm font-medium text-text-secondary mb-1"
                >
                  ID
                </label>
                <input
                  id="template-id"
                  type="text"
                  value={formData.id}
                  onChange={e => setFormData({ ...formData, id: e.target.value })}
                  className="form-input w-full"
                  placeholder="template-id"
                  disabled={!!editingTemplate}
                />
              </div>
              <div>
                <label
                  htmlFor="template-name"
                  className="block text-sm font-medium text-text-secondary mb-1"
                >
                  Name
                </label>
                <input
                  id="template-name"
                  type="text"
                  name="name"
                  data-testid="template-name"
                  value={formData.name}
                  onChange={e => setFormData({ ...formData, name: e.target.value })}
                  className="form-input w-full"
                  placeholder="Template Name"
                />
              </div>
            </div>

            {/* Description */}
            <div>
              <label
                htmlFor="template-description"
                className="block text-sm font-medium text-text-secondary mb-1"
              >
                Description
              </label>
              <input
                id="template-description"
                type="text"
                value={formData.description}
                onChange={e => setFormData({ ...formData, description: e.target.value })}
                className="form-input w-full"
                placeholder="What this template is for..."
              />
            </div>

            {/* Template content */}
            <div>
              <label
                htmlFor="template-content"
                className="block text-sm font-medium text-text-secondary mb-1"
              >
                Template Content
              </label>
              <textarea
                id="template-content"
                name="content"
                data-testid="template-content"
                value={formData.template}
                onChange={e => handleTemplateChange(e.target.value)}
                className="form-input w-full font-mono text-sm"
                rows={8}
                placeholder="Use {{variableName}} for variable substitution..."
              />
              <p className="text-xs text-text-tertiary mt-1">
                Detected variables: {formData.variables.join(', ') || 'none'}
              </p>
              {lintErrors.length > 0 && (
                <ul
                  data-testid="template-lint-errors"
                  className="mt-2 space-y-1 text-xs text-error"
                >
                  {lintErrors.map((e, i) => (
                    <li key={i} className="font-mono">
                      Line {e.line}, column {e.column}: {e.message}
                    </li>
                  ))}
                </ul>
              )}
              <label className="flex items-center gap-2 mt-2 text-sm text-text-secondary">
                <input
                  type="checkbox"
                  checked={formData.trimStandalone === true}
                  onChange={e => setFormData({ ...formData, trimStandalone: e.target.checked })}
                  data-testid="template-trim-standalone"
                />
                Remove the line of a section or comment tag that stands alone on it
              </label>
            </div>

            {/* Provider settings */}
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="template-preset"
                  className="block text-sm font-medium text-text-secondary mb-1"
                >
                  Preset
                </label>
                <select
                  id="template-preset"
                  value={formData.provider?.preset || ''}
                  onChange={e =>
                    setFormData({
                      ...formData,
                      provider: e.target.value
                        ? {
                            preset: e.target.value,
                            modelType: formData.provider?.modelType || 'medium',
                          }
                        : null,
                    })
                  }
                  className="form-input w-full"
                  data-testid="template-preset"
                >
                  <option value="">Use chat assignment</option>
                  {providers.map(p => (
                    <option key={p.key} value={p.key}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  htmlFor="template-model-type"
                  className="block text-sm font-medium text-text-secondary mb-1"
                >
                  Model Type
                </label>
                <select
                  id="template-model-type"
                  value={formData.provider?.modelType || 'medium'}
                  onChange={e =>
                    setFormData({
                      ...formData,
                      provider: { ...formData.provider, modelType: e.target.value },
                    })
                  }
                  disabled={!formData.provider}
                  title={formData.provider ? undefined : 'The chat assignment sets the tier'}
                  className="form-input w-full"
                >
                  <option value="light">Light (fast)</option>
                  <option value="medium">Medium (balanced)</option>
                  <option value="deep">Deep (powerful)</option>
                </select>
              </div>
            </div>

            {/* Generation settings */}
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="template-temperature"
                  className="block text-sm font-medium text-text-secondary mb-1"
                >
                  Temperature
                </label>
                <input
                  id="template-temperature"
                  type="number"
                  min="0"
                  max="2"
                  step="0.1"
                  value={formData.settings.temperature}
                  onChange={e =>
                    setFormData({
                      ...formData,
                      settings: { ...formData.settings, temperature: parseFloat(e.target.value) },
                    })
                  }
                  className="form-input w-full"
                />
              </div>
              <div>
                <label
                  htmlFor="template-max-tokens"
                  className="block text-sm font-medium text-text-secondary mb-1"
                >
                  Max Tokens
                </label>
                <input
                  id="template-max-tokens"
                  type="number"
                  min="100"
                  max="32000"
                  step="100"
                  value={formData.settings.max_tokens}
                  onChange={e =>
                    setFormData({
                      ...formData,
                      settings: { ...formData.settings, max_tokens: parseInt(e.target.value) },
                    })
                  }
                  className="form-input w-full"
                />
              </div>
            </div>

            {/* Test result */}
            {testResult && (
              <div className="p-3 rounded-lg bg-background">
                <h4 className="text-sm font-medium text-text-secondary mb-2">Test Result</h4>
                <pre className="text-xs overflow-auto max-h-32 text-text-primary">
                  {testResult.prompt || testResult.error}
                </pre>
              </div>
            )}
          </div>
        </Modal>
      )}

      <StagedPromptsPanel />

      {historyFor && (
        <HistoryDrawer
          kind="templates"
          id={historyFor.id}
          name={historyFor.name}
          onClose={() => setHistoryFor(null)}
          onReverted={fetchTemplates}
        />
      )}
    </div>
  );
}

export default TemplatesPage;
