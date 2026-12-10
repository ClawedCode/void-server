import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { getJson } from './api';
import { UnavailableNotice } from './ui';
import SplashCard from './SplashCard';
import OllamaCard from './OllamaCard';

const RuntimesTab = () => {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    const res = await getJson('/api/ai/runtimes');
    if (!mountedRef.current) return;
    setFailed(res.available !== false && !res.splash);
    setData(res);
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  if (!data) {
    return (
      <div className="flex items-center gap-2 text-[var(--color-text-secondary)]">
        <RefreshCw className="w-4 h-4 animate-spin" />
        Loading runtimes...
      </div>
    );
  }
  if (data.available === false) {
    // Docker: Splash and runtime control are unavailable, but Ollama status is still shown.
    return (
      <div className="space-y-6" data-testid="ai-runtimes">
        <UnavailableNotice reason={data.reason} />
        {data.ollama && <OllamaCard status={data.ollama} onChanged={refresh} docker />}
      </div>
    );
  }
  if (failed) {
    return (
      <div className="card text-sm text-[var(--color-error)]">
        Could not load runtimes. Check that void-server is running, then reload.
      </div>
    );
  }

  return (
    <div className="space-y-6" data-testid="ai-runtimes">
      <SplashCard status={data.splash} onChanged={refresh} />
      <OllamaCard status={data.ollama} onChanged={refresh} />
    </div>
  );
};

export default RuntimesTab;
