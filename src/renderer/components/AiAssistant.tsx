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
import { AiMarkdown, stripMarkdownToPlainText } from './AiMarkdown';

const SUGGESTIONS: Array<{ text: string; tag: string }> = [
  { tag: '漫游', text: '随机播放我最近常听的歌' },
  { tag: '发现', text: '找几首和当前歌曲风格相似的歌' },
  { tag: '搜歌', text: '帮我搜索周杰伦的热门歌曲' },
  { tag: '歌词', text: '查看当前歌曲的歌词并解读' },
  { tag: '音效', text: '为这首歌调一套 10 段 EQ 音效' },
  { tag: '定时', text: '30 分钟后自动暂停播放' },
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

function formatDuration(ms?: number): string {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return '';
  const totalSec = Math.floor(ms / 1000);
  return `${Math.floor(totalSec / 60)}:${String(totalSec % 60).padStart(2, '0')}`;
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
  const [favoritedRefs, setFavoritedRefs] = useState<Record<string, boolean>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const activeTurnIdRef = useRef<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const provider = AI_PROVIDERS.find(({ id }) => id === settings.aiProvider) ?? AI_PROVIDERS[0];

  const copyMessage = async (key: string, text: string) => {
    try {
      await navigator.clipboard?.writeText(stripMarkdownToPlainText(text));
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1600);
    } catch {
      ui.showToast('复制失败');
    }
  };

  const stopSpeech = () => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window && window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
    setSpeaking(false);
  };

  const speakText = (raw: string) => {
    const clean = stripMarkdownToPlainText(raw);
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
    if (res.ok) {
      setFavoritedRefs((prev) => ({ ...prev, [card.ref]: true }));
      ui.showToast(`已将《${card.title}》加入「喜爱的歌曲」`);
    } else {
      ui.showToast(res.error.message);
    }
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
                <span className={`ai-tool-icon status-${tool.status}`} aria-hidden="true">
                  {tool.status === 'done' ? (
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  ) : tool.status === 'error' ? (
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
                      <line x1="18" y1="6" x2="6" y2="18" />
                      <line x1="6" y1="6" x2="18" y2="18" />
                    </svg>
                  ) : (
                    <span className="ai-tool-dot status-running" />
                  )}
                </span>
                <span className="ai-tool-name">{tool.label}</span>
                {tool.summary && <span className="ai-tool-summary">{tool.summary}</span>}
                {tool.status === 'running' && <span className="ai-tool-summary">执行中…</span>}
              </div>

              {tool.tracks && tool.tracks.length > 0 && (
                <div className="ai-card-list">
                  {tool.tracks.map((card) => {
                    const isLiked = Boolean(favoritedRefs[card.ref]);
                    return (
                      <div key={`${tool.id}:${card.ref}`} className="ai-track-card">
                        {card.artworkUrl ? (
                          <img className="ai-card-art" src={card.artworkUrl} alt="" />
                        ) : (
                          <div className="ai-card-art ai-card-art-fallback" aria-hidden="true">♪</div>
                        )}
                        <div className="ai-card-meta">
                          <div className="ai-card-title">{card.title}</div>
                          <div className="ai-card-sub">
                            <span className="ai-card-artist">{card.artistText}</span>
                            {card.sourceLabel && <span className="ai-card-badge">{card.sourceLabel}</span>}
                            {card.durationMs ? <span className="ai-card-dur mono">{formatDuration(card.durationMs)}</span> : null}
                          </div>
                        </div>
                        <div className="ai-card-actions">
                          <button type="button" className="ai-mini-btn primary" onClick={() => void playCard(card)}>
                            <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                              <polygon points="6 4 20 12 6 20 6 4" />
                            </svg>
                            <span>播放</span>
                          </button>
                          <button
                            type="button"
                            className="ai-icon-action"
                            onClick={() => void enqueueCard(card)}
                            title="加入下一首播放"
                            aria-label="加入下一首播放"
                          >
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <line x1="12" y1="5" x2="12" y2="19" />
                              <line x1="5" y1="12" x2="19" y2="12" />
                            </svg>
                          </button>
                          <button
                            type="button"
                            className={`ai-icon-action ai-icon-heart ${isLiked ? 'liked' : ''}`}
                            onClick={() => void favoriteCard(card)}
                            title="加入喜爱的歌曲"
                            aria-label="加入喜爱的歌曲"
                          >
                            <svg width="13" height="13" viewBox="0 0 24 24" fill={isLiked ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
                            </svg>
                          </button>
                        </div>
                      </div>
                    );
                  })}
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
                          <span className="ai-card-artist">{pl.trackCount > 0 ? `${pl.trackCount} 首歌曲` : '歌单'}</span>
                          {pl.sourceLabel && <span className="ai-card-badge">{pl.sourceLabel}</span>}
                        </div>
                      </div>
                      <div className="ai-card-actions">
                        <button type="button" className="ai-mini-btn primary" onClick={() => void playPlaylistCard(pl)}>
                          <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <polygon points="6 4 20 12 6 20 6 4" />
                          </svg>
                          <span>播放</span>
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
  const activeModelName = settings.aiModel || provider.defaultModel;

  return (
    <div className="ai-panel">
      <div className="ai-head">
        <div className="ai-head-title">
          <span className="ai-spark-badge" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 2.5l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.9L12 2.5z" />
              <path d="M18.6 15.2l.9 2.3 2.3.9-2.3.9-.9 2.3-.9-2.3-2.3-.9 2.3-.9.9-2.3z" opacity="0.78" />
            </svg>
          </span>
          <div className="ai-head-meta">
            <h3 className="ai-title">Nora AI 音乐助手</h3>
            <div className="ai-subtitle" title={ready?.configured ? `${provider.name} · ${activeModelName}` : undefined}>
              {!available ? (
                'AI 对话需在桌面应用中操作'
              ) : ready?.configured ? (
                <>
                  <span className="ai-status-dot" aria-hidden="true" />
                  <span className="ai-subtitle-text">{provider.name} · {activeModelName}</span>
                </>
              ) : ready ? (
                '尚未配置模型服务'
              ) : error ? (
                '无法读取配置'
              ) : (
                '正在读取配置…'
              )}
            </div>
          </div>
        </div>
        <div className="ai-head-actions">
          {speaking && (
            <button type="button" className="ai-ghost-btn accent" onClick={stopSpeech}>
              停止朗读
            </button>
          )}
          {hasConversation && (
            <button type="button" className="ai-ghost-btn" onClick={() => void handleClear()}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
              <span>新对话</span>
            </button>
          )}
          {available && (
            <button
              type="button"
              className="ai-ghost-btn"
              onClick={() => {
                ui.closeModal();
                nav.openSettingsTab('ai');
              }}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <line x1="4" y1="21" x2="4" y2="14" />
                <line x1="4" y1="10" x2="4" y2="3" />
                <line x1="12" y1="21" x2="12" y2="12" />
                <line x1="12" y1="8" x2="12" y2="3" />
                <line x1="20" y1="21" x2="20" y2="16" />
                <line x1="20" y1="12" x2="20" y2="3" />
                <line x1="1" y1="14" x2="7" y2="14" />
                <line x1="9" y1="8" x2="15" y2="8" />
                <line x1="17" y1="16" x2="23" y2="16" />
              </svg>
              <span>配置</span>
            </button>
          )}
          <button type="button" className="ai-close-btn" onClick={ui.closeModal} aria-label="关闭弹窗">
            <CloseIcon size={13} />
          </button>
        </div>
      </div>

      <div className="ai-now-wrap">
        <div className="ai-now-bar">
          {track?.artwork?.url ? (
            <img className="ai-now-art" src={track.artwork.url} alt="" />
          ) : (
            <div className="ai-now-art ai-card-art-fallback" aria-hidden="true">♪</div>
          )}
          <div className="ai-now-info">
            <div className="ai-now-label">
              <span className={`ai-now-pulse ${player.status === 'playing' ? 'playing' : ''}`} aria-hidden="true" />
              <span>{track ? (player.status === 'playing' ? '正在播放' : '当前暂停') : '当前曲目'}</span>
            </div>
            <div className="ai-now-track">
              {track ? (
                <>
                  <span className="ai-now-title">{track.title}</span>
                  <span className="ai-now-artist"> · {track.artistText}</span>
                </>
              ) : (
                <span className="ai-now-artist">暂未播放歌曲</span>
              )}
            </div>
          </div>
          <div className="ai-now-right">
            {settings.proEqOn && (
              <span className="ai-now-pill">EQ · {settings.proEqPreset}</span>
            )}
            {track && ready?.configured && !busy && (
              <button
                type="button"
                className="ai-now-quick"
                onClick={() => void ask('找几首和当前歌曲风格相似的歌')}
              >
                找相似
              </button>
            )}
          </div>
        </div>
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
                <div className="ai-setup-icon" aria-hidden="true">✦</div>
                <div className="ai-setup-title">先连接你的 AI 模型</div>
                <div className="ai-setup-desc">
                  支持 DeepSeek、OpenAI、硅基流动、通义千问及本地 Ollama。配置后即可语音或文字点歌、切歌、整理歌单、解读歌词与调节 10 段 EQ。
                </div>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => {
                    ui.closeModal();
                    nav.openSettingsTab('ai');
                  }}
                >
                  前往配置模型
                </button>
              </div>
            ) : (
              <>
                <div className="ai-welcome-hero">
                  <div className="ai-welcome-orb" aria-hidden="true">
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M12 2.5l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.9L12 2.5z" />
                      <path d="M18.6 15.2l.9 2.3 2.3.9-2.3.9-.9 2.3-.9-2.3-2.3-.9 2.3-.9.9-2.3z" opacity="0.78" />
                    </svg>
                  </div>
                  <div className="ai-welcome-lead">今天想听点什么？</div>
                  <div className="ai-welcome-sub">支持点歌切歌、全网搜歌、歌单导入、查歌词、10 段 EQ 与语音控场</div>
                </div>
                <div className="ai-suggestions">
                  {SUGGESTIONS.map((item) => (
                    <button
                      key={item.text}
                      type="button"
                      className="ai-suggest-card"
                      disabled={busy}
                      onClick={() => void ask(item.text)}
                    >
                      <span className="ai-suggest-tag">{item.tag}</span>
                      <span className="ai-suggest-text">{item.text}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {history.map((message, index) => (
          <div key={index} className={`ai-msg ai-msg-${message.role}`}>
            {message.role === 'assistant' && (
              <div className="ai-msg-head">
                <div className="ai-msg-brand">
                  <span className="ai-msg-avatar" aria-hidden="true">✦</span>
                  <span className="ai-msg-role">Nora AI</span>
                </div>
                {message.content && (
                  <div className="ai-msg-tools">
                    <button
                      type="button"
                      className="ai-msg-action"
                      onClick={() => (speaking ? stopSpeech() : speakText(message.content))}
                    >
                      {speaking ? '停止朗读' : '朗读'}
                    </button>
                    <button
                      type="button"
                      className="ai-msg-action"
                      onClick={() => void copyMessage(`m-${index}`, message.content)}
                    >
                      {copiedKey === `m-${index}` ? '已复制' : '复制'}
                    </button>
                  </div>
                )}
              </div>
            )}
            <div className="ai-msg-bubble">
              {message.role === 'assistant' && renderToolSection(message.tools)}
              {message.content && (
                message.role === 'assistant'
                  ? <AiMarkdown content={message.content} />
                  : <div className="ai-msg-text">{message.content}</div>
              )}
            </div>
          </div>
        ))}

        {pendingUser && (
          <div className="ai-msg ai-msg-user">
            <div className="ai-msg-bubble">
              <div className="ai-msg-text">{pendingUser}</div>
            </div>
          </div>
        )}

        {busy && (
          <div className="ai-msg ai-msg-assistant">
            <div className="ai-msg-head">
              <div className="ai-msg-brand">
                <span className="ai-msg-avatar pulsing" aria-hidden="true">✦</span>
                <span className="ai-msg-role">Nora AI</span>
              </div>
            </div>
            <div className="ai-msg-bubble">
              {renderToolSection(streamTools)}
              {streamText ? (
                <AiMarkdown content={streamText} streaming />
              ) : (
                <div className="ai-thinking" role="status">
                  <span className="ai-thinking-dots" aria-hidden="true">
                    <i /><i /><i />
                  </span>
                  <span>{streamTools.some((t) => t.status === 'running') ? '正在执行音乐操作…' : '正在思考…'}</span>
                </div>
              )}
            </div>
          </div>
        )}

        {error && (
          <div role="alert" className="ai-error-bar">
            <span>{error}</span>
            {pendingUser && (
              <button type="button" className="ai-retry-btn" onClick={() => void ask(pendingUser)}>
                重试
              </button>
            )}
          </div>
        )}
      </div>

      {ready?.configured && (
        <form
          className="ai-composer-wrap"
          onSubmit={(event) => {
            event.preventDefault();
            void ask(prompt);
          }}
        >
          <div className={`ai-composer-box ${listening ? 'listening' : ''}`}>
            <input
              className="ai-composer-input"
              aria-label="给 AI 助手的消息"
              placeholder={listening ? '正在聆听语音指令…' : '想听什么，或让我帮你切歌、查歌词、调音效…'}
              maxLength={4000}
              value={prompt}
              disabled={busy}
              onChange={(event) => setPrompt(event.target.value)}
            />
            <div className="ai-composer-actions">
              <button
                type="button"
                className={`ai-composer-icon ai-mic-btn ${listening ? 'listening' : ''}`}
                disabled={busy}
                onClick={toggleVoiceInput}
                aria-label={listening ? '停止语音输入' : '语音输入'}
                title={listening ? '停止语音输入' : '语音输入'}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
                  <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                  <line x1="12" y1="19" x2="12" y2="23" />
                  <line x1="8" y1="23" x2="16" y2="23" />
                </svg>
              </button>
              {busy ? (
                <button
                  type="button"
                  className="ai-composer-send stop"
                  onClick={() => void handleStop()}
                  aria-label="停止"
                  title="停止生成"
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <rect x="5" y="5" width="14" height="14" rx="2.5" />
                  </svg>
                </button>
              ) : (
                <button
                  type="submit"
                  className="ai-composer-send"
                  disabled={!prompt.trim()}
                  aria-label="发送"
                  title="发送消息"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <line x1="12" y1="19" x2="12" y2="5" />
                    <polyline points="5 12 12 5 19 12" />
                  </svg>
                </button>
              )}
            </div>
          </div>
        </form>
      )}
    </div>
  );
}
