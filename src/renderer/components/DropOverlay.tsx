import React from 'react';
import { useUI } from '../state/UIContext';

export const DropOverlay: React.FC = () => {
  const ui = useUI();
  if (!ui.dragOverlayVisible) return null;

  return (
    <div id="drop-overlay" className="drop-overlay" aria-live="polite">
      <svg
        width="40"
        height="40"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
        <polyline points="17 8 12 3 7 8" />
        <line x1="12" y1="3" x2="12" y2="15" />
      </svg>
      <strong style={{ fontSize: 16, fontWeight: 600 }}>
        松开预检并导入插件包（.nmp）或 LX 音源脚本（.js）
      </strong>
    </div>
  );
};
