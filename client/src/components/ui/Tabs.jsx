import React, { useId, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { nextTabIndex } from './keyNav';

// Tablist with roving tabindex: one tab is in the Tab order, arrow keys move between tabs (and
// select them), Home/End jump to the ends. Three ways to hold the selection:
//   controlled:  <Tabs tabs={…} value={tab} onChange={setTab} />
//   URL-synced:  <Tabs tabs={…} urlParam="tab" />  (?tab=<id>; the first tab is the bare URL)
//   internal:    <Tabs tabs={…} defaultValue="b" />
// children, when given, render the active panel: a node, or a function of the active tab id.
function Tabs({
  tabs,
  value,
  onChange,
  defaultValue,
  urlParam,
  orientation = 'horizontal',
  label,
  children,
  className = '',
  testId = 'tabs',
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const fallback = defaultValue ?? tabs[0]?.id;
  const [internal, setInternal] = useState(fallback);
  const refs = useRef([]);
  const baseId = useId();

  const active = urlParam
    ? (searchParams.get(urlParam) ?? fallback)
    : value !== undefined
      ? value
      : internal;
  const activeIndex = tabs.findIndex(t => t.id === active);
  const focusIndex = activeIndex >= 0 ? activeIndex : 0;

  const select = id => {
    if (urlParam) {
      setSearchParams(
        prev => {
          const next = new URLSearchParams(prev);
          if (id === fallback) next.delete(urlParam);
          else next.set(urlParam, id);
          return next;
        },
        { replace: true }
      );
    } else if (value === undefined) {
      setInternal(id);
    }
    onChange?.(id);
  };

  const onKeyDown = (event, index) => {
    const next = nextTabIndex(event.key, index, tabs.length, {
      orientation,
      isDisabled: i => Boolean(tabs[i].disabled),
    });
    if (next === null) return;
    event.preventDefault();
    refs.current[next]?.focus();
    if (next !== index) select(tabs[next].id);
  };

  const vertical = orientation === 'vertical';
  const tabId = id => `${baseId}-tab-${id}`;
  const panel = typeof children === 'function' ? children(active) : children;

  return (
    <div className={`${vertical ? 'flex gap-4 ' : ''}min-w-0 ${className}`} data-testid={testId}>
      <div
        role="tablist"
        aria-label={label}
        aria-orientation={orientation}
        className={
          vertical
            ? 'flex flex-col border-r border-border'
            : 'flex border-b border-border overflow-x-auto'
        }
      >
        {tabs.map((tab, index) => {
          const selected = index === activeIndex;
          const Icon = tab.icon;
          const edge = vertical ? 'border-r-2 -mr-px' : 'border-b-2 -mb-px';
          return (
            <button
              key={tab.id}
              ref={el => {
                refs.current[index] = el;
              }}
              type="button"
              role="tab"
              id={tabId(tab.id)}
              aria-selected={selected}
              aria-controls={panel !== undefined ? `${baseId}-panel` : undefined}
              tabIndex={index === focusIndex ? 0 : -1}
              disabled={tab.disabled}
              onClick={() => select(tab.id)}
              onKeyDown={event => onKeyDown(event, index)}
              data-testid={tab.testId ?? `tab-${tab.id}`}
              className={`px-4 py-2 min-h-[44px] sm:min-h-0 font-medium whitespace-nowrap flex items-center gap-2 transition-colors ${edge} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 ${
                selected
                  ? 'text-primary border-primary'
                  : 'text-text-secondary border-transparent hover:text-text-primary'
              }`}
            >
              {Icon && <Icon className="w-4 h-4" aria-hidden="true" />}
              {tab.label}
            </button>
          );
        })}
      </div>
      {panel !== undefined && (
        <div
          role="tabpanel"
          id={`${baseId}-panel`}
          aria-labelledby={activeIndex >= 0 ? tabId(tabs[activeIndex].id) : undefined}
          tabIndex={0}
          className={`focus-visible:outline-none ${vertical ? 'flex-1 min-w-0' : 'pt-4'}`}
        >
          {panel}
        </div>
      )}
    </div>
  );
}

export default Tabs;
