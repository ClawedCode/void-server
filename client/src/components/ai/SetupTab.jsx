import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { getJson } from './api';
import RecommendationCard from './RecommendationCard';
import AssignmentsCard from './AssignmentsCard';

const SetupTab = ({ onNavigate }) => {
  const [system, setSystem] = useState(null);
  const [presets, setPresets] = useState({});
  const [assignments, setAssignments] = useState({});
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    const [sys, pre] = await Promise.all([getJson('/api/ai/system'), getJson('/api/ai/presets')]);
    if (!mountedRef.current) return;
    setFailed(!sys.recommendation || !pre.presets);
    setSystem(sys.recommendation ? sys : null);
    setPresets(pre.presets || {});
    setAssignments(pre.assignments || {});
    setLoading(false);
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-[var(--color-text-secondary)]">
        <RefreshCw className="w-4 h-4 animate-spin" />
        Loading AI setup...
      </div>
    );
  }

  return (
    <div className="space-y-6" data-testid="ai-setup">
      {failed && (
        <div className="card text-sm text-[var(--color-error)]">
          Could not load the AI setup. Check that void-server is running, then reload.
        </div>
      )}
      {system && <RecommendationCard system={system} onNavigate={onNavigate} onApplied={refresh} />}
      <AssignmentsCard presets={presets} assignments={assignments} onSaved={refresh} />
    </div>
  );
};

export default SetupTab;
