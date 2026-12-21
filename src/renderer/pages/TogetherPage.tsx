import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from 'react';
import type { CatalogSearchState, Result, TrackSummary } from '../../shared';
import { sizedArtworkUrl } from '../../shared/playlistArtwork';
import {
  ROOM_CODE_MAX, ROOM_ID, ROOM_NAME_MAX, ROOM_TEXT_MAX, roomCanManage, roomCanPlay, roomEntryError, roomPosition, utf8Length,
  type CreateRoomInput, type RecentRoom, type RoomAction, type RoomRole, type RoomSnapshot, type TogetherState,
} from '../../shared/together';
import { useDesktopClient, useDesktopSettings, useLibrarySnapshot, usePlayerSnapshot } from '../client';
import { useCloud } from '../client/useCloud';
import { useTogether } from '../client/useTogether';
import { useUI } from '../state/UIContext';
import { useNavigation } from '../state/NavigationContext';
import {
  ChevDownIcon, CloseIcon, formatDurationMs, NextSolidIcon, PauseIcon, PlayIcon, PlusIcon,
} from '../components/Icons';
import { requireResult } from '../components/LibraryDialogs';

const ROLES: Record<RoomRole, string> = { owner: '房主', admin: '管理员', member: '成员', guest: '访客' };
const PICKER_PAGE_SIZE = 24;
const defaultRoom: CreateRoomInput = {
  name: '',
  type: 'multi',
  joinPolicy: 'open',
  playbackPermission: 'all_members',
  songRequestPolicy: 'direct',
};

// 生成 8 位易读访问码（剔除 0/O/1/I/l），与手机端一致
function generateAccessCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const buf = new Uint8Array(8);
  crypto.getRandomValues(buf);
  return Array.from(buf, (n) => alphabet[n % alphabet.length]).join('');
}

// 解析用户粘贴的纯房间号或手机端邀请文案（noramusic://invite?room=...&code=...）
function parseRoomInvitation(raw: string): { roomId: string; accessCode?: string; fromInviteLink: boolean } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (ROOM_ID.test(trimmed)) {
    return { roomId: trimmed, fromInviteLink: false };
  }
  const match = trimmed.match(/noramusic:\/\/invite\?[^\s]+/i);
  if (!match) return null;
  try {
    const uri = new URL(match[0]);
    const roomId = uri.searchParams.get('room')?.trim() ?? '';
    const accessCode = uri.searchParams.get('code')?.trim() || undefined;
    if (!ROOM_ID.test(roomId)) return null;
    return { roomId, accessCode, fromInviteLink: true };
  } catch {
    return null;
  }
}

// 生成与手机端互通的邀请文案
function buildInviteText(roomName: string, roomId: string, serverUrl?: string, accessCode?: string): string {
  const params = new URLSearchParams({ room: roomId });
  if (serverUrl) params.set('server', serverUrl);
  if (accessCode) params.set('code', accessCode);
  return `邀请你加入 NoraMusic 一起听\n「${roomName}」\nnoramusic://invite?${params.toString()}`;
}

function HeadphonesIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 14v-2a9 9 0 0 1 18 0v2" />
      <path d="M3 13h2a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2 2 2 0 0 1-2-2z" />
      <path d="M21 13h-2a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2 2 2 0 0 0 2-2z" />
    </svg>
  );
}

function CopyIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="9" width="13" height="13" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

function ShareInviteIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
      <circle cx="8.5" cy="7" r="4" />
      <line x1="20" y1="8" x2="20" y2="14" />
      <line x1="23" y1="11" x2="17" y2="11" />
    </svg>
  );
}

function SyncIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
      <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
      <path d="M16 16h5v5" />
    </svg>
  );
}

function MusicNoteIcon({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 18V5l12-2v13" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="18" cy="16" r="3" />
    </svg>
  );
}

function SendIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="22" y1="2" x2="11" y2="13" />
      <polygon points="22 2 15 22 11 13 2 9 22 2" />
    </svg>
  );
}

function memberInitial(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '?';
  return Array.from(trimmed)[0]?.toUpperCase() ?? '?';
}

function formatMessageTime(ts?: number): string | null {
  if (!ts || !Number.isFinite(ts)) return null;
  return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
}

function formatRecentTime(ms: number): string {
  const diff = Date.now() - ms;
  if (diff >= 0 && diff < 60_000) return '刚刚';
  if (diff >= 0 && diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff >= 0 && diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  const d = new Date(ms);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function TogetherPage() {
  const room = useTogether();
  const cloud = useCloud();
  const { cloudServerUrl } = useDesktopSettings();
  const { openModal } = useUI();
  const client = useDesktopClient();
  const [lastCreatedCode, setLastCreatedCode] = useState<string | undefined>();
  const signedIn = Boolean(cloud.account && cloudServerUrl);

  return (
    <div className="together-v2-page">
      {room.snapshot ? (
        <LiveRoom
          key={room.snapshot.room.roomId}
          state={room}
          snapshot={room.snapshot}
          knownAccessCode={lastCreatedCode}
          serverUrl={cloudServerUrl}
          onClearCode={() => setLastCreatedCode(undefined)}
        />
      ) : room.connection !== 'idle' ? (
        <section className="tg-state-card">
          <div className="tg-state-emblem connecting" aria-hidden="true">
            <HeadphonesIcon size={26} />
          </div>
          <h2>{room.connection === 'reconnecting' ? '正在重新连接房间…' : '正在进入一起听房间…'}</h2>
          <p role="status">{room.error || '正在与好友同步房间队列与播放进度'}</p>
          <button type="button" className="btn" onClick={() => void client.together.leave()}>
            取消连接
          </button>
        </section>
      ) : !signedIn ? (
        <section className="tg-state-card">
          <div className="tg-state-emblem" aria-hidden="true">
            <HeadphonesIcon size={26} />
          </div>
          <h2>和好友同步同一首歌</h2>
          <p>登录 NoraMusic 云账号，即可与手机端或桌面端好友共享歌单队列、毫秒级进度同步与实时聊天。</p>
          <div className="tg-feature-tags" aria-hidden="true">
            <span>毫秒级进度同步</span>
            <span>跨端邀请互通</span>
            <span>共享点歌与聊天</span>
          </div>
          {room.error && (
            <p className="together-error" role="alert">
              {room.error}
            </p>
          )}
          <button type="button" className="mpl-btn-primary tg-login-cta" onClick={() => openModal({ kind: 'login' })}>
            登录云账号开始一起听
          </button>
        </section>
      ) : (
        <Lobby state={room} onCreatedCode={setLastCreatedCode} />
      )}
    </div>
  );
}

type PresetKey = 'multi_open' | 'duo_private' | 'multi_private';

function Lobby({
  state,
  onCreatedCode,
}: {
  state: TogetherState;
  onCreatedCode: (code?: string) => void;
}) {
  const client = useDesktopClient();
  const ui = useUI();

  const [room, setRoom] = useState<CreateRoomInput>(defaultRoom);
  const [preset, setPreset] = useState<PresetKey>('multi_open');
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [joinInput, setJoinInput] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [showJoinCode, setShowJoinCode] = useState(false);
  const [hiddenRecentIds, setHiddenRecentIds] = useState<string[]>([]);

  const [error, setError] = useState<{ where: 'create' | 'join'; message: string }>();
  const [pending, setPending] = useState<'create' | 'join' | null>(null);
  const joinCodeRef = useRef<HTMLInputElement>(null);

  const parsedInvite = useMemo(() => parseRoomInvitation(joinInput), [joinInput]);

  const applyPreset = (next: PresetKey) => {
    setPreset(next);
    if (next === 'multi_open') {
      setRoom((prev) => ({
        ...prev,
        type: 'multi',
        joinPolicy: 'open',
        accessCode: undefined,
        playbackPermission: 'all_members',
        songRequestPolicy: 'direct',
      }));
    } else if (next === 'duo_private') {
      setRoom((prev) => ({
        ...prev,
        type: 'duo',
        joinPolicy: 'code_required',
        accessCode: prev.accessCode || generateAccessCode(),
        playbackPermission: 'all_members',
        songRequestPolicy: 'direct',
      }));
    } else {
      setRoom((prev) => ({
        ...prev,
        type: 'multi',
        joinPolicy: 'code_required',
        accessCode: prev.accessCode || generateAccessCode(),
        playbackPermission: 'owner_admin',
        songRequestPolicy: 'approval',
      }));
    }
  };

  const handleJoinInputChange = (value: string) => {
    setJoinInput(value);
    setError(undefined);
    const parsed = parseRoomInvitation(value);
    if (parsed?.accessCode) {
      setJoinCode(parsed.accessCode);
      setShowJoinCode(true);
    }
  };

  const handlePasteInvite = async () => {
    try {
      const clip = await navigator.clipboard.readText();
      if (!clip.trim()) {
        ui.showToast('剪贴板为空，请先复制好友发来的邀请文案或房间号');
        return;
      }
      handleJoinInputChange(clip);
      const parsed = parseRoomInvitation(clip);
      if (parsed) {
        ui.showToast(parsed.accessCode ? '已自动识别房间号与访问码' : '已自动识别房间号');
      }
    } catch {
      ui.showToast('请直接在输入框中按 ⌘V / Ctrl+V 粘贴');
    }
  };

  const submitCreate = async (event: FormEvent) => {
    event.preventDefault();
    if (pending) return;
    const payload: CreateRoomInput = {
      ...room,
      name: room.name.trim(),
      ...(room.joinPolicy === 'code_required' ? { accessCode: room.accessCode?.trim() } : { accessCode: undefined }),
    };
    const issue = roomEntryError({ ...payload }, 'create');
    if (issue) {
      setError({ where: 'create', message: issue });
      return;
    }
    setPending('create');
    setError(undefined);
    try {
      const res = await client.together.create(payload);
      if (!res.ok) {
        setError({ where: 'create', message: res.error.message });
      } else {
        onCreatedCode(payload.joinPolicy === 'code_required' ? payload.accessCode : undefined);
        setRoom(defaultRoom);
        setPreset('multi_open');
      }
    } finally {
      setPending(null);
    }
  };

  const executeJoin = async (targetRoomId: string, code?: string) => {
    if (pending) return;
    const entry = { roomId: targetRoomId.trim(), ...(code?.trim() ? { accessCode: code.trim() } : {}) };
    const issue = roomEntryError(entry, 'join');
    if (issue) {
      setError({ where: 'join', message: issue });
      return;
    }
    setPending('join');
    setError(undefined);
    try {
      const res = await client.together.join(entry);
      if (!res.ok) {
        setError({ where: 'join', message: res.error.message });
        if (/访问码|口令|密码|code/i.test(res.error.message)) {
          setJoinInput(entry.roomId);
          setShowJoinCode(true);
          setTimeout(() => joinCodeRef.current?.focus(), 40);
        }
      } else {
        onCreatedCode(entry.accessCode);
        setJoinInput('');
        setJoinCode('');
      }
    } finally {
      setPending(null);
    }
  };

  const submitJoin = async (event: FormEvent) => {
    event.preventDefault();
    const parsed = parseRoomInvitation(joinInput);
    const targetRoomId = parsed?.roomId ?? joinInput.trim();
    const targetCode = joinCode.trim() || parsed?.accessCode;
    await executeJoin(targetRoomId, targetCode);
  };

  const recentRooms = useMemo(
    () => state.recent.filter((r) => !hiddenRecentIds.includes(r.roomId)),
    [hiddenRecentIds, state.recent]
  );

  return (
    <div className="tg-lobby">
      {state.error && state.error !== error?.message && (
        <div className="search-error-banner" role="alert">
          <span>{state.error}</span>
        </div>
      )}

      <div className="tg-lobby-bento">
        {/* Left: Quick Join by Invite Link or Room ID */}
        <form className="tg-card tg-join-card" onSubmit={(e) => void submitJoin(e)}>
          <div className="tg-card-head">
            <div className="tg-card-title-group">
              <h2>加入好友的房间</h2>
              <p>粘贴好友分享的邀请文案或房间号，即刻同步正在听的歌</p>
            </div>
            <button
              type="button"
              className="tg-ghost-pill"
              disabled={pending !== null}
              onClick={() => void handlePasteInvite()}
            >
              粘贴邀请
            </button>
          </div>

          <div className="tg-form-stack">
            <textarea
              rows={2}
              className="input tg-invite-textarea"
              placeholder="粘贴邀请文案（支持手机端 noramusic://invite 链接）或直接输入房间号…"
              value={joinInput}
              disabled={pending !== null}
              onChange={(e) => handleJoinInputChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void submitJoin(e);
                }
              }}
            />

            {parsedInvite?.fromInviteLink && (
              <div className="tg-parsed-hint">
                <span>已识别邀请链接</span>
                {parsedInvite.accessCode && <span className="tg-parsed-badge">含访问码</span>}
              </div>
            )}

            {showJoinCode ? (
              <div className="tg-inline-code-row">
                <input
                  ref={joinCodeRef}
                  type="text"
                  autoComplete="off"
                  className="input"
                  maxLength={ROOM_CODE_MAX}
                  placeholder="输入房间访问码"
                  value={joinCode}
                  disabled={pending !== null}
                  onChange={(e) => setJoinCode(e.target.value)}
                />
                <button
                  type="button"
                  className="tg-text-link"
                  onClick={() => {
                    setShowJoinCode(false);
                    setJoinCode('');
                  }}
                >
                  收起
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="tg-text-link align-start"
                onClick={() => {
                  setShowJoinCode(true);
                  setTimeout(() => joinCodeRef.current?.focus(), 30);
                }}
              >
                + 房间有访问码？点此填写
              </button>
            )}
          </div>

          {error?.where === 'join' && (
            <p className="together-error" role="alert">
              {error.message}
            </p>
          )}

          <div className="tg-card-foot">
            <span className="tg-foot-note">支持与手机端跨设备实时同步</span>
            <button
              type="submit"
              className="mpl-btn-primary tg-action-btn"
              disabled={pending !== null || !joinInput.trim()}
            >
              {pending === 'join' ? '正在加入…' : '立即加入'}
            </button>
          </div>
        </form>

        {/* Right: Quick Create Room with Scene Presets */}
        <form className="tg-card tg-create-card" onSubmit={(e) => void submitCreate(e)}>
          <div className="tg-card-head">
            <div className="tg-card-title-group">
              <h2>发起一起听</h2>
              <p>起个房间名字，邀请好友来听歌聊天</p>
            </div>
          </div>

          <div className="tg-form-stack">
            <input
              className="input tg-room-name-input"
              required
              maxLength={ROOM_NAME_MAX}
              placeholder="给房间起个名字，如：深夜电台、周末自习室…"
              value={room.name}
              disabled={pending !== null}
              onChange={(e) => {
                setRoom({ ...room, name: e.target.value });
                if (error?.where === 'create') setError(undefined);
              }}
            />

            <div className="tg-preset-row" role="radiogroup" aria-label="房间模式">
              {(
                [
                  { id: 'multi_open', label: '多人公开', desc: '自由点歌切歌' },
                  { id: 'duo_private', label: '双人私密', desc: '仅限两人口令进' },
                  { id: 'multi_private', label: '多人私密', desc: '口令进入 · 房主控播' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={preset === item.id}
                  className={`tg-preset-chip ${preset === item.id ? 'active' : ''}`}
                  disabled={pending !== null}
                  onClick={() => applyPreset(item.id)}
                >
                  <span className="tg-preset-label">{item.label}</span>
                  <span className="tg-preset-desc">{item.desc}</span>
                </button>
              ))}
            </div>

            {room.joinPolicy === 'code_required' && (
              <div className="tg-inline-code-row">
                <input
                  type="text"
                  autoComplete="off"
                  className="input mono"
                  required
                  maxLength={ROOM_CODE_MAX}
                  placeholder="6–64 位访问码"
                  value={room.accessCode ?? ''}
                  disabled={pending !== null}
                  onChange={(e) => setRoom({ ...room, accessCode: e.target.value })}
                />
                <button
                  type="button"
                  className="tg-ghost-pill"
                  disabled={pending !== null}
                  onClick={() => setRoom((prev) => ({ ...prev, accessCode: generateAccessCode() }))}
                >
                  随机生成
                </button>
              </div>
            )}

            <button
              type="button"
              className="tg-advanced-toggle"
              aria-expanded={showAdvanced}
              onClick={() => setShowAdvanced((v) => !v)}
            >
              <span>更多权限设置</span>
              <span className={`tb-src-chev ${showAdvanced ? 'open' : ''}`}>
                <ChevDownIcon size={11} />
              </span>
            </button>

            {showAdvanced && (
              <div className="tg-advanced-grid">
                <label className="tg-mini-field">
                  <span>播放控制</span>
                  <select
                    className="input"
                    value={room.playbackPermission}
                    onChange={(e) =>
                      setRoom({
                        ...room,
                        playbackPermission: e.target.value as CreateRoomInput['playbackPermission'],
                      })
                    }
                  >
                    <option value="all_members">全员可控制</option>
                    <option value="owner_admin">仅房主和管理员</option>
                  </select>
                </label>
                <label className="tg-mini-field">
                  <span>点歌方式</span>
                  <select
                    className="input"
                    value={room.songRequestPolicy}
                    onChange={(e) =>
                      setRoom({
                        ...room,
                        songRequestPolicy: e.target.value as CreateRoomInput['songRequestPolicy'],
                      })
                    }
                  >
                    <option value="direct">直接入队</option>
                    <option value="approval">需房主审批</option>
                  </select>
                </label>
              </div>
            )}
          </div>

          {error?.where === 'create' && (
            <p className="together-error" role="alert">
              {error.message}
            </p>
          )}

          <div className="tg-card-foot">
            <span className="tg-foot-note">
              {room.type === 'duo' ? '双人空间' : '多人房间'} ·{' '}
              {room.joinPolicy === 'open' ? '公开加入' : '需访问码'}
            </span>
            <button
              type="submit"
              className="btn primary tg-action-btn"
              disabled={pending !== null || !room.name.trim()}
            >
              {pending === 'create' ? '正在创建…' : '创建并进入'}
            </button>
          </div>
        </form>
      </div>

      {/* Bottom: Recent Rooms (One-Click Rejoin, No Raw 32-char ID Clutter) */}
      {recentRooms.length > 0 && (
        <section className="tg-recent-sec" aria-label="最近一起听">
          <div className="tg-recent-head">
            <h3>最近去过的房间</h3>
            <span className="mono">{recentRooms.length}</span>
          </div>
          <div className="tg-recent-grid">
            {recentRooms.map((entry: RecentRoom) => (
              <div
                key={entry.roomId}
                className="tg-recent-card"
                role="button"
                tabIndex={0}
                onClick={() => void executeJoin(entry.roomId)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    void executeJoin(entry.roomId);
                  }
                }}
              >
                <div className="tg-recent-avatar" aria-hidden="true">
                  <HeadphonesIcon size={16} />
                </div>
                <div className="tg-recent-info">
                  <div className="tg-recent-name ellipsis">{entry.name}</div>
                  <div className="tg-recent-meta">
                    <span>{entry.type === 'duo' ? '双人' : '多人'}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatRecentTime(entry.joinedAtMs)}</span>
                  </div>
                </div>
                <span className="tg-recent-enter">进入</span>
                <button
                  type="button"
                  className="tg-recent-dismiss"
                  title="隐藏此记录"
                  aria-label={`移除历史房间：${entry.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setHiddenRecentIds((prev) => [...prev, entry.roomId]);
                  }}
                >
                  <CloseIcon size={11} />
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function LiveRoom({
  snapshot,
  state,
  knownAccessCode,
  serverUrl,
  onClearCode,
}: {
  snapshot: RoomSnapshot;
  state: TogetherState;
  knownAccessCode?: string;
  serverUrl?: string;
  onClearCode: () => void;
}) {
  const client = useDesktopClient();
  const player = usePlayerSnapshot();
  const ui = useUI();
  const nav = useNavigation();
  const { room, members, queue, requests, playback } = snapshot;

  const [tab, setTab] = useState<'queue' | 'requests'>('queue');
  const [showPicker, setShowPicker] = useState(false);
  const [showMembersPop, setShowMembersPop] = useState(false);
  const [showInvitePop, setShowInvitePop] = useState(false);
  const [includeCodeInInvite, setIncludeCodeInInvite] = useState(Boolean(knownAccessCode));
  const [roomActionError, setRoomActionError] = useState('');
  const [leaving, setLeaving] = useState(false);

  const membersPopRef = useRef<HTMLDivElement>(null);
  const invitePopRef = useRef<HTMLDivElement>(null);

  const online = state.connection === 'connected';
  const role = members.find(({ userId }) => userId === state.selfId)?.role;
  const manage = roomCanManage(role);
  const canPlay = online && roomCanPlay(room, role);
  const canAdd = online && Boolean(role && role !== 'guest');
  const current = queue.find(({ roomItemId }) => roomItemId === playback.currentItemId);
  const requestSong = !manage && room.songRequestPolicy === 'approval';

  const localNowTrack =
    player.track && player.track.key.kind === 'remote' && player.track.key.platform !== 'demo'
      ? player.track
      : null;

  useEffect(() => {
    if (!showMembersPop && !showInvitePop) return;
    const onPointerDown = (e: MouseEvent) => {
      if (showMembersPop && !membersPopRef.current?.contains(e.target as Node)) setShowMembersPop(false);
      if (showInvitePop && !invitePopRef.current?.contains(e.target as Node)) setShowInvitePop(false);
    };
    const onKeyDown = (e: KeyboardEvent | globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowMembersPop(false);
        setShowInvitePop(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [showMembersPop, showInvitePop]);

  const submit = async (action: RoomAction) => {
    setRoomActionError('');
    const result = await client.together.dispatch(action);
    if (!result.ok) setRoomActionError(result.error.message);
    return result.ok;
  };

  const playerAction = async (action: Promise<Result<unknown>>) => {
    setRoomActionError('');
    const result = await action;
    if (!result.ok) setRoomActionError(result.error.message);
  };

  const memberName = (id: string) =>
    members.find(({ userId }) => userId === id)?.nickname || (id === state.selfId ? '我' : id);

  const copyRoomId = async () => {
    const result = await client.together.copyRoomId();
    if (result.ok) {
      ui.showToast('已复制房间号');
      setShowInvitePop(false);
    } else {
      setRoomActionError(result.error.message);
    }
  };

  const copyInviteMessage = async () => {
    const code = includeCodeInInvite ? knownAccessCode : undefined;
    const text = buildInviteText(room.name, room.roomId, serverUrl || undefined, code);
    try {
      await navigator.clipboard.writeText(text);
      ui.showToast('已复制跨端邀请文案，发给好友粘贴即可加入');
      setShowInvitePop(false);
    } catch {
      await copyRoomId();
    }
  };

  const transferOwner = (userId: string) => {
    setShowMembersPop(false);
    ui.openModal({
      kind: 'confirmLibraryAction',
      title: '移交房主',
      label: '确认移交',
      description: `将房主移交给「${memberName(userId)}」？移交后你将成为普通成员。`,
      confirm: async () => {
        requireResult(await client.together.dispatch({ kind: 'transfer', targetUserId: userId }));
        return '已移交房主';
      },
    });
  };

  const handleBringCurrentTrack = async () => {
    if (!localNowTrack || !canAdd) return;
    if (await submit({ kind: 'add', key: localNowTrack.key })) {
      ui.showToast(`已将《${localNowTrack.title}》加入房间队列`);
    }
  };

  const coverUrl = current?.track.artwork.url || '';

  return (
    <div className="tg-room">
      {/* Editorial Single-Row Room Header */}
      <header className="tg-room-bar">
        <div className="tg-room-bar-left">
          <h1 className="tg-room-name ellipsis">{room.name}</h1>

          <span className={`tg-conn-inline ${online ? 'online' : ''}`} role="status">
            <i className="tg-conn-dot" aria-hidden="true" />
            <span>
              {online ? '已连接' : '重连中'}
              {online && state.latencyMs !== null ? ` · ${state.latencyMs}ms` : ''}
            </span>
          </span>

          <span className="tg-bar-sep" aria-hidden="true" />

          {/* Stacked Online Member Avatars Popover */}
          <div ref={membersPopRef} className="tg-pop-wrap">
            <button
              type="button"
              className="tg-member-stack-btn"
              onClick={() => setShowMembersPop((v) => !v)}
              aria-expanded={showMembersPop}
              title="查看在线成员与房间规则"
            >
              <span className="tg-avatar-stack" aria-hidden="true">
                {members.slice(0, 4).map((m) => (
                  <span key={m.userId} className="tg-mini-avatar">
                    {memberInitial(memberName(m.userId))}
                  </span>
                ))}
              </span>
              <span className="tg-member-count">{members.length} 人在线</span>
            </button>

            {showMembersPop && (
              <div className="tg-popover tg-members-popover" role="dialog" aria-label="在线成员">
                <div className="tg-pop-head">
                  <strong>在线成员 ({members.length})</strong>
                  <span className="tg-pop-rule">
                    {room.type === 'duo' ? '双人' : '多人'} · {room.joinPolicy === 'open' ? '公开' : '口令'}
                  </span>
                </div>
                <ul className="tg-pop-member-list">
                  {members.map((member) => {
                    const displayName = memberName(member.userId);
                    return (
                      <li key={member.userId} className="tg-pop-member-row">
                        <span className="tg-mini-avatar lg">{memberInitial(displayName)}</span>
                        <div className="tg-pop-member-info">
                          <span className="ellipsis">
                            {displayName}
                            {member.userId === state.selfId ? '（你）' : ''}
                          </span>
                          <small>{ROLES[member.role]}</small>
                        </div>
                        {role === 'owner' && member.userId !== state.selfId && member.role !== 'guest' && (
                          <button
                            type="button"
                            className="tg-ghost-pill"
                            disabled={!online}
                            onClick={() => transferOwner(member.userId)}
                          >
                            移交房主
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
                <div className="tg-pop-foot-note">
                  {room.playbackPermission === 'all_members' ? '全员可控制播放' : '房主和管理员控制播放'} ·{' '}
                  {room.songRequestPolicy === 'approval' ? '点歌需审批' : '点歌直接入队'}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="tg-room-bar-right">
          {/* Invite Friend Popover */}
          <div ref={invitePopRef} className="tg-pop-wrap">
            <button
              type="button"
              className="tg-btn-secondary"
              onClick={() => setShowInvitePop((v) => !v)}
              aria-expanded={showInvitePop}
            >
              <ShareInviteIcon size={13} />
              <span>邀请好友</span>
            </button>

            {showInvitePop && (
              <div className="tg-popover tg-invite-popover" role="dialog" aria-label="邀请好友加入房间">
                <div className="tg-pop-head">
                  <strong>邀请好友一起听</strong>
                </div>
                <p className="tg-pop-desc">
                  复制邀请文案发给微信/QQ好友，对方在手机端或桌面端粘贴即可直接加入。
                </p>
                {room.joinPolicy === 'code_required' && knownAccessCode && (
                  <label className="tg-invite-check">
                    <input
                      type="checkbox"
                      checked={includeCodeInInvite}
                      onChange={(e) => setIncludeCodeInInvite(e.target.checked)}
                    />
                    <span>附带访问码（{knownAccessCode}）</span>
                  </label>
                )}
                <div className="tg-invite-actions">
                  <button
                    type="button"
                    className="tg-btn-primary"
                    style={{ width: '100%', justifyContent: 'center' }}
                    onClick={() => void copyInviteMessage()}
                  >
                    <CopyIcon size={13} />
                    <span>复制邀请文案</span>
                  </button>
                  <button
                    type="button"
                    className="tg-btn-secondary"
                    style={{ width: '100%', justifyContent: 'center' }}
                    onClick={() => void copyRoomId()}
                  >
                    仅复制房间号
                  </button>
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            className="tg-icon-btn"
            disabled={!online}
            title="重新对齐播放进度"
            aria-label="重新对齐进度"
            onClick={() => void playerAction(client.together.align())}
          >
            <SyncIcon size={14} />
          </button>

          <button
            type="button"
            className="tg-leave-btn"
            disabled={leaving}
            onClick={async () => {
              setLeaving(true);
              try {
                await playerAction(client.together.leave());
                onClearCode();
              } finally {
                setLeaving(false);
              }
            }}
          >
            {leaving ? '离开中…' : '离开'}
          </button>
        </div>
      </header>

      {(roomActionError || state.error) && (
        <div className="search-error-banner" role="alert">
          <span>{roomActionError || state.error}</span>
        </div>
      )}

      {/* Main Split Studio: Left Ambient Stage & Shared Queue + Right Full-Height Chat */}
      <div className="tg-workspace">
        <div className="tg-main-col">
          {/* Atmospheric Listening Stage */}
          <section className={`tg-stage ${current ? 'is-live' : 'is-empty'}`} aria-label="正在共听">
            {coverUrl ? (
              <>
                <div className="tg-stage-ambient" aria-hidden="true">
                  <img src={coverUrl} alt="" />
                </div>
                <div className="tg-stage-veil" aria-hidden="true" />
              </>
            ) : (
              <div className="tg-stage-empty-glow" aria-hidden="true" />
            )}

            <div className="tg-stage-body">
              <div className="tg-stage-row">
                <div className={`tg-stage-art ${coverUrl ? '' : 'is-empty'}`}>
                  {coverUrl ? (
                    <img className="img-fill" src={sizedArtworkUrl(coverUrl, 'card')} alt="" />
                  ) : (
                    <div className="tg-vinyl-placeholder" aria-hidden="true">
                      <span className="tg-vinyl-ring" />
                      <span className="tg-vinyl-core">
                        <HeadphonesIcon size={24} />
                      </span>
                    </div>
                  )}
                </div>

                <div className="tg-stage-info">
                  <div className="tg-stage-eyebrow">
                    <span className={`tg-eq ${playback.isPlaying ? 'is-live' : ''}`} aria-hidden="true">
                      <i />
                      <i />
                      <i />
                    </span>
                    <span>{current ? (playback.isPlaying ? '正在同步播放' : '已暂停') : '等待点歌'}</span>
                    {current && (
                      <>
                        <span className="tg-dot-sep" aria-hidden="true">·</span>
                        <span className="tg-stage-requester">{memberName(current.requestedBy)} 点播</span>
                      </>
                    )}
                  </div>

                  <h2 className="tg-stage-title ellipsis">
                    {current?.track.title ?? '挑一首歌，开启一起听'}
                  </h2>
                  <p className="tg-stage-sub ellipsis">
                    {current?.track.artistText ?? '房间内所有好友将实时同步播放进度与切歌'}
                  </p>

                  <div className="tg-stage-actions">
                    {current ? (
                      <>
                        <button
                          type="button"
                          className="tg-btn-primary"
                          disabled={!canPlay}
                          onClick={() => void playerAction(client.player.togglePlay())}
                        >
                          {playback.isPlaying ? <PauseIcon size={13} /> : <PlayIcon size={13} />}
                          <span>{playback.isPlaying ? '暂停' : '继续播放'}</span>
                        </button>
                        <button
                          type="button"
                          className="tg-btn-glass"
                          disabled={!canPlay}
                          onClick={() => void playerAction(client.player.next())}
                        >
                          <NextSolidIcon size={13} />
                          <span>下一首</span>
                        </button>
                      </>
                    ) : (
                      <>
                        {localNowTrack && canAdd && (
                          <button
                            type="button"
                            className="tg-btn-primary"
                            onClick={() => void handleBringCurrentTrack()}
                          >
                            <PlayIcon size={12} />
                            <span className="ellipsis" style={{ maxWidth: 210 }}>
                              带入《{localNowTrack.title}》
                            </span>
                          </button>
                        )}
                        <button
                          type="button"
                          className={localNowTrack && canAdd ? 'tg-btn-secondary' : 'tg-btn-primary'}
                          disabled={!canAdd}
                          onClick={() => setShowPicker(true)}
                        >
                          <PlusIcon size={13} />
                          <span>{requestSong ? '去点歌' : '添加歌曲'}</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {current && (
                <RoomProgress
                  state={state}
                  snapshot={snapshot}
                  duration={current.track.durationMs}
                  enabled={canPlay}
                  onSeek={(positionMs) => void submit({ kind: 'seek', roomItemId: current.roomItemId, positionMs })}
                />
              )}

              {online && !canPlay && current && (
                <div className="tg-stage-note">当前房间由房主和管理员控制播放进度</div>
              )}

              {state.playbackError && (
                <div className="search-error-banner" role="status" style={{ marginTop: 6 }}>
                  <span>{state.playbackError.message}</span>
                  {['openPlugins', 'chooseSource', 'grantPermission'].includes(state.playbackError.action ?? '') && (
                    <button
                      type="button"
                      className="search-retry-btn"
                      onClick={() => nav.openSettingsTab('sources')}
                    >
                      打开音源设置
                    </button>
                  )}
                </div>
              )}
            </div>
          </section>

          {/* Clean Frameless Shared Queue & Requests */}
          <section className="tg-queue-sec" aria-label="房间播放队列">
            <div className="tg-queue-bar">
              <div className="tg-tabs" role="tablist" aria-label="房间队列视图">
                <button
                  type="button"
                  role="tab"
                  aria-selected={!manage || tab === 'queue'}
                  className={`tg-tab ${!manage || tab === 'queue' ? 'active' : ''}`}
                  onClick={() => setTab('queue')}
                >
                  <span>播放队列</span>
                  <span className="tg-tab-count mono">{queue.length}</span>
                </button>
                {manage && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'requests'}
                    className={`tg-tab ${tab === 'requests' ? 'active' : ''}`}
                    onClick={() => setTab('requests')}
                  >
                    <span>待审批点歌</span>
                    <span className={`tg-tab-count mono ${requests.length > 0 ? 'is-alert' : ''}`}>
                      {requests.length}
                    </span>
                  </button>
                )}
              </div>

              <button
                type="button"
                className={showPicker ? 'tg-btn-primary tg-sm-btn' : 'tg-btn-secondary tg-sm-btn'}
                disabled={!canAdd}
                aria-expanded={showPicker}
                onClick={() => setShowPicker((v) => !v)}
              >
                <PlusIcon size={12} />
                <span>{showPicker ? '收起点歌' : requestSong ? '点歌' : '添加歌曲'}</span>
              </button>
            </div>

            {showPicker && (
              <SongPicker
                enabled={canAdd}
                requestSong={requestSong}
                onAdd={(track) => submit({ kind: 'add', key: track.key })}
              />
            )}

            {manage && tab === 'requests' ? (
              requests.length ? (
                <div className="tg-track-list" role="list" aria-label="待审批点歌">
                  {requests.map((req) => (
                    <div key={req.requestId} className="tg-track-row" role="listitem">
                      <div className="tg-track-thumb">
                        {req.track.artwork.url ? (
                          <img className="img-fill" src={req.track.artwork.url} alt="" />
                        ) : (
                          <MusicNoteIcon size={14} />
                        )}
                      </div>
                      <div className="tg-track-meta">
                        <div className="tg-track-title ellipsis">{req.track.title}</div>
                        <div className="tg-track-sub ellipsis">
                          {req.track.artistText} · {memberName(req.requestedBy)} 点播
                        </div>
                      </div>
                      <div className="tg-track-actions visible">
                        <button
                          type="button"
                          className="tg-btn-primary tg-xs-btn"
                          disabled={!online}
                          onClick={() => void submit({ kind: 'review', requestId: req.requestId, approve: true })}
                        >
                          通过
                        </button>
                        <button
                          type="button"
                          className="tg-btn-secondary tg-xs-btn"
                          disabled={!online}
                          onClick={() => void submit({ kind: 'review', requestId: req.requestId, approve: false })}
                        >
                          驳回
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="tg-queue-empty">
                  <span>暂无待审批的点歌申请</span>
                </div>
              )
            ) : queue.length ? (
              <div className="tg-track-list" role="list" aria-label="房间队列">
                {queue.map((item, index) => {
                  const isCurrent = item === current;
                  return (
                    <div
                      key={item.roomItemId}
                      role="listitem"
                      className={`tg-track-row ${isCurrent ? 'is-active' : ''}`}
                      aria-current={isCurrent ? 'true' : undefined}
                      onDoubleClick={() => {
                        if (canPlay) void submit({ kind: 'play', roomItemId: item.roomItemId, positionMs: 0 });
                      }}
                    >
                      <span className="tg-track-idx mono">
                        {isCurrent && playback.isPlaying ? (
                          <span className="tg-eq is-live" aria-hidden="true">
                            <i />
                            <i />
                            <i />
                          </span>
                        ) : (
                          index + 1
                        )}
                      </span>
                      <div className="tg-track-thumb">
                        {item.track.artwork.url ? (
                          <img className="img-fill" src={item.track.artwork.url} alt="" />
                        ) : (
                          <MusicNoteIcon size={14} />
                        )}
                      </div>
                      <div className="tg-track-meta">
                        <div className="tg-track-title ellipsis">{item.track.title}</div>
                        <div className="tg-track-sub ellipsis">
                          {item.track.artistText} · {memberName(item.requestedBy)}
                        </div>
                      </div>
                      <div className="tg-track-actions">
                        {canPlay && (
                          <button
                            type="button"
                            className="tg-row-btn"
                            aria-label={`播放：${item.track.title}`}
                            title="播放此曲"
                            onClick={() => void submit({ kind: 'play', roomItemId: item.roomItemId, positionMs: 0 })}
                          >
                            <PlayIcon size={12} />
                          </button>
                        )}
                        {manage && (
                          <>
                            <button
                              type="button"
                              className="tg-row-btn"
                              aria-label={`上移：${item.track.title}`}
                              title="上移"
                              disabled={!online || index === 0}
                              onClick={() =>
                                void submit({
                                  kind: 'move',
                                  roomItemId: item.roomItemId,
                                  afterItemId: queue[index - 2]?.roomItemId ?? null,
                                })
                              }
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              className="tg-row-btn"
                              aria-label={`下移：${item.track.title}`}
                              title="下移"
                              disabled={!online || index === queue.length - 1}
                              onClick={() =>
                                void submit({
                                  kind: 'move',
                                  roomItemId: item.roomItemId,
                                  afterItemId: queue[index + 1].roomItemId,
                                })
                              }
                            >
                              ↓
                            </button>
                          </>
                        )}
                        {(manage || state.selfId === item.requestedBy) && (
                          <button
                            type="button"
                            className="tg-row-btn danger"
                            aria-label={`移除：${item.track.title}`}
                            title="移除"
                            disabled={!online}
                            onClick={() => void submit({ kind: 'remove', roomItemId: item.roomItemId })}
                          >
                            <CloseIcon size={11} />
                          </button>
                        )}
                      </div>
                      <span className="tg-track-dur mono">{formatDurationMs(item.track.durationMs)}</span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="tg-queue-empty">
                <span className="tg-empty-icon" aria-hidden="true">
                  <MusicNoteIcon size={18} />
                </span>
                <p>队列还是空的</p>
                <span className="tg-empty-sub">
                  点击右上角「{requestSong ? '点歌' : '添加歌曲'}」把喜欢的歌加入共听列表
                </span>
              </div>
            )}
          </section>
        </div>

        {/* Right: Full-Height Listening Room Chat */}
        <Chat snapshot={snapshot} state={state} name={memberName} canSend={canAdd} />
      </div>
    </div>
  );
}

function RoomProgress({
  state,
  snapshot,
  duration,
  enabled,
  onSeek,
}: {
  state: TogetherState;
  snapshot: RoomSnapshot;
  duration: number | null;
  enabled: boolean;
  onSeek: (positionMs: number) => void;
}) {
  const [now, setNow] = useState(Date.now);
  const [draft, setDraft] = useState<number | null>(null);
  const draftRef = useRef<number | null>(null);
  const { playback } = snapshot;

  useEffect(() => {
    setNow(Date.now());
    if (!playback.isPlaying) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [playback]);

  useEffect(() => {
    draftRef.current = null;
    setDraft(null);
  }, [playback.currentItemId]);

  const position = roomPosition(playback, state.clockOffsetMs, now);
  const shown = Math.min(draft ?? position, duration ?? Infinity);
  const pct = duration && duration > 0 ? Math.min(100, Math.max(0, (shown / duration) * 100)) : 0;

  const commit = () => {
    const value = draftRef.current;
    if (value === null) return;
    draftRef.current = null;
    setDraft(null);
    if (enabled) onSeek(value);
  };

  return (
    <div className="tg-progress mono">
      <span>{formatDurationMs(shown)}</span>
      {duration !== null ? (
        <input
          type="range"
          min={0}
          max={Math.max(0, duration)}
          step={1000}
          value={shown}
          disabled={!enabled || duration === 0}
          style={{ '--progress': `${pct}%` } as CSSProperties}
          aria-label="房间播放进度"
          aria-valuetext={formatDurationMs(shown)}
          onChange={(event) => {
            draftRef.current = Number(event.target.value);
            setDraft(draftRef.current);
          }}
          onPointerCancel={() => {
            draftRef.current = null;
            setDraft(null);
          }}
          onPointerUp={commit}
          onKeyUp={commit}
          onBlur={commit}
        />
      ) : (
        <span className="together-unknown-progress" />
      )}
      <span>{formatDurationMs(duration)}</span>
    </div>
  );
}

function SongPicker({
  enabled,
  requestSong,
  onAdd,
}: {
  enabled: boolean;
  requestSong: boolean;
  onAdd: (track: TrackSummary) => Promise<boolean>;
}) {
  const client = useDesktopClient();
  const lists = useLibrarySnapshot().playlists.filter(({ custom, systemFavorites }) => custom || systemFavorites);
  const [collection, setCollection] = useState('pl_fav');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<CatalogSearchState>();
  const [tracks, setTracks] = useState<TrackSummary[]>([]);
  const [visible, setVisible] = useState(PICKER_PAGE_SIZE);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const request = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    setTracks([]);
    setVisible(PICKER_PAGE_SIZE);
    setBusy(false);
    setFeedback('');
    if (collection !== 'search') {
      void client.library.getPlaylistDetail({ playlistId: collection }).then((result) => {
        if (!active) return;
        if (result.ok) setTracks(result.data.tracks);
        else setFeedback(result.error.message);
      });
    }
    return () => {
      active = false;
    };
  }, [client, collection]);

  useEffect(() => {
    if (collection !== 'search') return;
    const dispose = client.subscribe('catalog.searchChanged', (s) => {
      if (s.requestId === request.current) setSearch(s);
    });
    return () => {
      dispose();
      if (request.current) void client.catalog.cancelSearch({ requestId: request.current });
      request.current = null;
    };
  }, [client, collection]);

  const find = async (cursor: string | null = null) => {
    const term = cursor ? search?.query : query.trim();
    if (!term || busy) return;
    const requestId = (request.current = crypto.randomUUID());
    if (!cursor) {
      setSearch(undefined);
      setVisible(PICKER_PAGE_SIZE);
    }
    setFeedback('');
    setBusy(true);
    try {
      const result = await client.catalog.search({ query: term, scope: { kind: 'all' }, requestId, cursor });
      if (request.current !== requestId) return;
      if (result.ok) {
        const next = result.data;
        setSearch((latest) => (latest?.requestId === requestId && latest.finished ? latest : next));
        if (cursor) setVisible((count) => count + PICKER_PAGE_SIZE);
      } else setFeedback(result.error.message);
    } finally {
      if (request.current === requestId) setBusy(false);
    }
  };

  const online = (collection === 'search' ? (search?.items ?? []) : tracks).filter(
    (track) => track.key.kind === 'remote' && track.key.platform !== 'demo'
  );

  return (
    <div className="tg-picker">
      <div className="tg-picker-bar">
        <select
          className="input tg-picker-select"
          aria-label="歌曲来源"
          value={collection}
          onChange={(e) => {
            setSearch(undefined);
            setCollection(e.target.value);
          }}
        >
          {lists.map((playlist) => (
            <option key={playlist.id} value={playlist.id}>
              {playlist.name}
            </option>
          ))}
          <option value="search">搜索在线曲库</option>
        </select>

        {collection === 'search' && (
          <form
            className="tg-picker-search"
            onSubmit={(e) => {
              e.preventDefault();
              void find();
            }}
          >
            <input
              type="search"
              className="input"
              aria-label="搜索歌曲"
              placeholder="输入歌名或歌手…"
              maxLength={200}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button type="submit" className="tg-btn-primary tg-sm-btn" disabled={busy || !query.trim()}>
              搜索
            </button>
          </form>
        )}
      </div>

      {online.length ? (
        <div className="tg-picker-list">
          {online.slice(0, visible).map((track) => (
            <div key={track.id} className="tg-track-row compact">
              <div className="tg-track-thumb sm">
                {track.artwork.url ? <img className="img-fill" src={track.artwork.url} alt="" /> : <MusicNoteIcon size={13} />}
              </div>
              <div className="tg-track-meta">
                <div className="tg-track-title ellipsis">{track.title}</div>
                <div className="tg-track-sub ellipsis">{track.artistText}</div>
              </div>
              <button
                type="button"
                className="tg-ghost-pill"
                disabled={!enabled || busy}
                aria-label={`${requestSong ? '点歌' : '添加'}：${track.title}`}
                onClick={async () => {
                  if (await onAdd(track)) {
                    setFeedback(requestSong ? `已提交《${track.title}》，等待审批` : `已加入《${track.title}》`);
                  }
                }}
              >
                加入
              </button>
            </div>
          ))}
        </div>
      ) : (
        <div className="tg-queue-empty compact">
          {busy || (request.current && search && !search.finished) ? '正在搜索…' : '暂无可添加的在线曲目'}
        </div>
      )}

      {online.length > visible ? (
        <button type="button" className="tg-text-link" onClick={() => setVisible((c) => c + PICKER_PAGE_SIZE)}>
          显示更多歌曲
        </button>
      ) : (
        search?.nextCursor && (
          <button type="button" className="tg-text-link" disabled={busy} onClick={() => void find(search.nextCursor)}>
            加载更多搜索结果
          </button>
        )
      )}

      {feedback && (
        <div className="tg-picker-feedback" role="status">
          {feedback}
        </div>
      )}
    </div>
  );
}

function Chat({
  snapshot,
  state,
  name,
  canSend,
}: {
  snapshot: RoomSnapshot;
  state: TogetherState;
  name: (id: string) => string;
  canSend: boolean;
}) {
  const client = useDesktopClient();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const messagesRef = useRef<HTMLDivElement>(null);
  const size = utf8Length(text);
  const overLimit = size > ROOM_TEXT_MAX;

  useEffect(() => {
    if (messagesRef.current) messagesRef.current.scrollTop = messagesRef.current.scrollHeight;
  }, [snapshot.messages]);

  const sendMessage = async () => {
    if (!canSend || busy || !text.trim() || overLimit) return;
    setBusy(true);
    setError('');
    try {
      const result = await client.together.dispatch({ kind: 'chat', text: text.trim() });
      if (result.ok) setText('');
      else setError(result.error.message);
    } finally {
      setBusy(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void sendMessage();
    }
  };

  return (
    <aside className="tg-chat-panel" aria-label="房间聊天">
      <div className="tg-chat-head">
        <h3>房间聊天</h3>
        <span className="tg-chat-sub">{snapshot.members.length} 人在线</span>
      </div>

      <div ref={messagesRef} className="tg-chat-stream" role="log" aria-label="聊天记录" aria-relevant="additions">
        {snapshot.messages.length === 0 ? (
          <div className="tg-chat-empty">
            <span className="tg-chat-empty-ic" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
              </svg>
            </span>
            <p>还没有消息</p>
            <span>聊聊正在听的歌，或分享此刻心情</span>
          </div>
        ) : (
          snapshot.messages.map((message) => {
            const mine = message.senderId === state.selfId;
            const sender = name(message.senderId);
            const timeText = formatMessageTime(message.createdAt);
            return (
              <div key={message.messageId} className={`tg-msg ${mine ? 'mine' : ''}`}>
                {!mine && (
                  <span className="tg-mini-avatar" aria-hidden="true">
                    {memberInitial(sender)}
                  </span>
                )}
                <div className="tg-msg-body">
                  <div className="tg-msg-meta">
                    {!mine && <span className="tg-msg-sender">{sender}</span>}
                    {timeText && <span className="tg-msg-time mono">{timeText}</span>}
                  </div>
                  <div className="tg-msg-bubble">{message.text}</div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {error && (
        <div className="tg-chat-error" role="alert">
          {error}
        </div>
      )}
      {overLimit && (
        <div className="tg-chat-error" role="alert">
          消息内容过长，请精简后再发送
        </div>
      )}

      <form
        className="tg-chat-input-bar"
        onSubmit={(e) => {
          e.preventDefault();
          void sendMessage();
        }}
      >
        <textarea
          rows={1}
          className="tg-chat-input"
          aria-label="聊天消息"
          value={text}
          maxLength={ROOM_TEXT_MAX}
          placeholder={canSend ? '聊聊这首歌… (Enter 发送)' : '当前状态暂不可发言'}
          disabled={!canSend || busy}
          onKeyDown={handleKeyDown}
          onChange={(e) => setText(e.target.value)}
        />
        <button
          type="submit"
          className="tg-chat-send-btn"
          aria-label="发送消息"
          title="发送消息 (Enter)"
          disabled={!canSend || busy || !text.trim() || overLimit}
        >
          <SendIcon size={14} />
        </button>
      </form>
    </aside>
  );
}
