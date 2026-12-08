import React, { useEffect, useState } from 'react';
import type { DiscoverSnapshot } from '../../shared';
import {
  useDesktopClient,
  usePlayerSnapshot,
  usePluginsSnapshot,
} from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';
import { PlaylistCard } from '../components/PlaylistCard';
import {
  ChevDownIcon,
  ChevRightIcon,
  formatDurationMs,
  MoreIcon,
  PlayIcon,
} from '../components/Icons';

const PLAYLIST_CATEGORIES = ['全部', '华语', '母带', '国风', '经典'];

export const DiscoverPage: React.FC = () => {
  const client = useDesktopClient();
  const pluginsSnap = usePluginsSnapshot();
  const player = usePlayerSnapshot();
  const nav = useNavigation();
  const ui = useUI();

  const [snapshot, setSnapshot] = useState<DiscoverSnapshot | null>(null);

  const activeCatalogs = pluginsSnap.plugins.filter(
    (p) => p.kind === 'catalog' && p.installed && p.desiredEnabled && p.state === 'ready'
  );

  // If the selected filter plugin was disabled/uninstalled, automatically reset to 'all'
  useEffect(() => {
    if (
      nav.discoverPlugin !== 'all' &&
      !activeCatalogs.some((p) => p.id === nav.discoverPlugin)
    ) {
      nav.setDiscoverPlugin('all');
    }
  }, [activeCatalogs, nav]);

  useEffect(() => {
    let alive = true;
    const scope =
      nav.discoverPlugin === 'all'
        ? ({ kind: 'all' } as const)
        : ({ kind: 'plugin', pluginId: nav.discoverPlugin } as const);
    void client.catalog.getDiscover({ section: nav.discoverTab, scope }).then((res) => {
      if (alive && res.ok) setSnapshot(res.data);
    });
    return () => {
      alive = false;
    };
  }, [client, nav.discoverTab, nav.discoverPlugin, pluginsSnap]);

  const activeSourceLabel =
    nav.discoverPlugin === 'all'
      ? '全部曲库'
      : activeCatalogs.find((p) => p.id === nav.discoverPlugin)?.short || '全部曲库';

  const pageTitle =
    nav.discoverTab === 'recommend'
      ? '为你精选'
      : nav.discoverTab === 'ranks'
        ? '排行榜'
        : '歌单广场';

  const openFilterMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const items = [
      { value: 'all', label: '全部曲库', sub: `${activeCatalogs.length} 家已启用` },
      ...activeCatalogs.map((p) => ({
        value: p.id,
        label: p.name,
        sub: p.short,
      })),
    ];
    ui.openSelectMenu(e.currentTarget, items, nav.discoverPlugin, (val) => {
      nav.setDiscoverPlugin(val);
    });
  };

  const handlePlayPlaylist = async (playlistId: string, shuffle = false) => {
    const res = await client.player.playPlaylist({ playlistId, shuffle });
    if (!res.ok) {
      ui.showToast(res.error.message);
      if (res.error.action === 'chooseSource') nav.openSettingsTab('sources');
    }
  };

  const handlePlayTrack = async (key: DiscoverSnapshot['tracks'][number]['key']) => {
    const res = await client.player.playTrack({ key });
    if (!res.ok) {
      ui.showToast(res.error.message);
      if (res.error.action === 'chooseSource') nav.openSettingsTab('sources');
    }
  };

  return (
    <>
      <div className="page-header">
        <h1 className="h1">{activeCatalogs.length > 0 ? pageTitle : '主页'}</h1>
        {activeCatalogs.length > 0 && (
          <button
            type="button"
            className="text-link"
            onClick={openFilterMenu}
            aria-label="筛选发现页曲库来源"
          >
            <span>{activeSourceLabel}</span>
            <ChevDownIcon size={12} />
          </button>
        )}
      </div>

      {snapshot && snapshot.partialErrors.length > 0 && (
        <div className="route-row" role="alert">
          <span style={{ fontSize: '12.5px', color: 'var(--accent-text)' }}>
            部分曲库发现栏目加载失败（
            {snapshot.partialErrors.map((e) => e.pluginName).join('、')}
            ），已保留其余可用结果
          </span>
        </div>
      )}

      {!snapshot || !snapshot.hasActiveCatalogs ? (
        <div className="plug-empty" style={{ marginTop: 8 }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-1)' }}>
            暂无已启用的曲库插件
          </div>
          <div>请前往「设置 → 插件中心」至少启用一个曲库来源，本地资料库仍可正常播放</div>
          <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
            <button
              type="button"
              className="btn primary"
              onClick={() => nav.openSettingsTab('plugins', 'installed')}
            >
              前往插件中心
            </button>
            <button type="button" className="btn" onClick={() => nav.go('local')}>
              打开本地资料库
            </button>
          </div>
        </div>
      ) : !snapshot.sectionSupported ? (
        <div className="plug-empty" style={{ marginTop: 8 }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-1)' }}>
            当前所选曲库未声明「{pageTitle}」栏目能力
          </div>
          <div>可切换为「全部曲库」或启用支持该发现栏目的曲库插件</div>
          {nav.discoverPlugin !== 'all' && (
            <button
              type="button"
              className="btn primary"
              onClick={() => nav.setDiscoverPlugin('all')}
            >
              切换为全部曲库
            </button>
          )}
        </div>
      ) : nav.discoverTab === 'ranks' ? (
        <div className="rank-grid">
          {snapshot.ranks.length > 0 ? (
            snapshot.ranks.map((rk) => (
              <div
                key={rk.id}
                className="rank-card"
                role="button"
                tabIndex={0}
                onClick={() => nav.openPlaylist(rk.playlistId)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') nav.openPlaylist(rk.playlistId);
                }}
              >
                <div className="rank-art">
                  <img src={rk.artwork.url} alt="" loading="lazy" />
                  <span>{rk.name}</span>
                </div>
                <div className="rank-lines">
                  {rk.previewTracks.map((t, idx) => (
                    <div key={t.id} className="rank-line">
                      <strong>{idx + 1}</strong> · {t.title} — {t.artistText}
                    </div>
                  ))}
                </div>
              </div>
            ))
          ) : (
            <div className="plug-empty" style={{ gridColumn: '1 / -1' }}>
              当前曲库暂无匹配榜单
            </div>
          )}
        </div>
      ) : nav.discoverTab === 'playlists' ? (
        <>
          <div className="chips" role="group" aria-label="歌单分类筛选">
            {PLAYLIST_CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                className={`chip ${nav.playlistCategory === cat ? 'active' : ''}`}
                onClick={() => nav.setPlaylistCategory(cat)}
              >
                {cat}
              </button>
            ))}
          </div>
          <div className="cover-grid">
            {(() => {
              const filtered = snapshot.playlists.filter(
                (pl) =>
                  nav.playlistCategory === '全部' ||
                  (pl.categoryTags || []).includes(nav.playlistCategory)
              );
              if (filtered.length === 0) {
                return (
                  <div className="plug-empty" style={{ gridColumn: '1 / -1' }}>
                    当前筛选条件下暂无匹配歌单
                  </div>
                );
              }
              return filtered.map((pl) => <PlaylistCard key={pl.id} playlist={pl} />);
            })()}
          </div>
        </>
      ) : (
        <>
          {(() => {
            const editorialKickers = ['每日精选', '编辑推荐', '热门歌单'];
            const resolvedEditorials =
              snapshot.editorials.length > 0
                ? snapshot.editorials
                : snapshot.playlists.length >= 3
                  ? snapshot.playlists.slice(0, 3).map((pl, idx) => ({
                      id: `ed_${pl.id}`,
                      kicker: editorialKickers[idx] || '精选推荐',
                      title: pl.name,
                      caption: pl.subtitle || pl.description || pl.curator || '精选推荐歌单',
                      playlistId: pl.id,
                      artwork: pl.artwork,
                      openDetail: true,
                      shuffle: false,
                    }))
                  : [];

            const usedEditorialIds = new Set(resolvedEditorials.map((e) => e.playlistId));
            const curated = ['pl_hires', 'pl_fav', 'pl_retro', 'pl_night']
              .map((id) => snapshot.playlists.find((p) => p.id === id))
              .filter((p): p is NonNullable<typeof p> => Boolean(p));
            const remaining = snapshot.playlists.filter((p) => !usedEditorialIds.has(p.id));
            const featuredPlaylists =
              curated.length > 0
                ? curated
                : remaining.length >= 4
                  ? remaining.slice(0, 8)
                  : snapshot.playlists.slice(0, 8);

            return (
              <>
                {resolvedEditorials.length > 0 && (
                  <section style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                    <div className="editorial-grid">
                      {resolvedEditorials.map((ed) => (
                        <div
                          key={ed.id}
                          className="ed-card"
                          role="button"
                          tabIndex={0}
                          onClick={() => {
                            if (ed.openDetail) nav.openPlaylist(ed.playlistId);
                            else void handlePlayPlaylist(ed.playlistId, Boolean(ed.shuffle));
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              if (ed.openDetail) nav.openPlaylist(ed.playlistId);
                              else void handlePlayPlaylist(ed.playlistId, Boolean(ed.shuffle));
                            }
                          }}
                        >
                          <span className="ed-kicker-pill">{ed.kicker}</span>
                          <img src={ed.artwork.url} alt="" />
                          <div className="ed-footer-blur" />
                          <div className="ed-footer">
                            <div style={{ minWidth: 0 }}>
                              <div className="ed-card-title">{ed.title}</div>
                              <div className="ed-caption">{ed.caption}</div>
                            </div>
                            <button
                              type="button"
                              className="ed-play"
                              style={{ border: '1px solid rgba(255,255,255,0.36)', cursor: 'pointer' }}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handlePlayPlaylist(ed.playlistId, Boolean(ed.shuffle));
                              }}
                              title={`播放${ed.title}`}
                              aria-label={`播放${ed.title}`}
                            >
                              <PlayIcon size={15} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {featuredPlaylists.length > 0 && (
                  <section style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                    <div className="sec-head">
                      <h2 className="h2">精选歌单</h2>
                      <button
                        type="button"
                        className="text-link"
                        onClick={() => nav.setDiscoverTab('playlists')}
                      >
                        <span>查看全部</span>
                        <ChevRightIcon size={12} />
                      </button>
                    </div>
                    <div className="cover-grid">
                      {featuredPlaylists.map((pl) => (
                        <PlaylistCard key={pl.id} playlist={pl} />
                      ))}
                    </div>
                  </section>
                )}
              </>
            );
          })()}

          <section style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="sec-head">
              <h2 className="h2">新歌速递</h2>
              <button
                type="button"
                className="text-link"
                onClick={() => nav.setDiscoverTab('ranks')}
              >
                <span>前往排行榜</span>
                <ChevRightIcon size={12} />
              </button>
            </div>
            <div className="quick-songs">
              {snapshot.tracks.length > 0 ? (
                snapshot.tracks.map((t) => {
                  const isAct = player.track?.id === t.id;
                  return (
                    <div
                      key={t.id}
                      className={`qs-row ${isAct ? 'active' : ''}`}
                      role="button"
                      tabIndex={0}
                      onClick={() => void handlePlayTrack(t.key)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handlePlayTrack(t.key);
                      }}
                      onContextMenu={(e) => ui.openTrackContextMenu(e, t)}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
                        <div className="t-thumb-sm">
                          <img className="img-fill" src={t.artwork.url} alt="" loading="lazy" />
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <div className="ellipsis qs-title" style={{ fontSize: '13.5px', fontWeight: 500 }}>
                            {t.title}
                          </div>
                          <div className="ellipsis" style={{ fontSize: 12, color: 'var(--text-3)' }}>
                            {t.artistText}
                          </div>
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
                        <span className="mono" style={{ fontSize: '11.5px', color: 'var(--text-3)' }}>
                          {formatDurationMs(t.durationMs)}
                        </span>
                        <button
                          type="button"
                          className="ic-btn"
                          style={{ width: 26, height: 26 }}
                          onClick={(e) => ui.openTrackContextMenu(e, t)}
                          title="更多操作"
                          aria-label={`更多操作：${t.title}`}
                        >
                          <MoreIcon size={14} />
                        </button>
                      </div>
                    </div>
                  );
                })
              ) : (
                <div style={{ padding: 24, color: 'var(--text-3)', fontSize: 13 }}>
                  当前曲库暂无新歌
                </div>
              )}
            </div>
          </section>
        </>
      )}
    </>
  );
};
