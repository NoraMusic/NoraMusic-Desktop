import React, { useEffect, useRef, useState } from 'react';
import { AI_PROVIDERS, type AiMessage, type AiState } from '../../shared/remoteSettings';
import { useCapabilities, useDesktopClient, useDesktopSettings, usePlayerSnapshot } from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';
import { CloseIcon } from './Icons';

const SUGGESTIONS = ['推荐与当前曲目风格相近的歌曲', '解读这首歌的编曲与情绪', '推荐适合的 10 段 EQ 方案'];

export function AiAssistant() {
  const client = useDesktopClient();
  const available = useCapabilities().aiAssistant;
  const settings = useDesktopSettings();
  const track = usePlayerSnapshot().track;
  const ui = useUI();
  const nav = useNavigation();
  const [ready, setReady] = useState<AiState>();
  const [prompt, setPrompt] = useState('');
  const [history, setHistory] = useState<AiMessage[]>([]);
  const [pending, setPending] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const log = useRef<HTMLDivElement>(null);
  const provider = AI_PROVIDERS.find(({ id }) => id === settings.aiProvider)!;

  useEffect(() => {
    let mounted = true;
    if (available) void client.ai.read().then((result) => {
      if (!mounted) return;
      if (result.ok) setReady(result.data);
      else setError(result.error.message);
    });
    return () => { mounted = false; };
  }, [available, client]);
  useEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight; }, [history, pending, busy]);

  const ask = async (value: string) => {
    const content = value.trim();
    if (!ready?.configured || busy || !content) return;
    const message: AiMessage = { role: 'user', content };
    const previous: AiMessage[] = [];
    let length = content.length;
    for (let index = history.length - 2; index >= 0 && previous.length < 20; index -= 2) {
      length += history[index].content.length + history[index + 1].content.length;
      if (length > 100_000) break;
      previous.unshift(history[index], history[index + 1]);
    }
    setBusy(true); setPending(content); setPrompt(''); setError('');
    try {
      const result = await client.ai.chat([...previous, message]);
      if (result.ok) {
        setHistory((state) => [...state, message, result.data]);
        setPending('');
      } else setError(result.error.message);
    } finally { setBusy(false); }
  };

  return <>
    <div className="set-sec-head">
      <h3 style={{ margin: 0 }}>Nora AI 音乐助手</h3>
      <button type="button" className="ic-btn" onClick={ui.closeModal} aria-label="关闭弹窗"><CloseIcon size={14} /></button>
    </div>
    <div className="perm-box" style={{ margin: '10px 0 12px' }}>
      <div>当前曲目：{track ? `${track.title} · ${track.artistText}` : '未在播放'}</div>
      {!available ? <div className="set-row-sub">AI 对话需在桌面应用中操作。</div> : <div className="set-row-sub">
        {ready?.configured ? `${provider.name} · ${settings.aiModel || provider.defaultModel}。发送消息时会附上当前曲目和音效摘要。`
          : ready ? '请先配置模型和 API Key。' : error ? '无法读取配置。' : '正在读取 AI 配置…'}
      </div>}
    </div>
    {available && <div className="chips" style={{ marginBottom: 10 }}>
      {ready?.configured && SUGGESTIONS.map((suggestion) =>
        <button key={suggestion} type="button" className="var-chip" disabled={busy} onClick={() => void ask(suggestion)}>{suggestion}</button>)}
      <button type="button" className="var-chip" onClick={() => { ui.closeModal(); nav.openSettingsTab('ai'); }}>配置 AI 服务</button>
    </div>}
    {(history.length > 0 || pending) && <div ref={log} role="log" aria-label="AI 对话" style={{ maxHeight: 300, overflowY: 'auto', overflowWrap: 'anywhere' }}>
      {[...history, ...(pending ? [{ role: 'user' as const, content: pending }] : [])].map((message, index) =>
        <div key={index} className="perm-box" style={{ marginBottom: 8 }}>
          <strong>{message.role === 'user' ? '你' : 'AI 助手'}</strong>
          <div style={{ whiteSpace: 'pre-wrap' }}>{message.content}</div>
        </div>)}
    </div>}
    {busy && <p role="status">AI 助手正在回复…</p>}
    {error && <div role="alert" className="set-row-sub" style={{ marginBlock: 8 }}>
      {error} {pending && <button type="button" className="btn" onClick={() => void ask(pending)}>重试</button>}
    </div>}
    {ready?.configured && <form className="dir-input-row" onSubmit={(event) => { event.preventDefault(); void ask(prompt); }}>
      <input className="input" aria-label="给 AI 助手的消息" placeholder="例如：推荐雨夜通勤时听的歌" maxLength={4000}
        value={prompt} disabled={busy} onChange={(event) => setPrompt(event.target.value)} />
      <button type="submit" className="btn primary" disabled={busy || !prompt.trim()}>发送</button>
    </form>}
  </>;
}
