import React, { useCallback, useEffect, useState } from 'react';
import { Box } from 'lucide-react';
import { PageHeader, Spinner } from '@void/components/ui';
import { usePluginApi } from '@void/contexts/PluginContext';
import { useSocketEvent } from '@void/hooks/useSocketEvent';
import StatusCard from '../components/StatusCard.jsx';
import RenderForm from '../components/RenderForm.jsx';
import RenderList from '../components/RenderList.jsx';
import { applyProgress } from '../lib/studio.js';

export default function BlenderPage() {
  const { request } = usePluginApi();
  const [status, setStatus] = useState(null);
  const [schema, setSchema] = useState(null);
  const [renders, setRenders] = useState(null);

  const loadStatus = useCallback(
    () =>
      request('/status', { failure: 'Could not check for Blender' }).then(data => {
        if (data) setStatus(data);
      }),
    [request]
  );

  const loadRenders = useCallback(
    () =>
      request('/renders', { failure: 'Could not load the renders' }).then(data => {
        if (data) setRenders(data.renders);
      }),
    [request]
  );

  useEffect(() => {
    loadStatus();
    loadRenders();
    request('/scenes', { failure: 'Could not load the scenes' }).then(data => {
      if (data) setSchema({ common: data.common, scenes: data.scenes, limits: data.limits });
    });
  }, [loadStatus, loadRenders, request]);

  // Frame progress is applied in place; any other status change reloads the list
  useSocketEvent('blender:render', payload => {
    if (payload?.progress) setRenders(current => applyProgress(current, payload));
    else loadRenders();
  });
  useSocketEvent('connect', loadRenders);

  return (
    <div className="space-y-6" data-testid="blender-page">
      <PageHeader
        icon={Box}
        title="Blender"
        description="Render small procedural scenes with Blender on this machine, headless: a rigged toon character, a bouncing shape or an extruded title, as a PNG still or a short MP4."
      />
      {!status ? (
        <Spinner center label="Looking for Blender" showLabel />
      ) : (
        <StatusCard status={status} onSaved={loadStatus} />
      )}
      {status && schema && (
        <RenderForm schema={schema} ready={status.blender.available} ffmpeg={status.ffmpeg} onCreated={loadRenders} />
      )}
      <RenderList renders={renders} schema={schema} onChanged={loadRenders} />
    </div>
  );
}
