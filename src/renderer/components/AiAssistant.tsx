import React, { useEffect, useRef, useState } from 'react';
import {
  AI_PROVIDERS,
  type AiMessage,
  type AiPlaylistCard,
  type AiState,
  type AiToolExecution,
  type AiTrackCard,
} from '../../shared/remoteSettings';
import { useCapabilities, useDesktopClient, useDesktopSettings, usePlayerSnapshot } from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';
import { CloseIcon } from './Icons';

const SUGGESTIONS = [
  '随机播放我最近常听的歌',
  '找几首和当前歌曲风格相似的歌',
  '帮我搜索周杰伦的热门歌曲',
  '查看当前歌曲的歌词并解读',
  '为这首歌调一套 10 段 EQ 音效',
  '检查当前曲目音质和音源状态',
  '开启桌面歌词并切换深色主题',
  '30 分钟后自动暂停播放',
];

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | undefined {
  if (typeof window === 'undefined') return undefined;
  const w = window as unknown as Record<string, unknown>;
  return (w.SpeechRecognition ?? w.webkitSpeechRecognition) as (new () => SpeechRecognitionLike) | undefined;
}

function stripMarkdownForSpeech(text: string): string {
  return text.replace(/\*\*/g, '').replace(/[#`>]/g, '').trim();
}

function formatDuration(ms?: number): string {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return '';
  const totalSec = Math.floor(ms / 1000);
  return `${Math.floor(totalSec / 60)}:${String(totalSec % 60).padStart(2, '0')}`;
}

function renderFormattedText(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*\n]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export function AiAssistant() {
  const client = useDesktopClient();
  const available = useCapabilities().aiAssistant;
  const settings = useDesktopSettings();
  const player = usePlayerSnapshot();
  const track = player.track;
  const ui = useUI();
  const nav = useNavigation();
  const { aiHistory: history, setAiHistory: setHistory } = ui;

  const [ready, setReady] = useState<AiState>();
  const [prompt, setPrompt] = useState('');
  const [pendingUser, setPendingUser] = useState('');
  const [streamText, setStreamText] = useState('');
  const [streamTools, setStreamTools] = useState<AiToolExecution[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [expandedLyrics, setExpandedLyrics] = useState<Record<string, boolean>>({});
  const [speaking, setSpeaking] = useState(false);
  const [listening, setListening] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  const activeTurnIdRef = useRef<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const provider = AI_PROVIDERS.find(({ id }) => id === settings.aiProvider)!;

  const stopSpeech = () => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window && window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
    setSpeaking(false);
  };

  const speakText = (raw: string) => {
    const clean = stripMarkdownForSpeech(raw);
    if (!clean) return;
    if (typeof window === 'undefined' || !('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
      ui.showToast('当前系统环境不支持语音朗读');
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(clean.slice(0, 2000));
    utterance.lang = 'zh-CN';
    utterance.onend = () => setSpeaking(false);
    utterance.onerror = () => setSpeaking(false);
    setSpeaking(true);
    window.speechSynthesis.speak(utterance);
  };

  const toggleVoiceInput = () => {
    if (listening) {
      recognitionRef.current?.stop();
      recognitionRef.current = null;
      setListening(false);
      return;
    }
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      ui.showToast('当前环境暂不支持语音识别，请直接输入文字指令');
      return;
    }
    try {
      const rec = new Ctor();
      rec.lang = 'zh-CN';
      rec.continuous = false;
      rec.interimResults = true;
      rec.onresult = (event) => {
        let transcript = '';
        for (let i = 0; i < event.results.length; i++) {
          transcript += event.results[i]?.[0]?.transcript ?? '';
        }
        if (transcript.trim()) setPrompt(transcript.trim());
      };
      rec.onerror = () => {
        setListening(false);
        recognitionRef.current = null;
        ui.showToast('语音识别失败或麦克风不可用');
      };
      rec.onend = () => {
        setListening(false);
        recognitionRef.current = null;
      };
      recognitionRef.current = rec;
      setListening(true);
      rec.start();
    } catch {
      setListening(false);
      recognitionRef.current = null;
      ui.showToast('无法启动语音识别');
    }
  };

  useEffect(() => () => {
    recognitionRef.current?.stop();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window && window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    if (available) {
      void client.ai.read().then((result) => {
        if (!mounted) return;
        if (result.ok) setReady(result.data);
        else setError(result.error.message);
      });
    }
    return () => { mounted = false; };
  }, [available, client]);

  useEffect(() => {
    if (!available) return;
    return client.subscribe('ai.stream', (event) => {
      if (!activeTurnIdRef.current || event.turnId !== activeTurnIdRef.current) return;
      if (event.type === 'delta') {
        setStreamText((prev) => prev + event.text);
      } else if (event.type === 'tool_start') {
        setStreamTools((prev) => [...prev, event.tool]);
      } else if (event.type === 'tool_end') {
        setStreamTools((prev) => {
          const idx = prev.findIndex((t) => t.id === event.tool.id);
          if (idx === -1) return [...prev, event.tool];
          const copy = [...prev];
          copy[idx] = event.tool;
          return copy;
        });
      } else if (event.type === 'speech') {
        if (event.action === 'stop') stopSpeech();
        else if (event.text) speakText(event.text);
      }
    });
  }, [available, client]);

  useEffect(() => {
    if (logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [history, pendingUser, streamText, streamTools, busy]);

  const ask = async (value: string) => {
    const content = value.trim();
    if (!ready?.configured || busy || !content) return;
    const message: AiMessage = { role: 'user', content };
    const previous: AiMessage[] = [];
    let length = content.length;
    for (let index = history.length - 2; index >= 0 && previous.length < 20; index -= 2) {
      const userMsg = history[index];
      const assistantMsg = history[index + 1];
      if (!userMsg || !assistantMsg) break;
      length += userMsg.content.length + assistantMsg.content.length;
      if (length > 100_000) break;
      previous.unshift(
        { role: userMsg.role, content: userMsg.content },
        { role: assistantMsg.role, content: assistantMsg.content },
      );
    }

    const turnId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `turn_${Date.now()}`;
    activeTurnIdRef.current = turnId;

    setBusy(true);
    setPendingUser(content);
    setStreamText('');
    setStreamTools([]);
    setPrompt('');
    setError('');

    try {
      const result = await client.ai.chat([...previous, message], { turnId });
      if (result.ok) {
        setHistory((state) => [...state, message, result.data]);
        setPendingUser('');
        setStreamText('');
        setStreamTools([]);
      } else if (result.error.code === 'CANCELLED') {
        setPendingUser('');
        setStreamText('');
        setStreamTools([]);
      } else {
        setError(result.error.message);
      }
    } finally {
      if (activeTurnIdRef.current === turnId) activeTurnIdRef.current = null;
      setBusy(false);
    }
  };

  const handleStop = async () => {
    await client.ai.cancel();
  };

  const handleClear = async () => {
    stopSpeech();
    if (busy) await client.ai.cancel();
    await client.ai.clearSession();
    setHistory([]);
    setPendingUser('');
    setStreamText('');
    setStreamTools([]);
    setError('');
  };

  const playCard = async (card: AiTrackCard) => {
    const res = await client.player.playTrack({ key: card.key });
    if (!res.ok) {
      ui.showToast(res.error.message);
      if (res.error.action === 'chooseSource') {
        ui.closeModal();
        nav.openSettingsTab('sources');
      }
    } else {
      ui.showToast(`正在播放《${card.title}》`);
    }
  };

  const enqueueCard = async (card: AiTrackCard) => {
    const res = await client.queue.enqueueBatch({
      keys: [card.key],
      commandId: crypto.randomUUID(),
    });
    if (res.ok) ui.showToast(`已将《${card.title}》加入下一首播放`);
    else ui.showToast(res.error.message);
  };

  const favoriteCard = async (card: AiTrackCard) => {
    const res = await client.library.setFavorite({ key: card.key, favorite: true });
    if (res.ok) ui.showToast(`已将《${card.title}》加入「喜爱的歌曲」`);
    else ui.showToast(res.error.message);
  };

  const playPlaylistCard = async (card: AiPlaylistCard) => {
    const res = await client.player.playPlaylist({ playlistId: card.id });
    if (!res.ok) {
      ui.showToast(res.error.message);
    } else {
      ui.showToast(`开始播放歌单「${card.name}」`);
    }
  };

  const openPlaylistCard = (card: AiPlaylistCard) => {
    ui.closeModal();
    nav.openPlaylist(card.id);
  };

  const renderToolSection = (tools?: AiToolExecution[]) => {
    if (!tools || !tools.length) return null;
    return (
      <div className="ai-tools-stack">
        {tools.map((tool) => {
          const lyricsOpen = Boolean(expandedLyrics[tool.id]);
          return (
            <div key={tool.id} className={`ai-tool-block status-${tool.status}`}>
              <div className="ai-tool-pill">
                <span className={`ai-tool-dot status-${tool.status}`} aria-hidden="true" />
                <span className="ai-tool-name">{tool.label}</span>
                {tool.summary && <span className="ai-tool-summary">{tool.summary}</span>}
                {tool.status === 'running' && <span className="ai-tool-summary">执行中…</span>}
              </div>

              {tool.tracks && tool.tracks.length > 0 && (
                <div className="ai-card-list">
                  {tool.tracks.map((card) => (
                    <div key={`${tool.id}:${card.ref}`} className="ai-track-card">
                      {card.artworkUrl ? (
                        <img className="ai-card-art" src={card.artworkUrl} alt="" />
                      ) : (
                        <div className="ai-card-art ai-card-art-fallback" aria-hidden="true">♪</div>
                      )}
                      <div className="ai-card-meta">
                        <div className="ai-card-title">{card.title}</div>
                        <div className="ai-card-sub">
                          <span>{card.artistText}</span>
                          {card.sourceLabel && <span className="ai-card-badge">{card.sourceLabel}</span>}
                          {card.durationMs ? <span className="mono">{formatDuration(card.durationMs)}</span> : null}
                        </div>
                      </div>
                      <div className="ai-card-actions">
                        <button type="button" className="ai-mini-btn primary" onClick={() => void playCard(card)}>
                          播放
                        </button>
                        <button type="button" className="ai-mini-btn" onClick={() => void enqueueCard(card)} title="加入下一首播放">
                          下一首
                        </button>
                        <button type="button" className="ai-mini-btn" onClick={() => void favoriteCard(card)} title="加入喜爱的歌曲">
                          喜爱
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {tool.playlists && tool.playlists.length > 0 && (
                <div className="ai-card-list">
                  {tool.playlists.map((pl) => (
                    <div key={`${tool.id}:${pl.ref}`} className="ai-track-card">
                      {pl.artworkUrl ? (
                        <img className="ai-card-art" src={pl.artworkUrl} alt="" />
                      ) : (
                        <div className="ai-card-art ai-card-art-fallback" aria-hidden="true">♫</div>
                      )}
                      <div className="ai-card-meta">
                        <div className="ai-card-title">{pl.name}</div>
                        <div className="ai-card-sub">
                          <span>{pl.trackCount > 0 ? `${pl.trackCount} 首` : '歌单'}</span>
                          {pl.sourceLabel && <span className="ai-card-badge">{pl.sourceLabel}</span>}
                        </div>
                      </div>
                      <div className="ai-card-actions">
                        <button type="button" className="ai-mini-btn primary" onClick={() => void playPlaylistCard(pl)}>
                          播放
                        </button>
                        <button type="button" className="ai-mini-btn" onClick={() => openPlaylistCard(pl)}>
                          查看
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {tool.lyricsText && (
                <div className="ai-lyrics-box">
                  <div className={`ai-lyrics-content ${lyricsOpen ? 'expanded' : ''}`}>
                    {tool.lyricsText}
                  </div>
                  <div className="ai-lyrics-actions">
                    <button
                      type="button"
                      className="ai-lyrics-toggle"
                      onClick={() => setExpandedLyrics((prev) => ({ ...prev, [tool.id]: !prev[tool.id] }))}
                    >
                      {lyricsOpen ? '收起歌词' : '展开全部歌词'}
                    </button>
                    <button
                      type="button"
                      className="ai-lyrics-toggle"
                      onClick={() => (speaking ? stopSpeech() : speakText(tool.lyricsText!))}
                    >
                      {speaking ? '停止朗读' : '朗读歌词'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  const hasConversation = history.length > 0 || Boolean(pendingUser);

  return (
    <div className="ai-panel">
      <div className="ai-head">
        <div className="ai-head-title">
          <span className="ai-spark-badge" aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 2.5l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.9L12 2.5z" />
              <path d="M18.6 15.2l.9 2.3 2.3.9-2.3.9-.9 2.3-.9-2.3-2.3-.9 2.3-.9.9-2.3z" opacity="0.78" />
            </svg>
          </span>
          <div>
            <h3 className="ai-title">Nora AI 音乐助手</h3>
            <div className="ai-subtitle">
              {!available
                ? 'AI 对话需在桌面应用中操作'
                : ready?.configured
                  ? `${provider.name} · ${settings.aiModel || provider.defaultModel} · 30 项桌面音乐工具已就绪`
                  : ready
                    ? '请先配置模型和 API Key'
                    : error
                      ? '无法读取配置'
                      : '正在读取 AI 配置…'}
            </div>
          </div>
        </div>
        <div className="ai-head-actions">
          {speaking && (
            <button type="button" className="btn" onClick={stopSpeech}>
              停止朗读
            </button>
          )}
          {hasConversation && (
            <button type="button" className="btn" onClick={() => void handleClear()}>
              新对话
            </button>
          )}
          {available && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                ui.closeModal();
                nav.openSettingsTab('ai');
              }}
            >
              配置
            </button>
          )}
          <button type="button" className="ic-btn" onClick={ui.closeModal} aria-label="关闭弹窗">
            <CloseIcon size={14} />
          </button>
        </div>
      </div>

      <div className="ai-now-bar">
        {track?.artwork?.url ? (
          <img className="ai-now-art" src={track.artwork.url} alt="" />
        ) : (
          <div className="ai-now-art ai-card-art-fallback" aria-hidden="true">♪</div>
        )}
        <div className="ai-now-info">
          <div className="ai-now-label">当前曲目</div>
          <div className="ai-now-track">
            {track ? `${track.title} · ${track.artistText}` : '未在播放'}
          </div>
        </div>
        {settings.proEqOn && (
          <span className="ai-now-pill">EQ · {settings.proEqPreset}</span>
        )}
      </div>

      <div ref={logRef} className="ai-body" role="log" aria-label="AI 对话">
        {!hasConversation && (
          <div className="ai-welcome">
            {!available ? (
              <div className="ai-welcome-hint">请在 NoraMusic 桌面应用中启用并配置 AI 音乐助手。</div>
            ) : !ready ? (
              <div className="ai-welcome-hint">{error ? '无法读取 AI 配置。' : '正在读取 AI 配置…'}</div>
            ) : !ready.configured ? (
              <div className="ai-setup-card">
                <div className="ai-setup-title">尚未配置 AI 服务</div>
                <div className="ai-setup-desc">
                  支持 DeepSeek、OpenAI、硅基流动及任意 OpenAI 兼容接口。配置后可直接语音/文字点歌、切歌、管理歌单、查歌词和实时调节 10 段 EQ。
                </div>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => {
                    ui.closeModal();
                    nav.openSettingsTab('ai');
                  }}
                >
                  配置 AI 服务
                </button>
              </div>
            ) : (
              <>
                <div className="ai-welcome-lead">直接告诉我你想听什么，或让我帮你操控播放器</div>
                <div className="ai-suggestions">
                  {SUGGESTIONS.map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      className="ai-suggest-chip"
                      disabled={busy}
                      onClick={() => void ask(suggestion)}
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {history.map((message, index) => (
          <div key={index} className={`ai-msg ai-msg-${message.role}`}>
            <div className="ai-msg-role-row">
              <span className="ai-msg-role">{message.role === 'user' ? '你' : 'AI 助手'}</span>
              {message.role === 'assistant' && message.content && (
                <button
                  type="button"
                  className="ai-speak-btn"
                  onClick={() => (speaking ? stopSpeech() : speakText(message.content))}
                >
                  {speaking ? '停止朗读' : '朗读'}
                </button>
              )}
            </div>
            <div className="ai-msg-bubble">
              {message.role === 'assistant' && renderToolSection(message.tools)}
              {message.content && (
                <div className="ai-msg-text">{renderFormattedText(message.content)}</div>
              )}
            </div>
          </div>
        ))}

        {pendingUser && (
          <div className="ai-msg ai-msg-user">
            <div className="ai-msg-role">你</div>
            <div className="ai-msg-bubble">
              <div className="ai-msg-text">{pendingUser}</div>
            </div>
          </div>
        )}

        {busy && (
          <div className="ai-msg ai-msg-assistant">
            <div className="ai-msg-role">AI 助手</div>
            <div className="ai-msg-bubble">
              {renderToolSection(streamTools)}
              {streamText ? (
                <div className="ai-msg-text">
                  {renderFormattedText(streamText)}
                  <span className="ai-cursor" aria-hidden="true" />
                </div>
              ) : (
                <div className="ai-thinking" role="status">
                  {streamTools.some((t) => t.status === 'running') ? '正在执行音乐操作…' : 'AI 助手正在回复…'}
                </div>
              )}
            </div>
          </div>
        )}

        {error && (
          <div role="alert" className="ai-error-bar">
            <span>{error}</span>
            {pendingUser && (
              <button type="button" className="btn" onClick={() => void ask(pendingUser)}>
                重试
              </button>
            )}
          </div>
        )}
      </div>

      {ready?.configured && (
        <form
          className="ai-composer"
          onSubmit={(event) => {
            event.preventDefault();
            void ask(prompt);
          }}
        >
          <input
            className="input ai-input"
            aria-label="给 AI 助手的消息"
            placeholder={listening ? '正在聆听语音指令…' : '例如：播一首周杰伦的晴天、开启桌面歌词、下载当前歌曲或调 EQ'}
            maxLength={4000}
            value={prompt}
            disabled={busy}
            onChange={(event) => setPrompt(event.target.value)}
          />
          <button
            type="button"
            className={`btn ai-mic-btn ${listening ? 'listening' : ''}`}
            disabled={busy}
            onClick={toggleVoiceInput}
            aria-label={listening ? '停止语音输入' : '语音输入'}
            title={listening ? '停止语音输入' : '语音输入'}
          >
            {listening ? '聆听中…' : '语音'}
          </button>
          {busy ? (
            <button type="button" className="btn" onClick={() => void handleStop()}>
              停止
            </button>
          ) : (
            <button type="submit" className="btn primary" disabled={!prompt.trim()}>
              发送
            </button>
          )}
        </form>
      )}
    </div>
  );
}
