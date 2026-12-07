import React from 'react';
import { useUI } from '../state/UIContext';

export const Toast: React.FC = () => {
  const ui = useUI();

  return (
    <div
      key={ui.toastNonce}
      id="toast"
      className={`toast lg-surface ${ui.toastMessage ? '' : 'hidden'}`}
      role="status"
      aria-live="polite"
    >
      {ui.toastMessage}
    </div>
  );
};
