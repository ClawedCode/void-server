import { Suspense, useState } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { pluginModules } from 'virtual:plugins';
import { ErrorBoundary, Spinner } from '../ui';
import { findPluginComponent } from '../../lib/pluginComponent';
import { lazyWithReload } from '../../lib/lazyWithReload';
import SystemHealthCard from '../health/SystemHealthCard';
import NetworkExposureWidget from '../exposure/NetworkExposureWidget';
import { FirstStepsWidget, HeroWidget, ReadyWidget, ServiceStatusWidget } from './coreWidgets';

// One dashboard widget's content, contained: a widget whose code fails to load or throws while rendering
// shows a small error card in its own cell, and the rest of the dashboard keeps working.

// Component per core widget id (config/dashboardWidgets.js)
const CORE_WIDGET_COMPONENTS = {
  hero: HeroWidget,
  services: ServiceStatusWidget,
  health: SystemHealthCard,
  exposure: NetworkExposureWidget,
  ready: ReadyWidget,
  tips: FirstStepsWidget,
};

const lazyWidgets = new Map(); // "<plugin>:<component>" -> lazy component, so re-renders never reload it

const WidgetNotice = ({ title, message, tone = 'warning', children, testId }) => (
  <div className="card space-y-2" role="alert" data-testid={testId}>
    <div className="flex items-start gap-2">
      <AlertTriangle
        className={`w-4 h-4 mt-0.5 flex-shrink-0 ${tone === 'error' ? 'text-error' : 'text-warning'}`}
        aria-hidden="true"
      />
      <div className="min-w-0">
        <p className="text-sm font-semibold text-text-primary">{title}</p>
        <p className="text-xs text-text-secondary break-words">{message}</p>
      </div>
    </div>
    {children}
  </div>
);

const resolvePluginWidget = widget => {
  const cacheKey = `${widget.plugin.name}:${widget.component}`;
  if (lazyWidgets.has(cacheKey)) return lazyWidgets.get(cacheKey);
  const found = findPluginComponent(pluginModules[widget.plugin.name], widget.component);
  // A failed download can be retried from the error card (lazyWithReload swaps in a fresh import)
  const Component = found?.load ? lazyWithReload(found.load) : found?.component || null;
  if (Component) lazyWidgets.set(cacheKey, Component);
  return Component;
};

// Plugin widgets render inside a card carrying the manifest title; the component gets { plugin } (the
// loaded-plugin entry: name, mountPath, ...) to build its links and API paths from.
const PluginWidget = ({ widget }) => {
  // Held in state like PluginViewer's page component (the lazy wrapper is cached per plugin and name too)
  const [Component] = useState(() => resolvePluginWidget(widget));
  if (!Component) {
    return (
      <WidgetNotice
        title={widget.title}
        message={
          pluginModules[widget.plugin.name]
            ? `The plugin's client does not export ${widget.component}.`
            : 'This plugin was installed after the client was built. Rebuild the client to show its widget.'
        }
        testId={`dashboard-widget-missing-${widget.key}`}
      />
    );
  }
  return (
    <section className="card" aria-label={widget.title}>
      <h3 className="text-sm font-semibold text-text-primary mb-3">{widget.title}</h3>
      <Suspense fallback={<Spinner label={`Loading ${widget.title}`} />}>
        <Component plugin={widget.plugin} />
      </Suspense>
    </section>
  );
};

export default function WidgetBody({ widget }) {
  const Core = widget.source === 'core' ? CORE_WIDGET_COMPONENTS[widget.id] : null;
  return (
    <ErrorBoundary
      fallback={({ error, reset }) => (
        <WidgetNotice
          title={`${widget.title} could not be shown`}
          message={error?.message || 'The widget hit an error.'}
          tone="error"
          testId={`dashboard-widget-error-${widget.key}`}
        >
          <button
            type="button"
            className="btn btn-secondary btn-sm inline-flex items-center gap-1"
            onClick={reset}
            data-testid={`dashboard-widget-retry-${widget.key}`}
          >
            <RotateCcw className="w-3 h-3" aria-hidden="true" />
            Try again
          </button>
        </WidgetNotice>
      )}
    >
      {widget.source === 'core' ? Core && <Core /> : <PluginWidget widget={widget} />}
    </ErrorBoundary>
  );
}
