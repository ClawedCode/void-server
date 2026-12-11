import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { apiJson } from '../../utils/api';

// Conversation folding settings: on/off and the history budget in (estimated) tokens.
const FoldSettings = () => {
  const [folding, setFolding] = useState(null);
  const [budget, setBudget] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    apiJson('/api/chat/settings')
      .then(data => {
        setFolding(data.settings.folding);
        setBudget(String(data.settings.folding.budgetTokens));
      })
      .catch(err => toast.error(`Chat settings: ${err.message}`));
  }, []);

  const save = async patch => {
    setSaving(true);
    const data = await apiJson('/api/chat/settings', {
      method: 'PUT',
      body: { folding: patch },
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    setSaving(false);
    if (!data) return;
    setFolding(data.settings.folding);
    setBudget(String(data.settings.folding.budgetTokens));
    toast.success('Chat settings saved');
  };

  if (!folding) return null;

  const budgetValue = Number(budget);
  const budgetChanged = budget !== String(folding.budgetTokens);

  return (
    <div className="flex flex-wrap items-end gap-4" data-testid="chat-fold-settings">
      <label
        className="flex items-center gap-2 text-sm text-text-primary"
        data-testid="chat-fold-enabled-toggle"
      >
        <input
          type="checkbox"
          checked={folding.enabled}
          disabled={saving}
          onChange={e => save({ enabled: e.target.checked })}
        />
        Summarise earlier messages in long chats
      </label>
      <div>
        <label className="block text-xs text-text-secondary mb-1" htmlFor="chat-fold-budget">
          History budget (tokens)
        </label>
        <div className="flex gap-2">
          <input
            id="chat-fold-budget"
            type="number"
            min={1000}
            step={500}
            value={budget}
            disabled={saving}
            onChange={e => setBudget(e.target.value)}
            className="form-input text-sm w-32"
            data-testid="chat-fold-budget-input"
          />
          <button
            type="button"
            className="btn btn-secondary text-sm"
            disabled={saving || !budgetChanged || !Number.isInteger(budgetValue)}
            onClick={() => save({ budgetTokens: budgetValue })}
            data-testid="chat-fold-budget-save"
          >
            Save
          </button>
        </div>
      </div>
      <p className="text-xs text-text-tertiary basis-full">
        When a chat&apos;s history passes the budget, its oldest messages are summarised into a
        recollection. The recent messages are always sent as written.
      </p>
    </div>
  );
};

export default FoldSettings;
