import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { DesktopClient } from '../../shared';
import type { AppUpdateRelease, AppUpdateState } from '../../shared/updates';
import { useDesktopClient } from '../client';
import { useUI } from '../state/UIContext';

const UpdatesContext = createContext<{ state?: AppUpdateState; checking: boolean; check: () => Promise<void> } | null>(null);

export function AppUpdatesProvider({ children }: { children: React.ReactNode }) {
  const client = useDesktopClient();
  const { showToast } = useUI();
  const [state, setState] = useState<AppUpdateState>();
  const [checking, setChecking] = useState(false);
  const [dismissed, setDismissed] = useState<string>();
  const updates = client.updates;

  useEffect(() => {
    if (!updates) return;
    let active = true;
    let receivedEvent = false;
    const unsubscribe = client.subscribe('updates.changed', (next) => {
      receivedEvent = true;
      setState(next);
    });
    void updates.read().then((result) => {
      if (active && !receivedEvent && result.ok) setState(result.data);
    });
    return () => { active = false; unsubscribe(); };
  }, [client, updates]);

  async function check(onError?: (message: string) => void) {
    if (!updates || checking) return;
    setChecking(true);
    try {
      const result = await updates.check();
      if (!result.ok) {
        if (onError) onError(result.error.message);
        else showToast(result.error.message);
        return;
      }
      setState(result.data);
      setDismissed(undefined);
      if (!result.data.release) showToast('当前已是最新版本');
    } finally { setChecking(false); }
  }

  const release = state?.release;
  return (
    <UpdatesContext.Provider value={updates ? { state, checking, check } : null}>
      {children}
      {updates && state && release && (release.forceUpdate || release.id !== dismissed) && (
        <AppUpdateDialog key={release.id} state={state} release={release} onDismiss={() => setDismissed(release.id)}
          updates={updates} checking={checking} check={check} />
      )}
    </UpdatesContext.Provider>
  );
}

export function AppUpdateSettings() {
  const updates = useContext(UpdatesContext);
  if (!updates) return null;
  const { state, checking, check } = updates;
  return (
    <section>
      <div className="set-sec-head"><span className="set-group-title">应用更新</span></div>
      <div className="set-card">
        <div className="set-row">
          <div>
            <div className="set-row-title">NoraMusic</div>
            <div className="set-row-sub">当前版本 {state ? `v${state.currentVersion}` : '读取中…'}</div>
          </div>
          <button type="button" className="btn" disabled={checking} onClick={() => void check()}>
            {checking ? '正在检查…' : '检查更新'}
          </button>
        </div>
      </div>
    </section>
  );
}

function AppUpdateDialog({ state, release, onDismiss, updates, checking, check }: {
  state: AppUpdateState;
  release: AppUpdateRelease;
  onDismiss: () => void;
  updates: NonNullable<DesktopClient['updates']>;
  checking: boolean;
  check: (onError: (message: string) => void) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [pending, setPending] = useState(false);
  const [requestError, setRequestError] = useState<string>();
  const downloading = state.phase === 'downloading';
  const busy = checking || pending || downloading || state.phase === 'verifying' || state.phase === 'opening';
  const error = requestError || state.error;
  const status = {
    idle: '',
    downloading: state.retrying || `正在下载 · ${Math.floor(100 * state.downloadedBytes / release.sizeBytes)}%`,
    verifying: '正在校验 SHA256…',
    opening: '正在打开安装器…',
    opened: '安装器已打开，请按提示完成更新。',
    error: '',
  }[state.phase];

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);

  async function download() {
    setPending(true);
    setRequestError(undefined);
    try {
      const result = await updates.install({ id: release.id });
      if (!result.ok) setRequestError(result.error.message);
    } finally { setPending(false); }
  }

  async function stop(action: 'cancel' | 'quit') {
    const result = await updates[action]({ id: release.id });
    if (!result.ok) setRequestError(result.error.message);
  }

  return (
    <dialog ref={dialog} className="modal-card lg-surface app-update-dialog" aria-labelledby="app-update-title"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        if (!release.forceUpdate && !busy) onDismiss();
      }}>
      <h2 id="app-update-title">NoraMusic v{release.latestVersion}</h2>
      {release.forceUpdate && (
        <p>此版本必须更新才能继续使用。{release.minSupportedVersion && `最低支持版本为 v${release.minSupportedVersion}。`}</p>
      )}
      <div className="app-update-notes">{release.changelog || '此版本暂无更新说明。'}</div>
      {(state.phase !== 'idle' || pending) && (
        <>
          <progress aria-label="安装包下载进度" max={release.sizeBytes} value={state.downloadedBytes} />
          {status && <p role="status">{status}</p>}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="app-update-actions">
        {release.forceUpdate ? <button type="button" className="btn" onClick={() => void stop('quit')}>
          退出应用
        </button> : !downloading && <button type="button" className="btn" onClick={onDismiss} disabled={busy}>
          {state.phase === 'opened' ? '关闭' : '稍后再说'}
        </button>}
        {error && <button type="button" className="btn" disabled={busy} onClick={() => void check(setRequestError)}>
          {checking ? '正在检查…' : '重新检查'}
        </button>}
        {downloading ? <button type="button" className="btn" onClick={() => void stop('cancel')}>
          取消下载
        </button> : <button type="button" className="btn primary" disabled={busy} onClick={() => void download()}>
          {error || state.phase === 'opened' ? '重新下载' : '下载并安装'}
        </button>}
      </div>
    </dialog>
  );
}
