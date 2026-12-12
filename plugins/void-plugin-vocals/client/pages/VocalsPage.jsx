import React, { useCallback, useEffect, useState } from 'react';
import { MicVocal } from 'lucide-react';
import { PageHeader, Spinner } from '@void/components/ui';
import { usePluginApi } from '@void/contexts/PluginContext';
import { useSocketEvent } from '@void/hooks/useSocketEvent';
import EnginesCard from '../components/EnginesCard.jsx';
import TakeForm from '../components/TakeForm.jsx';
import TakeList from '../components/TakeList.jsx';

export default function VocalsPage() {
  const { request } = usePluginApi();
  const [engines, setEngines] = useState(null);
  const [settings, setSettings] = useState(null);
  const [takes, setTakes] = useState(null);

  const loadEngines = useCallback(
    () =>
      request('/engines', { failure: 'Could not check the speech engines' }).then(data => {
        if (!data) return;
        setEngines(data.engines);
        setSettings(data.settings);
      }),
    [request]
  );

  const loadTakes = useCallback(
    () =>
      request('/takes', { failure: 'Could not load the takes' }).then(data => {
        if (data) setTakes(data.takes);
      }),
    [request]
  );

  useEffect(() => {
    loadEngines();
    loadTakes();
  }, [loadEngines, loadTakes]);

  // Status changes of takes, and a catch-up after the socket reconnects
  useSocketEvent(['vocals:take', 'connect'], loadTakes);

  return (
    <div className="space-y-6" data-testid="vocals-page">
      <PageHeader
        icon={MicVocal}
        title="Vocals"
        description="Speak text with a speech engine on this machine, or sing it: a vocoder plays the speech through a synth chord, a note sequence or a track from your audio library."
      />
      {!engines ? (
        <Spinner center label="Checking the speech engines" showLabel />
      ) : (
        <>
          <EnginesCard engines={engines} settings={settings} onSaved={loadEngines} />
          <TakeForm engines={engines.filter(e => e.available)} onCreated={loadTakes} />
        </>
      )}
      <TakeList takes={takes} onChanged={loadTakes} />
    </div>
  );
}
