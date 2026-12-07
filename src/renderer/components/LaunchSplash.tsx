import React, { useEffect } from 'react';
import { useUI } from '../state/UIContext';

export const LaunchSplash: React.FC = () => {
  const ui = useUI();

  useEffect(() => {
    if (!ui.splashVisible) return;
    const t = setTimeout(() => {
      ui.dismissSplash();
    }, 1550);
    return () => clearTimeout(t);
  }, [ui.splashVisible, ui.dismissSplash]);

  return (
    <div
      id="launch-splash"
      className={`launch-splash ${ui.splashVisible ? 'playing' : 'done'}`}
      onClick={ui.dismissSplash}
      title="点击跳过启动动画"
      aria-hidden={!ui.splashVisible}
    >
      <div className="launch-bloom" />
      <div className="launch-center">
        <div className="launch-emblem">
          <span className="launch-ring r1" />
          <span className="launch-ring r2" />
          <div className="launch-icon">
            <img className="launch-logo-img" src="/assets/brand/logo.svg" alt="" />
          </div>
        </div>
        <div className="launch-wordmark">NoraMusic</div>
        <div className="launch-bar">
          <div className="launch-bar-fill" />
        </div>
      </div>
    </div>
  );
};
