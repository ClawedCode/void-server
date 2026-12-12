import { createContext, useContext, useMemo } from 'react';
import toast from 'react-hot-toast';
import { createPluginApi, pluginApiPath } from '../utils/pluginApi.js';

/**
 * The plugin a page belongs to. PluginViewer wraps every plugin page in a PluginProvider for the
 * loaded plugin, so its client reads its mount and API paths at runtime instead of hardcoding them:
 * the owner can change the mount path (Plugins › Configure).
 */
const PluginContext = createContext(null);

export function PluginProvider({ plugin, children }) {
  const { name, mountPath } = plugin;
  const value = useMemo(() => {
    const apiPath = pluginApiPath(mountPath);
    const api = createPluginApi(apiPath, { notify: message => toast.error(message) });
    return { name, mountPath, apiPath, api };
  }, [name, mountPath]);
  return <PluginContext.Provider value={value}>{children}</PluginContext.Provider>;
}

// { name, mountPath, apiPath, api } of the plugin whose page this is
export const usePlugin = () => {
  const value = useContext(PluginContext);
  if (!value)
    throw new Error('usePlugin and usePluginApi work only inside a plugin page (PluginProvider)');
  return value;
};

// The plugin's request helper (createPluginApi in utils/pluginApi.js): url, fetch, json, request
export const usePluginApi = () => usePlugin().api;
