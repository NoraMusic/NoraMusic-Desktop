import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from 'react';
import type { CatalogSearchState, Result, TrackSummary } from '../../shared';
import {
  ROOM_CODE_MAX, ROOM_NAME_MAX, ROOM_TEXT_MAX, roomCanManage, roomCanPlay, roomEntryError, roomPosition, utf8Length,
  type CreateRoomInput, type RoomAction, type RoomRole, type RoomSnapshot, type TogetherState,
} from '../../shared/together';
import { useDesktopClient, useDesktopSettings, useLibrarySnapshot } from '../client';
import { useCloud } from '../client/useCloud';
import { useTogether } from '../client/useTogether';
import { useUI } from '../state/UIContext';
import { useNavigation } from '../state/NavigationContext';
import { formatDurationMs, NextSolidIcon, PauseIcon, PlayIcon, PlusIcon } from '../components/Icons';
import { requireResult } from '../components/LibraryDialogs';

const ROLES: Record<RoomRole, string> = { owner: '房主', admin: '管理员', member: '成员', guest: '访客' };
const PICKER_PAGE_SIZE = 24;
const defaultRoom = {
  name: '', type: 'multi', joinPolicy: 'open', playbackPermission: 'owner_admin', songRequestPolicy: 'approval',
} satisfies CreateRoomInput;

function HeadphonesIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 14v-2a9 9 0 0 1 18 0v2" />
      <path d="M3 13h2a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2 2 2 0 0 1-2-2z" />
      <path d="M21 13h-2a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2 2 2 0 0 0 2-2z" />
    </svg>
  );
}

function RoomCreateIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9" />
      <path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5" />
      <circle cx="12" cy="12" r="2.2" />
      <path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5" />
      <path d="M19.1 4.9C23 8.8 23 15.1 19.1 19" />
    </svg>
  );
}

function RoomJoinIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
      <polyline points="10 17 15 12 10 7" />
      <line x1="15" y1="12" x2="3" y2="12" />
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

function ClockIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <polyline points="12 7 12 12 15 15" />
    </svg>
  );
}

function UsersIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  );
}

function ChatBubbleIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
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

export function TogetherPage() {
  const room = useTogether();
  const cloud = useCloud();
  const { cloudServerUrl } = useDesktopSettings();
  const { openModal } = useUI();
  const client = useDesktopClient();
  const signedIn = Boolean(cloud.account && cloudServerUrl);

  return (
    <div className="together-page">
      <header className="page-header together-page-header">
        <div className="together-page-title">
          <h1 className="h1">一起听</h1>
          {!room.snapshot && (
            <p className="together-page-sub">
              与好友实时同步播放进度、共享点歌队列与房间聊天
            </p>
          )}
        </div>
        {signedIn && !room.snapshot && cloud.account && (
          <div className="together-account-pill" title={cloud.account.email}>
            <span className="together-account-avatar" aria-hidden="true">
              {memberInitial(cloud.account.nickname || cloud.account.email)}
            </span>
            <span className="ellipsis">{cloud.account.nickname || cloud.account.email}</span>
          </div>
        )}
      </header>

      {room.snapshot ? (
        <LiveRoom key={room.snapshot.room.roomId} state={room} snapshot={room.snapshot} />
      ) : room.connection !== 'idle' ? (
        <section className="together-panel together-entry-state">
          <div className="together-entry-emblem connecting" aria-hidden="true">
            <HeadphonesIcon size={28} />
          </div>
          <h2>{room.connection === 'reconnecting' ? '正在重新连接房间' : '正在进入房间'}</h2>
          <p role="status">{room.error || '正在等待服务器返回房间状态…'}</p>
          <button type="button" className="btn" onClick={() => void client.together.leave()}>
            取消连接
          </button>
        </section>
      ) : !signedIn ? (
        <section className="together-panel together-entry-state">
          <div className="together-entry-emblem" aria-hidden="true">
            <HeadphonesIcon size={28} />
          </div>
          <h2>与朋友一起听歌</h2>
          <p>登录 NoraMusic 云账号，即可和手机或桌面端好友共享队列、进度与聊天。</p>
          <div className="together-feature-pills" aria-hidden="true">
            <span>毫秒级进度同步</span>
            <span>跨端共享队列</span>
            <span>实时点歌与聊天</span>
          </div>
          {room.error && (
            <p className="together-error" role="alert">
              {room.error}
            </p>
          )}
          <button type="button" className="btn primary lg" onClick={() => openModal({ kind: 'login' })}>
            前往登录云账号
          </button>
        </section>
      ) : (
        <Lobby state={room} />
      )}
    </div>
  );
}

function Lobby({ state }: { state: TogetherState }) {
  const client = useDesktopClient();
  const [room, setRoom] = useState<CreateRoomInput>(defaultRoom);
  const [roomId, setRoomId] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [error, setError] = useState<{ where: 'create' | 'join'; message: string }>();
  const [pending, setPending] = useState(false);
  const joinField = useRef<HTMLInputElement>(null);

  const submit = async (event: FormEvent, where: 'create' | 'join') => {
    event.preventDefault();
    if (pending) return;
    const entry = { roomId: roomId.trim(), ...(joinCode && { accessCode: joinCode }) };
    const issue = roomEntryError(where === 'create' ? { ...room } : entry, where);
    if (issue) {
      setError({ where, message: issue });
      return;
    }
    setPending(true);
    setError(undefined);
    try {
      const result = where === 'create' ? await client.together.create(room) : await client.together.join(entry);
      if (!result.ok) setError({ where, message: result.error.message });
      else {
        setJoinCode('');
        setRoom(defaultRoom);
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      {state.error && state.error !== error?.message && (
        <p className="together-error together-banner-error" role="alert">
          {state.error}
        </p>
      )}

      <div className="together-lobby-grid">
        <form className="together-panel together-card together-form" onSubmit={(event) => void submit(event, 'create')}>
          <div className="together-card-head">
            <span className="together-card-icon accent" aria-hidden="true">
              <RoomCreateIcon size={18} />
            </span>
            <div className="together-card-head-text">
              <h2>创建房间</h2>
              <p>自定义房间权限与点歌规则，发起同步聆听</p>
            </div>
          </div>

          <div className="together-form-body">
            <label className="together-field">
              <span className="together-field-label">房间名称</span>
              <input
                className="input"
                required
                maxLength={ROOM_NAME_MAX}
                placeholder="例如：深夜电台、周末自习室"
                value={room.name}
                onChange={(event) => setRoom({ ...room, name: event.target.value })}
              />
            </label>

            <div className="together-form-pair">
              <label className="together-field">
                <span className="together-field-label">房间人数</span>
                <select
                  className="input together-select"
                  value={room.type}
                  onChange={(event) => setRoom({ ...room, type: event.target.value as CreateRoomInput['type'] })}
                >
                  <option value="multi">多人房间</option>
                  <option value="duo">双人房间</option>
                </select>
              </label>

              <label className="together-field">
                <span className="together-field-label">加入方式</span>
                <select
                  className="input together-select"
                  value={room.joinPolicy}
                  onChange={(event) =>
                    setRoom({
                      ...room,
                      joinPolicy: event.target.value as CreateRoomInput['joinPolicy'],
                      accessCode: undefined,
                    })
                  }
                >
                  <option value="open">公开</option>
                  <option value="code_required">需要访问码</option>
                </select>
              </label>
            </div>

            {room.joinPolicy === 'code_required' && (
              <div className="together-form-field">
                <label className="together-field">
                  <span className="together-field-label">创建访问码</span>
                  <input
                    type="password"
                    autoComplete="off"
                    className="input"
                    required
                    maxLength={ROOM_CODE_MAX}
                    placeholder="设置房间访问密码"
                    aria-describedby="create-room-code-help"
                    value={room.accessCode ?? ''}
                    onChange={(event) => setRoom({ ...room, accessCode: event.target.value })}
                  />
                </label>
                <small id="create-room-code-help">使用 6–64 字节的访问码</small>
              </div>
            )}

            <div className="together-form-pair">
              <label className="together-field">
                <span className="together-field-label">播放控制</span>
                <select
                  className="input together-select"
                  value={room.playbackPermission}
                  onChange={(event) =>
                    setRoom({
                      ...room,
                      playbackPermission: event.target.value as CreateRoomInput['playbackPermission'],
                    })
                  }
                >
                  <option value="owner_admin">房主和管理员</option>
                  <option value="all_members">全员</option>
                </select>
              </label>

              <label className="together-field">
                <span className="together-field-label">点歌方式</span>
                <select
                  className="input together-select"
                  value={room.songRequestPolicy}
                  onChange={(event) =>
                    setRoom({
                      ...room,
                      songRequestPolicy: event.target.value as CreateRoomInput['songRequestPolicy'],
                    })
                  }
                >
                  <option value="approval">需要审批</option>
                  <option value="direct">直接入队</option>
                </select>
              </label>
            </div>
          </div>

          {error?.where === 'create' && (
            <p className="together-error" role="alert">
              {error.message}
            </p>
          )}

          <div className="together-card-footer">
            <button type="submit" className="btn primary together-submit-btn" disabled={pending}>
              创建房间
            </button>
          </div>
        </form>

        <form className="together-panel together-card together-form" onSubmit={(event) => void submit(event, 'join')}>
          <div className="together-card-head">
            <span className="together-card-icon" aria-hidden="true">
              <RoomJoinIcon size={18} />
            </span>
            <div className="together-card-head-text">
              <h2>加入房间</h2>
              <p>输入好友分享的房间号，立即同步当前播放</p>
            </div>
          </div>

          <div className="together-form-body">
            <label className="together-field">
              <span className="together-field-label">房间号</span>
              <input
                ref={joinField}
                className="input mono"
                value={roomId}
                required
                maxLength={128}
                autoComplete="off"
                placeholder="输入房间号"
                onChange={(event) => setRoomId(event.target.value)}
              />
            </label>

            <label className="together-field">
              <span className="together-field-label">访问码（如有）</span>
              <input
                type="password"
                autoComplete="off"
                className="input"
                value={joinCode}
                maxLength={ROOM_CODE_MAX}
                placeholder="公开房间可留空"
                onChange={(event) => setJoinCode(event.target.value)}
              />
            </label>

            <div className="together-join-tip">
              <span>支持与手机端、桌面端好友跨设备实时同步队列与播放进度。</span>
            </div>
          </div>

          {error?.where === 'join' && (
            <p className="together-error" role="alert">
              {error.message}
            </p>
          )}

          <div className="together-card-footer">
            <button type="submit" className="btn primary together-submit-btn" disabled={pending}>
              加入房间
            </button>
          </div>
        </form>
      </div>

      <section className="together-panel together-recent-panel">
        <div className="together-section-header">
          <div className="together-section-title">
            <ClockIcon size={15} />
            <h2>最近房间</h2>
            {state.recent.length > 0 && <span className="mini-tag">{state.recent.length}</span>}
          </div>
        </div>

        {state.recent.length ? (
          <ul className="together-recent-grid">
            {state.recent.map((entry) => (
              <li key={entry.roomId} className="together-recent-card">
                <div className="together-recent-main">
                  <div className="together-recent-top">
                    <strong className="ellipsis">{entry.name}</strong>
                    <span className="mini-tag">{entry.type === 'duo' ? '双人房间' : '多人房间'}</span>
                  </div>
                  <div className="together-recent-meta">
                    <code className="mono">{entry.roomId}</code>
                    <small>{new Date(entry.joinedAtMs).toLocaleString('zh-CN')}</small>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setRoomId(entry.roomId);
                    setJoinCode('');
                    joinField.current?.focus();
                  }}
                >
                  填入房间号
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <div className="together-empty-inline">
            <p>加入房间后可在这里找回房间号。</p>
          </div>
        )}
      </section>
    </>
  );
}

function LiveRoom({ snapshot, state }: { snapshot: RoomSnapshot; state: TogetherState }) {
  const client = useDesktopClient();
  const ui = useUI();
  const nav = useNavigation();
  const { room, members, queue, requests, playback } = snapshot;
  const [tab, setTab] = useState<'queue' | 'requests'>('queue');
  const [showPicker, setShowPicker] = useState(false);
  const [roomActionError, setRoomActionError] = useState('');
  const [leaving, setLeaving] = useState(false);
  const online = state.connection === 'connected';
  const role = members.find(({ userId }) => userId === state.selfId)?.role;
  const manage = roomCanManage(role);
  const canPlay = online && roomCanPlay(room, role);
  const canAdd = online && Boolean(role && role !== 'guest');
  const current = queue.find(({ roomItemId }) => roomItemId === playback.currentItemId);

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
  const copyRoomId = async () => {
    const result = await client.together.copyRoomId();
    if (result.ok) ui.showToast('已复制房间号');
    else setRoomActionError(result.error.message);
  };
  const memberName = (id: string) =>
    members.find(({ userId }) => userId === id)?.nickname || (id === state.selfId ? '我' : id);
  const transferOwner = (userId: string) =>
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
  const requestSong = !manage && room.songRequestPolicy === 'approval';

  return (
    <>
      <section className="together-panel together-room-header">
        <div className="together-room-heading">
          <div className="together-room-identity">
            <div className="together-room-title-row">
              <h2>{room.name}</h2>
              <span className={`together-connection${online ? ' online' : ''}`} role="status">
                {online ? '已连接' : '重连中'}
                {online && state.latencyMs !== null ? ` · ${state.latencyMs} ms` : ''}
              </span>
            </div>
            <div className="together-room-badges">
              {role && <span className={`mini-tag${role === 'owner' ? ' accent' : ''}`}>{ROLES[role]}</span>}
              <span className="mini-tag">
                {room.type === 'duo' ? '双人房间' : '多人房间'} · {members.length} 人
              </span>
              <span className="together-policy-summary">
                {room.joinPolicy === 'open' ? '公开加入' : '访问码加入'} ·{' '}
                {room.playbackPermission === 'all_members' ? '全员可控制播放' : '房主和管理员控制播放'} ·{' '}
                {room.songRequestPolicy === 'approval' ? '点歌需要审批' : '点歌直接入队'}
              </span>
            </div>
          </div>

          <div className="together-room-actions">
            <div className="together-room-id-pill">
              <span className="together-room-id-text">
                房间号 <code className="mono">{room.roomId}</code>
              </span>
              <button type="button" className="btn together-copy-btn" onClick={() => void copyRoomId()}>
                <CopyIcon size={12} />
                <span>复制房间号</span>
              </button>
            </div>

            <button
              type="button"
              className="danger-btn together-leave-btn"
              disabled={leaving}
              onClick={async () => {
                setLeaving(true);
                try {
                  await playerAction(client.together.leave());
                } finally {
                  setLeaving(false);
                }
              }}
            >
              {leaving ? '正在离开…' : '离开房间'}
            </button>
          </div>
        </div>

        {(roomActionError || state.error) && (
          <p className="together-error" role="alert">
            {roomActionError || state.error}
          </p>
        )}
      </section>

      <section className="together-panel together-playback" aria-label="播放同步">
        <div className="together-playback-stage">
          <div className="together-now">
            <div className={`together-now-art${current?.track.artwork.url ? '' : ' placeholder'}`}>
              {current?.track.artwork.url ? (
                <img src={current.track.artwork.url} alt="" />
              ) : (
                <MusicNoteIcon size={28} />
              )}
            </div>
            <div className="together-now-meta">
              <div className="together-now-kicker">
                <span className={`together-live-badge${playback.isPlaying ? ' playing' : ''}`}>
                  {current ? (playback.isPlaying ? '正在同步播放' : '已暂停') : '等待播放'}
                </span>
                {current && <span className="together-requester-chip">点歌：{memberName(current.requestedBy)}</span>}
              </div>
              <h2 className="ellipsis">{current?.track.title ?? '还没有开始播放'}</h2>
              <p className="ellipsis">{current?.track.artistText ?? '添加一首歌后，从房间队列开始播放。'}</p>
            </div>
          </div>

          <div className="together-controls">
            <button
              type="button"
              className="btn primary"
              disabled={!canPlay || !queue.length}
              onClick={() => void playerAction(client.player.togglePlay())}
            >
              {playback.isPlaying ? <PauseIcon size={13} /> : <PlayIcon size={13} />}
              <span>{playback.isPlaying ? '暂停' : '播放'}</span>
            </button>
            <button
              type="button"
              className="btn"
              disabled={!canPlay || !queue.length}
              onClick={() => void playerAction(client.player.next())}
            >
              <NextSolidIcon size={13} />
              <span>下一首</span>
            </button>
            <button
              type="button"
              className="btn"
              disabled={!online}
              onClick={() => void playerAction(client.together.align())}
            >
              <SyncIcon size={13} />
              <span>重新对齐进度</span>
            </button>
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

        {online && !canPlay && <p className="together-permission-note">当前房间仅房主和管理员可控制播放。</p>}

        {state.playbackError && (
          <div className="together-source-warning" role="status">
            <span>{state.playbackError.message}</span>
            {['openPlugins', 'chooseSource', 'grantPermission'].includes(state.playbackError.action ?? '') && (
              <button type="button" className="btn" onClick={() => nav.openSettingsTab('sources')}>
                打开音源设置
              </button>
            )}
          </div>
        )}
      </section>

      <div className="together-layout">
        <section className="together-panel together-queue">
          <div className="together-section-header">
            <div className="seg-control" aria-label="房间队列视图">
              <button
                type="button"
                aria-pressed={!manage || tab === 'queue'}
                className={`seg-tab ${!manage || tab === 'queue' ? 'active' : ''}`}
                onClick={() => setTab('queue')}
              >
                队列 ({queue.length})
              </button>
              {manage && (
                <button
                  type="button"
                  aria-pressed={tab === 'requests'}
                  className={`seg-tab ${tab === 'requests' ? 'active' : ''}`}
                  onClick={() => setTab('requests')}
                >
                  待审批点歌 ({requests.length})
                </button>
              )}
            </div>

            <button
              type="button"
              className={`btn ${showPicker ? 'tinted' : ''}`}
              disabled={!canAdd}
              aria-expanded={showPicker}
              onClick={() => setShowPicker(!showPicker)}
            >
              <PlusIcon size={13} />
              <span>{requestSong ? '点歌' : '添加歌曲'}</span>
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
              <ol className="together-rows" aria-label="待审批点歌">
                {requests.map((request) => (
                  <li key={request.requestId} className="together-track-row">
                    <div className="together-row-thumb">
                      {request.track.artwork.url ? (
                        <img src={request.track.artwork.url} alt="" />
                      ) : (
                        <MusicNoteIcon size={14} />
                      )}
                    </div>
                    <div className="together-row-title">
                      <strong>{request.track.title}</strong>
                      <small>
                        {request.track.artistText} · {memberName(request.requestedBy)}
                      </small>
                    </div>
                    <div className="together-controls">
                      <button
                        type="button"
                        className="btn primary together-mini-btn"
                        disabled={!online}
                        onClick={() => void submit({ kind: 'review', requestId: request.requestId, approve: true })}
                      >
                        通过
                      </button>
                      <button
                        type="button"
                        className="btn together-mini-btn"
                        disabled={!online}
                        onClick={() => void submit({ kind: 'review', requestId: request.requestId, approve: false })}
                      >
                        驳回
                      </button>
                    </div>
                  </li>
                ))}
              </ol>
            ) : (
              <div className="together-empty-inline">
                <p>没有待审批的点歌。</p>
              </div>
            )
          ) : queue.length ? (
            <ol className="together-rows" aria-label="房间队列">
              {queue.map((item, index) => (
                <li
                  key={item.roomItemId}
                  className="together-track-row"
                  aria-current={item === current ? 'true' : undefined}
                >
                  <span className="together-queue-index mono">{index + 1}</span>
                  <div className="together-row-thumb">
                    {item.track.artwork.url ? (
                      <img src={item.track.artwork.url} alt="" />
                    ) : (
                      <MusicNoteIcon size={14} />
                    )}
                  </div>
                  <div className="together-row-title">
                    <strong>{item.track.title}</strong>
                    <small>
                      {item.track.artistText} · {memberName(item.requestedBy)}
                    </small>
                  </div>
                  <div className="together-controls together-row-actions">
                    <button
                      type="button"
                      className="btn together-icon-btn"
                      aria-label={`播放：${item.track.title}`}
                      disabled={!canPlay}
                      onClick={() => void submit({ kind: 'play', roomItemId: item.roomItemId, positionMs: 0 })}
                    >
                      <PlayIcon size={12} />
                    </button>
                    {manage && (
                      <>
                        <button
                          type="button"
                          className="btn together-icon-btn"
                          aria-label={`上移：${item.track.title}`}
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
                          className="btn together-icon-btn"
                          aria-label={`下移：${item.track.title}`}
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
                        className="btn together-mini-btn"
                        disabled={!online}
                        aria-label={`移除：${item.track.title}`}
                        onClick={() => void submit({ kind: 'remove', roomItemId: item.roomItemId })}
                      >
                        移除
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <div className="together-empty-inline">
              <p>队列为空。可从收藏、歌单或搜索结果添加在线歌曲。</p>
            </div>
          )}
        </section>

        <aside className="together-side" aria-label="房间成员与聊天">
          <section className="together-panel">
            <div className="together-section-header">
              <div className="together-section-title">
                <UsersIcon size={15} />
                <h2>在线成员</h2>
                <span className="mini-tag">{members.length}</span>
              </div>
            </div>
            <ul className="together-rows together-members-list" aria-label="在线成员">
              {members.map((member) => {
                const displayName = memberName(member.userId);
                return (
                  <li key={member.userId}>
                    <div className="together-member-avatar" aria-hidden="true">
                      <span>{memberInitial(displayName)}</span>
                      <span className="together-online-dot" />
                    </div>
                    <div className="together-row-title">
                      <strong>{displayName}</strong>
                      <small>
                        {ROLES[member.role]}
                        {member.userId === state.selfId ? ' · 你' : ''}
                      </small>
                    </div>
                    {role === 'owner' && member.userId !== state.selfId && member.role !== 'guest' && (
                      <button
                        type="button"
                        className="btn together-mini-btn"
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
          </section>

          <Chat snapshot={snapshot} state={state} name={memberName} canSend={canAdd} />
        </aside>
      </div>
    </>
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
    <div className="together-progress mono">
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
    const dispose = client.subscribe('catalog.searchChanged', (state) => {
      if (state.requestId === request.current) setSearch(state);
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
    <div className="together-picker">
      <div className="together-picker-toolbar">
        <label className="together-field together-picker-source">
          <span className="together-field-label">歌曲来源</span>
          <select
            className="input together-select"
            value={collection}
            onChange={(event) => {
              setSearch(undefined);
              setCollection(event.target.value);
            }}
          >
            {lists.map((playlist) => (
              <option key={playlist.id} value={playlist.id}>
                {playlist.name}
              </option>
            ))}
            <option value="search">搜索曲库</option>
          </select>
        </label>

        {collection === 'search' && (
          <form
            className="together-picker-search"
            onSubmit={(event) => {
              event.preventDefault();
              void find();
            }}
          >
            <input
              type="search"
              className="input"
              aria-label="搜索歌曲"
              placeholder="输入歌名或歌手"
              maxLength={200}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <button type="submit" className="btn primary" disabled={busy || !query.trim()}>
              搜索
            </button>
          </form>
        )}
      </div>

      {search?.partialError && <p role="status">{search.partialError.message}</p>}

      {online.length ? (
        <ul className="together-rows">
          {online.slice(0, visible).map((track) => (
            <li key={track.id} className="together-track-row">
              <div className="together-row-thumb">
                {track.artwork.url ? <img src={track.artwork.url} alt="" /> : <MusicNoteIcon size={14} />}
              </div>
              <div className="together-row-title">
                <strong>{track.title}</strong>
                <small>{track.artistText}</small>
              </div>
              <button
                type="button"
                className="btn together-mini-btn"
                disabled={!enabled || busy}
                aria-label={`${requestSong ? '点歌' : '添加'}：${track.title}`}
                onClick={async () => {
                  if (await onAdd(track)) {
                    setFeedback(requestSong ? '已提交点歌，等待审批。' : `已添加《${track.title}》`);
                  }
                }}
              >
                加入
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="together-empty-inline">
          <p>{busy || (request.current && search && !search.finished) ? '正在搜索…' : '暂无可添加的在线曲目。'}</p>
        </div>
      )}

      {online.length > visible ? (
        <button type="button" className="btn" onClick={() => setVisible((count) => count + PICKER_PAGE_SIZE)}>
          显示更多歌曲
        </button>
      ) : (
        search?.nextCursor && (
          <button type="button" className="btn" disabled={busy} onClick={() => void find(search.nextCursor)}>
            加载更多搜索结果
          </button>
        )
      )}

      {feedback && (
        <p className="together-picker-feedback" role="status">
          {feedback}
        </p>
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
  const messages = useRef<HTMLDivElement>(null);
  const size = utf8Length(text);

  useEffect(() => {
    if (messages.current) messages.current.scrollTop = messages.current.scrollHeight;
  }, [snapshot.messages]);

  const sendMessage = async () => {
    if (!canSend || busy || !text.trim() || size > ROOM_TEXT_MAX) return;
    setBusy(true);
    setError('');
    try {
      const result = await client.together.dispatch({ kind: 'chat', text });
      if (result.ok) setText('');
      else setError(result.error.message);
    } finally {
      setBusy(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      void sendMessage();
    }
  };

  return (
    <section className="together-panel together-chat">
      <div className="together-section-header">
        <div className="together-section-title">
          <ChatBubbleIcon size={15} />
          <h2>房间聊天</h2>
        </div>
      </div>

      <div ref={messages} className="together-chat-log" role="log" aria-label="聊天记录" aria-relevant="additions">
        {snapshot.messages.length === 0 && (
          <div className="together-chat-empty">
            <p>暂无消息。</p>
          </div>
        )}
        {snapshot.messages.map((message) => {
          const mine = message.senderId === state.selfId;
          const timeText = formatMessageTime(message.createdAt);
          return (
            <div key={message.messageId} className={`together-message${mine ? ' mine' : ''}`}>
              <div className="together-message-meta">
                <strong>{name(message.senderId)}</strong>
                {timeText && <span className="mono">{timeText}</span>}
              </div>
              <p>{message.text}</p>
            </div>
          );
        })}
      </div>

      <form
        className="together-form together-chat-composer"
        onSubmit={(event) => {
          event.preventDefault();
          void sendMessage();
        }}
      >
        <label className="together-field">
          <span className="together-field-label">聊天消息</span>
          <textarea
            className="input"
            rows={2}
            value={text}
            maxLength={ROOM_TEXT_MAX}
            placeholder="发条消息聊聊这首歌… (⌘/Ctrl + Enter 发送)"
            disabled={!canSend || busy}
            aria-describedby="chat-count"
            onKeyDown={handleKeyDown}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        <div className="together-section-header">
          <small id="chat-count" className={size > ROOM_TEXT_MAX ? 'together-error' : undefined}>
            {size} / {ROOM_TEXT_MAX} 字节
          </small>
          <button
            type="submit"
            className="btn primary"
            disabled={!canSend || busy || !text.trim() || size > ROOM_TEXT_MAX}
          >
            发送消息
          </button>
        </div>
        {error && (
          <p className="together-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </section>
  );
}
