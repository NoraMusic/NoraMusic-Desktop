import React, { useState } from 'react';
import {
  useDesktopClient,
  usePlayerSnapshot,
  useQueueSnapshot,
} from '../client';
import { usePreferences } from '../state/PreferencesContext';
import { useUI } from '../state/UIContext';
import {
  NextSolidIcon,
  PauseIcon,
  PlayIcon,
  PrevSolidIcon,
} from '../components/Icons';

type TogetherSubView = 'lobby' | 'create' | 'join' | 'room';
type RoomTab = 'queue' | 'requests' | 'chat';

export const TogetherPage: React.FC = () => {
  const client = useDesktopClient();
  const player = usePlayerSnapshot();
  const queue = useQueueSnapshot();
  const { prefs, patchPrefs } = usePreferences();
  const ui = useUI();

  const [subView, setSubView] = useState<TogetherSubView>(
    prefs.togetherRoom ? 'room' : 'lobby'
  );
  const [roomTab, setRoomTab] = useState<RoomTab>('queue');
  const [stageExpanded, setStageExpanded] = useState(true);

  // Create room form state
  const [duo, setDuo] = useState(false);
  const [roomName, setRoomName] = useState('深夜华语无损电台');
  const [accessCode, setAccessCode] = useState('');
  const [showCode, setShowCode] = useState(false);
  const [playbackPerm, setPlaybackPerm] = useState<'owner_admin' | 'all_members'>('owner_admin');
  const [requestPolicy, setRequestPolicy] = useState<'approval' | 'direct'>('approval');

  // Join room form state
  const [joinRoomId, setJoinRoomId] = useState('');
  const [joinCode, setJoinCode] = useState('');

  // Chat input state
  const [chatInput, setChatInput] = useState('');

  const ensureReady = (): boolean => {
    if (!prefs.cloudServerConnected || !prefs.loggedIn) {
      ui.openModal({
        kind: 'login',
        initialTab: prefs.cloudServerConnected ? 'account' : 'server',
      });
      return false;
    }
    return true;
  };

  const enterRoom = (
    id: string,
    name: string,
    isDuo: boolean,
    code: string,
    isOwner: boolean
  ) => {
    patchPrefs({
      togetherRoom: {
        id,
        name,
        duo: isDuo,
        accessCode: code,
        isOwner,
        playbackPermission: playbackPerm,
        songRequestPolicy: requestPolicy,
        members: [
          { id: 'u_me', name: prefs.userName || '我', isOwner },
          { id: 'u_k', name: 'K', isOwner: !isOwner },
          ...(!isDuo ? [{ id: 'u_m', name: 'M', isOwner: false }] : []),
        ],
        latencyMs: 18,
      },
    });
    setSubView('room');
    ui.showToast(`已进入一起听房间「${name}」`);
  };

  const handleCreateSubmit = () => {
    if (!ensureReady()) return;
    const clean = roomName.trim() || '我的音乐房间';
    const id = `NORA-${Math.floor(100 + Math.random() * 900)}`;
    enterRoom(id, clean, duo, accessCode.trim(), true);
  };

  const handleJoinSubmit = () => {
    if (!ensureReady()) return;
    const raw = joinRoomId.trim();
    if (!raw) {
      ui.showToast('请输入房间号或邀请文本');
      return;
    }
    const idMatch = raw.match(/NORA-\d+/i);
    const id = idMatch ? idMatch[0].toUpperCase() : raw.toUpperCase();
    enterRoom(id, `房间 ${id}`, false, joinCode.trim(), false);
  };

  const handleSendChat = (text?: string) => {
    const content = (text ?? chatInput).trim();
    if (!content) return;
    patchPrefs({
      togetherMessages: [
        ...prefs.togetherMessages,
        { id: `msg_${Date.now()}`, user: prefs.userName || '我', text: content },
      ],
    });
    if (!text) setChatInput('');
  };

  const room = prefs.togetherRoom;
  const canCtrl = Boolean(room && (room.isOwner || room.playbackPermission === 'all_members'));
  const isPlaying = player.status === 'playing';
  const track = player.track;

  if (subView === 'room' && room) {
    return (
      <>
        <div className="page-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h1 className="h1" style={{ fontSize: 28 }}>
              {room.name}
            </h1>
            <span className="mini-tag">{room.duo ? '双人房' : '多人房'}</span>
            <span className="mini-tag mono">#{room.id}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              className="btn primary"
              onClick={() => ui.openModal({ kind: 'roomSongPicker' })}
            >
              点歌
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => ui.openModal({ kind: 'roomInvite' })}
            >
              邀请好友
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => setStageExpanded((v) => !v)}
            >
              {stageExpanded ? '收起舞台' : '展开舞台'}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => ui.openModal({ kind: 'roomSettings' })}
            >
              房间设置
            </button>
            <button
              type="button"
              className="danger-btn"
              onClick={() => {
                patchPrefs({ togetherRoom: null });
                setSubView('lobby');
                ui.showToast('已离开一起听房间');
              }}
            >
              离开房间
            </button>
          </div>
        </div>

        {stageExpanded && (
          <div className="tg-stage">
            <div style={{ display: 'flex', alignItems: 'center', gap: 16, minWidth: 0, flex: 1 }}>
              <div style={{ width: 68, height: 68, borderRadius: 12, overflow: 'hidden', flexShrink: 0 }}>
                <img
                  className="img-fill"
                  src={track?.artwork.url || '/assets/desktop/cover-1.jpg'}
                  alt=""
                />
              </div>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span className="sb-src-dot live" />
                  <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                    实时同步 · {room.latencyMs}ms
                  </span>
                </div>
                <div className="ellipsis" style={{ fontSize: 16, fontWeight: 600, marginTop: 4 }}>
                  {track?.title || '等待房主选曲'}
                </div>
                <div className="ellipsis" style={{ fontSize: 12.5, color: 'var(--text-3)' }}>
                  {track?.artistText || 'NoraMusic 同步电台'}
                </div>
                <div className="chips" style={{ marginTop: 8, gap: 6 }}>
                  {room.members.map((m) => (
                    <span key={m.id} className="mini-tag">
                      {m.name} {m.isOwner ? '· 房主' : ''}
                    </span>
                  ))}
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
              <button
                type="button"
                className="ic-btn"
                disabled={!canCtrl}
                title={canCtrl ? '上一首' : '仅房主可控制播放'}
                onClick={() => void client.player.previous()}
              >
                <PrevSolidIcon size={16} />
              </button>
              <button
                type="button"
                className="pb-play-btn"
                disabled={!canCtrl}
                title={canCtrl ? (isPlaying ? '暂停' : '播放') : '仅房主可控制播放'}
                onClick={() => void client.player.togglePlay()}
              >
                {isPlaying ? <PauseIcon size={17} /> : <PlayIcon size={17} />}
              </button>
              <button
                type="button"
                className="ic-btn"
                disabled={!canCtrl}
                title={canCtrl ? '下一首' : '仅房主可控制播放'}
                onClick={() => void client.player.next()}
              >
                <NextSolidIcon size={16} />
              </button>
            </div>
          </div>
        )}

        <div className="seg-control" style={{ alignSelf: 'flex-start' }}>
          <button
            type="button"
            className={`seg-tab ${roomTab === 'queue' ? 'active' : ''}`}
            onClick={() => setRoomTab('queue')}
          >
            共享队列 ({queue.upcoming.length})
          </button>
          <button
            type="button"
            className={`seg-tab ${roomTab === 'requests' ? 'active' : ''}`}
            onClick={() => setRoomTab('requests')}
          >
            点歌审批{' '}
            {prefs.togetherRequests.length > 0 && (
              <span className="seg-badge upd">{prefs.togetherRequests.length}</span>
            )}
          </button>
          <button
            type="button"
            className={`seg-tab ${roomTab === 'chat' ? 'active' : ''}`}
            onClick={() => setRoomTab('chat')}
          >
            房间聊天
          </button>
        </div>

        {roomTab === 'queue' && (
          <div className="set-card">
            {queue.upcoming.length === 0 ? (
              <div style={{ padding: 28, textAlign: 'center', color: 'var(--text-3)', fontSize: 13 }}>
                共享队列为空
              </div>
            ) : (
              queue.upcoming.slice(0, 12).map((item, idx) => (
                <div key={item.queueItemId} className="set-row">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                    <span className="mono" style={{ width: 20, color: 'var(--text-3)', fontSize: 12 }}>
                      {idx + 1}
                    </span>
                    <div className="t-thumb-sm">
                      <img className="img-fill" src={item.track.artwork.url} alt="" />
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div className="ellipsis set-row-title">{item.track.title}</div>
                      <div className="ellipsis set-row-sub">{item.track.artistText}</div>
                    </div>
                  </div>
                  {canCtrl && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void client.player.playTrack({ key: item.track.key })}
                    >
                      立即播放
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {roomTab === 'requests' && (
          <div className="set-card">
            {prefs.togetherRequests.length === 0 ? (
              <div style={{ padding: 28, textAlign: 'center', color: 'var(--text-3)', fontSize: 13 }}>
                暂无待审批的点歌申请
              </div>
            ) : (
              prefs.togetherRequests.map((req) => (
                <div key={req.id} className="set-row">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <div className="t-thumb-sm">
                      <img className="img-fill" src={req.trackImg} alt="" />
                    </div>
                    <div>
                      <div className="set-row-title">
                        {req.trackTitle} — {req.trackArtist}
                      </div>
                      <div className="set-row-sub">
                        由 {req.requester} 点歌 · {req.time}
                      </div>
                    </div>
                  </div>
                  {room.isOwner ? (
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn primary"
                        onClick={() => {
                          patchPrefs({
                            togetherRequests: prefs.togetherRequests.filter((r) => r.id !== req.id),
                          });
                          ui.showToast(`已通过「${req.trackTitle}」并加入共享队列`);
                        }}
                      >
                        通过
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          patchPrefs({
                            togetherRequests: prefs.togetherRequests.filter((r) => r.id !== req.id),
                          });
                          ui.showToast(`已拒绝「${req.trackTitle}」`);
                        }}
                      >
                        拒绝
                      </button>
                    </div>
                  ) : (
                    <span className="mini-tag">等待房主审批</span>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {roomTab === 'chat' && (
          <div className="set-card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 260, overflowY: 'auto' }}>
              {prefs.togetherMessages.map((m) => (
                <div
                  key={m.id}
                  style={{
                    fontSize: 12.5,
                    color: m.sys ? 'var(--text-3)' : 'var(--text-1)',
                    padding: m.sys ? '4px 0' : '6px 10px',
                    borderRadius: 8,
                    background: m.sys ? 'transparent' : 'var(--surface-1)',
                  }}
                >
                  {!m.sys && <strong style={{ marginRight: 6 }}>{m.user}:</strong>}
                  <span>{m.text}</span>
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                className="input"
                placeholder="发送一条房间弹幕或评论…"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSendChat();
                }}
              />
              <button type="button" className="btn primary" onClick={() => handleSendChat()}>
                发送
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  if (subView === 'create') {
    return (
      <>
        <div className="page-header">
          <h1 className="h1">创建一起听房间</h1>
          <button type="button" className="btn" onClick={() => setSubView('lobby')}>
            返回大厅
          </button>
        </div>
        <div className="set-card">
          <div className="set-row">
            <div>
              <div className="set-row-title">房间类型</div>
              <div className="set-row-sub">多人房支持自由互动，双人房适合私密同频</div>
            </div>
            <div className="seg-control">
              <button
                type="button"
                className={`seg-tab ${!duo ? 'active' : ''}`}
                onClick={() => setDuo(false)}
              >
                多人房
              </button>
              <button
                type="button"
                className={`seg-tab ${duo ? 'active' : ''}`}
                onClick={() => setDuo(true)}
              >
                双人房
              </button>
            </div>
          </div>

          <div className="dir-box" style={{ gap: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span className="set-row-title">房间名称</span>
              <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                {roomName.length} / 30
              </span>
            </div>
            <input
              className="input"
              maxLength={30}
              value={roomName}
              onChange={(e) => setRoomName(e.target.value)}
            />
          </div>

          <div className="dir-box" style={{ gap: 8 }}>
            <div className="set-row-title">房间口令（可选，6–64 位）</div>
            <div className="dir-input-row">
              <input
                className="input mono"
                type={showCode ? 'text' : 'password'}
                placeholder="留空为公开房间"
                value={accessCode}
                onChange={(e) => setAccessCode(e.target.value)}
              />
              <button type="button" className="btn" onClick={() => setShowCode((v) => !v)}>
                {showCode ? '隐藏' : '显示'}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  const code = Math.random().toString(36).slice(2, 10).toUpperCase();
                  setAccessCode(code);
                  setShowCode(true);
                }}
              >
                随机口令
              </button>
            </div>
          </div>

          <div className="set-row">
            <span className="set-row-title">播放控制权限</span>
            <div className="seg-control">
              <button
                type="button"
                className={`seg-tab ${playbackPerm === 'owner_admin' ? 'active' : ''}`}
                onClick={() => setPlaybackPerm('owner_admin')}
              >
                房主/管理员
              </button>
              <button
                type="button"
                className={`seg-tab ${playbackPerm === 'all_members' ? 'active' : ''}`}
                onClick={() => setPlaybackPerm('all_members')}
              >
                全员可控制
              </button>
            </div>
          </div>

          <div className="set-row">
            <span className="set-row-title">成员点歌策略</span>
            <div className="seg-control">
              <button
                type="button"
                className={`seg-tab ${requestPolicy === 'approval' ? 'active' : ''}`}
                onClick={() => setRequestPolicy('approval')}
              >
                需房主审批
              </button>
              <button
                type="button"
                className={`seg-tab ${requestPolicy === 'direct' ? 'active' : ''}`}
                onClick={() => setRequestPolicy('direct')}
              >
                直接加入队列
              </button>
            </div>
          </div>

          <div className="set-row" style={{ justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn" onClick={() => setSubView('lobby')}>
              取消
            </button>
            <button type="button" className="btn primary" onClick={handleCreateSubmit}>
              立即创建并进入
            </button>
          </div>
        </div>
      </>
    );
  }

  if (subView === 'join') {
    return (
      <>
        <div className="page-header">
          <h1 className="h1">加入一起听房间</h1>
          <button type="button" className="btn" onClick={() => setSubView('lobby')}>
            返回大厅
          </button>
        </div>
        <div className="set-card">
          <div className="dir-box" style={{ gap: 10 }}>
            <div className="set-row-title">房间号或邀请文本</div>
            <div className="dir-input-row">
              <input
                className="input mono"
                placeholder="例如 NORA-842 或直接粘贴好友邀请"
                value={joinRoomId}
                onChange={(e) => setJoinRoomId(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleJoinSubmit();
                }}
              />
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setJoinRoomId('NORA-842');
                  setJoinCode('8842AA');
                  ui.showToast('已填入示例房间邀请');
                }}
              >
                填入示例
              </button>
            </div>
            <input
              className="input mono"
              placeholder="房间口令（如有）"
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value)}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={() => setSubView('lobby')}>
                取消
              </button>
              <button type="button" className="btn primary" onClick={handleJoinSubmit}>
                加入房间
              </button>
            </div>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="page-header">
        <h1 className="h1">一起听</h1>
      </div>

      {(!prefs.cloudServerConnected || !prefs.loggedIn) && (
        <div className="tg-notice">
          <div>
            <strong>需要配置云服务器并登录账号</strong>
            <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 2 }}>
              点击右侧按钮完成快速配置后即可创建或加入实时同步房间
            </div>
          </div>
          <button
            type="button"
            className="btn primary"
            onClick={() =>
              ui.openModal({
                kind: 'login',
                initialTab: prefs.cloudServerConnected ? 'account' : 'server',
              })
            }
          >
            配置并登录
          </button>
        </div>
      )}

      <div className="tg-hero">
        <div>
          <h2 className="h2" style={{ marginBottom: 6 }}>
            实时同频，与好友共听无损母带
          </h2>
          <p style={{ margin: 0, fontSize: 13, color: 'var(--text-2)' }}>
            毫秒级进度校准、共享待播队列、成员点歌审批与房间实时聊天。
          </p>
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          {room && (
            <button type="button" className="btn primary" onClick={() => setSubView('room')}>
              回到房间 #{room.id}
            </button>
          )}
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              if (ensureReady()) setSubView('create');
            }}
          >
            创建房间
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              if (ensureReady()) setSubView('join');
            }}
          >
            加入房间
          </button>
        </div>
      </div>

      <section style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h2 className="h2">最近房间</h2>
        <div className="set-card">
          {prefs.togetherRecentRooms.map((r) => (
            <div key={r.id} className="set-row">
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span className="set-row-title">{r.name}</span>
                  <span className="mini-tag">{r.duo ? '双人房' : '多人房'}</span>
                  <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                    #{r.id}
                  </span>
                </div>
                <div className="set-row-sub">
                  最近播放：{r.lastSong} · {r.updated}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    if (ensureReady()) enterRoom(r.id, r.name, r.duo, r.accessCode, true);
                  }}
                >
                  重新进入
                </button>
                <button
                  type="button"
                  className="set-text-btn"
                  onClick={() =>
                    patchPrefs({
                      togetherRecentRooms: prefs.togetherRecentRooms.filter((x) => x.id !== r.id),
                    })
                  }
                >
                  移除
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>
    </>
  );
};
