import React, { useState } from 'react';
import { ChevronRight, ChevronDown } from 'lucide-react';

function JsonItem({ keyName, value, depth = 0, isLast = true }) {
  const [collapsed, setCollapsed] = useState(false);

  const isObject = value !== null && typeof value === 'object' && !Array.isArray(value);
  const isArray = Array.isArray(value);
  const isContainer = isObject || isArray;

  const count = isArray ? value.length : isObject ? Object.keys(value).length : 0;
  const labelType = isArray ? `array {${count}}` : `object {${count}}`;

  if (isContainer) {
    const entries = isArray ? value.map((v, i) => [i, v]) : Object.entries(value);

    return (
      <div className="font-mono text-xs leading-relaxed">
        <div
          onClick={() => setCollapsed(!collapsed)}
          className="inline-flex items-center gap-1 cursor-pointer hover:bg-zinc-100 dark:hover:bg-zinc-800/80 rounded px-1 -ml-1 select-none"
        >
          <span className="text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200">
            {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
          </span>
          {keyName !== undefined && (
            <span className="font-semibold text-zinc-800 dark:text-zinc-200 mr-1">
              {keyName}:
            </span>
          )}
          <span className="text-zinc-400 dark:text-zinc-500 font-normal text-[11px]">
            {labelType}
          </span>
        </div>

        {!collapsed && (
          <div className="pl-4 border-l border-zinc-200 dark:border-zinc-800 ml-1.5 my-0.5 space-y-0.5">
            {entries.length === 0 ? (
              <span className="text-zinc-400 dark:text-zinc-500 italic text-[11px] pl-2">
                {isArray ? 'empty array' : 'empty object'}
              </span>
            ) : (
              entries.map(([k, v], idx) => (
                <JsonItem
                  key={k}
                  keyName={isArray ? undefined : k}
                  value={v}
                  depth={depth + 1}
                  isLast={idx === entries.length - 1}
                />
              ))
            )}
          </div>
        )}
      </div>
    );
  }

  // Primitive values rendering
  let valueNode = null;
  if (typeof value === 'string') {
    valueNode = (
      <span className="text-emerald-700 dark:text-emerald-400 break-words whitespace-pre-wrap select-text">
        "{value}"
      </span>
    );
  } else if (typeof value === 'number') {
    valueNode = (
      <span className="text-amber-600 dark:text-amber-400 font-medium select-text">
        {value}
      </span>
    );
  } else if (typeof value === 'boolean') {
    valueNode = (
      <span className="text-purple-600 dark:text-purple-400 font-medium select-text">
        {String(value)}
      </span>
    );
  } else if (value === null) {
    valueNode = (
      <span className="text-rose-500 italic select-text">null</span>
    );
  } else if (value === undefined) {
    valueNode = (
      <span className="text-zinc-400 italic select-text">undefined</span>
    );
  } else {
    valueNode = (
      <span className="text-zinc-700 dark:text-zinc-300 select-text">
        {String(value)}
      </span>
    );
  }

  return (
    <div className="font-mono text-xs leading-relaxed flex items-start flex-wrap gap-x-1 pl-4">
      {keyName !== undefined && (
        <span className="font-semibold text-zinc-800 dark:text-zinc-200 select-text">
          {keyName}:
        </span>
      )}
      {valueNode}
      {!isLast && <span className="text-zinc-400 select-none">,</span>}
    </div>
  );
}

export default function JsonTreeView({ data }) {
  let parsed = data;
  let isJson = false;

  if (typeof data === 'object' && data !== null) {
    parsed = data;
    isJson = true;
  } else if (typeof data === 'string') {
    const trimmed = data.trim();
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try {
        parsed = JSON.parse(data);
        isJson = true;
      } catch {
        isJson = false;
      }
    }
  }

  if (!isJson) {
    return (
      <pre className="text-xs font-mono p-4 whitespace-pre-wrap text-zinc-800 dark:text-zinc-200 select-text bg-white dark:bg-zinc-900">
        {typeof data === 'object' ? JSON.stringify(data, null, 2) : String(data || '')}
      </pre>
    );
  }

  return (
    <div className="p-4 bg-white dark:bg-zinc-900 overflow-auto max-h-[60vh] select-text">
      <JsonItem value={parsed} isLast={true} />
    </div>
  );
}
