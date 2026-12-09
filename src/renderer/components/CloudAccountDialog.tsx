import { useState } from 'react';
import { useCapabilities, useDesktopClient, useDesktopSettings } from '../client';
import { useCloud } from '../client/useCloud';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';
import { CloseIcon } from './Icons';

export function CloudAccountDialog() {
  const client = useDesktopClient();
  const available = useCapabilities().cloudSync;
  const { cloudServerUrl } = useDesktopSettings();
  const cloud = useCloud();
  const nav = useNavigation();
  const ui = useUI();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const goToSettings = () => { ui.closeModal(); nav.openSettingsTab('cloud'); };
  const authenticate = async () => {
    setBusy(true); setError('');
    try {
      const result = mode === 'register'
        ? await client.cloud.register({ email, password, inviteCode }) : await client.cloud.signIn({ email, password });
      if (result.ok) { setPassword(''); setInviteCode(''); }
      else setError(result.error.message);
    } finally { setBusy(false); }
  };
  const signOut = async () => {
    setBusy(true); setError('');
    try {
      const result = await client.cloud.signOut();
      if (!result.ok) setError(result.error.message);
    } finally { setBusy(false); }
  };
  return <>
    <div className="set-sec-head">
      <h3 style={{ margin: 0 }}>云账号</h3>
      <button type="button" className="ic-btn" onClick={ui.closeModal} aria-label="关闭弹窗"><CloseIcon size={14} /></button>
    </div>
    {!available ? <p>云账号需在桌面应用中操作。</p> : !cloudServerUrl ? <>
      <p>请先保存一台 NoraMusic 云服务器。</p>
      <button type="button" className="btn primary" onClick={goToSettings}>配置服务器</button>
    </> : cloud.account ? <div className="dir-box">
      <div>
        <strong>{cloud.account.nickname || cloud.account.email}</strong>
        {cloud.account.nickname && <div className="set-row-sub">{cloud.account.email}</div>}
        <div className="set-row-sub">{cloudServerUrl}</div>
      </div>
      {!cloud.sessionPersistent && <div className="set-row-sub">登录状态仅保留到应用退出。</div>}
      <div className="dir-input-row">
        <button type="button" className="btn" disabled={busy} onClick={() => void signOut()}>{busy ? '正在退出…' : '退出登录'}</button>
        <button type="button" className="btn primary" onClick={goToSettings}>云同步设置</button>
      </div>
    </div> : <form className="dir-box" onSubmit={(event) => { event.preventDefault(); if (!busy) void authenticate(); }}>
      <div className="set-row-sub">服务器 · {cloudServerUrl}</div>
      {cloudServerUrl.startsWith('http:') && <div className="set-row-sub">此局域网地址使用 HTTP。请在可信网络登录。</div>}
      <div className="seg-control" aria-label="账号操作">
        {(['login', 'register'] as const).map((action) => <button key={action} type="button" disabled={busy}
          className={`seg-tab ${mode === action ? 'active' : ''}`} aria-pressed={mode === action}
          onClick={() => { setPassword(''); setInviteCode(''); setError(''); setMode(action); }}>
          {action === 'login' ? '登录' : '邀请码注册'}
        </button>)}
      </div>
      <label>邮箱<input className="input" type="email" autoComplete="username" value={email} maxLength={254} required
        disabled={busy} onChange={(event) => setEmail(event.target.value)} /></label>
      <label>密码<input className="input" type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
        value={password} required maxLength={256} disabled={busy} onChange={(event) => setPassword(event.target.value)} /></label>
      {mode === 'register' && <label>邀请码<input className="input" value={inviteCode} maxLength={512} autoComplete="off" required
        disabled={busy} onChange={(event) => setInviteCode(event.target.value)} /></label>}
      <div className="set-row-sub">登录后会按云同步设置合并此设备的收藏、歌单或订阅。</div>
      <div className="dir-input-row">
        <button type="button" className="btn" onClick={goToSettings}>更换服务器</button>
        <button type="submit" className="btn primary" disabled={busy}>{busy ? '正在提交…' : mode === 'login' ? '登录云账号' : '注册云账号'}</button>
      </div>
    </form>}
    {error && <p role="alert" className="set-row-sub">{error}</p>}
  </>;
}
