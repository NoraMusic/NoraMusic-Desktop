import { pageRequest } from '../client/pagePreload';
import React, { useEffect, useState } from 'react';
import type { DiscoverPlaylistCategory, DiscoverSnapshot, PluginDTO } from '../../shared';
import { useDesktopClient, usePluginsSnapshot } from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';
import { PlaylistCard } from '../components/PlaylistCard';
import { ChevDownIcon } from '../components/Icons';
import { PluginHomePage } from './PluginHomePage';

export function DiscoverPage() {
  const { plugins } = usePluginsSnapshot();
  const nav = useNavigation();
  const { discoverTab, discoverPlugin, homeRoute, setDiscoverPlugin } = nav;
  const catalogs = plugins.filter((plugin) =>
    plugin.kind === 'catalog' && plugin.installed && plugin.desiredEnabled && plugin.state === 'ready');
  const selected = catalogs.find(({ id }) => id === (homeRoute?.pluginId ?? discoverPlugin)) ?? catalogs[0];
  const source = selected?.id ?? '';

  useEffect(() => {
    if (homeRoute) return;
    const fallbackId = catalogs[0]?.id ?? '';
    if (discoverPlugin !== source && fallbackId) {
      setDiscoverPlugin(fallbackId);
    } else if (!fallbackId && discoverPlugin) {
      setDiscoverPlugin('');
    }
  }, [catalogs, discoverPlugin, homeRoute, setDiscoverPlugin, source]);

  if (homeRoute && catalogs.length) {
    return <PluginHomePage catalogs={catalogs} source={source} route={homeRoute} />;
  }

  return (
    <div className="home-shell">
      {!catalogs.length ? (
        <div className="plug-empty">
          <strong>暂无已启用的曲库插件</strong>
          <div>请前往「设置 → 插件中心」至少启用一个曲库来源，本地资料库仍可正常播放</div>
          <div className="home-empty-actions">
            <button type="button" className="btn primary" onClick={() => nav.openSettingsTab('plugins', 'installed')}>
              前往插件中心
            </button>
            <button type="button" className="btn" onClick={() => nav.go('local')}>打开本地资料库</button>
          </div>
        </div>
      ) : discoverTab === 'recommend' ? (
        <PluginHomePage catalogs={catalogs} source={source} route={null} />
      ) : (
        <LegacyDiscovery catalogs={catalogs} source={source} section={discoverTab} />
      )}
    </div>
  );
}

function LegacyDiscovery({ catalogs, source, section }: {
  catalogs: PluginDTO[];
  source: string;
  section: 'ranks' | 'playlists';
}) {
  const client = useDesktopClient();
  const nav = useNavigation();
  const { setPlaylistCategory } = nav;
  const [loaded, setLoaded] = useState<{ key: string; snapshot?: DiscoverSnapshot; error?: string }>();
  const [categoryMenu, setCategoryMenu] = useState<{ source: string; items: DiscoverPlaylistCategory[] }>();
  const [retry, setRetry] = useState(0);
  const categoryId = section === 'playlists' ? nav.playlistCategory ?? undefined : undefined;
  const catalogKey = JSON.stringify(catalogs.filter(({ id }) => source === 'all' || id === source)
    .map(({ id, artifactSha256, permissions }) => [id, artifactSha256, permissions.filter(({ granted }) => granted).map(({ key }) => key)]));
  const requestKey = JSON.stringify([section, source, categoryId, retry, catalogKey]);
  const snapshot = loaded?.key === requestKey ? loaded.snapshot : undefined;
  const error = loaded?.key === requestKey ? loaded.error : undefined;
  const categories = categoryMenu?.source === source ? categoryMenu.items : [];
  const reload = () => setRetry((n) => n + 1);

  useEffect(() => {
    let alive = true;
    const scope = source === 'all' ? { kind: 'all' } as const : { kind: 'plugin', pluginId: source } as const;
    void pageRequest(client, ['discover', section, source, categoryId], () => client.catalog.getDiscover({ section, scope, categoryId })).then((res) => {
      if (!alive) return;
      if (!res.ok) {
        setLoaded({ key: requestKey, error: res.error.message });
        return;
      }
      if (section === 'playlists') {
        const items = res.data.playlistCategories ?? [];
        setCategoryMenu({ source, items });
        if (categoryId && !items.some(({ id }) => id === categoryId)) setPlaylistCategory(null);
      }
      setLoaded({ key: requestKey, snapshot: res.data });
    }, () => {
      if (alive) setLoaded({ key: requestKey, error: '曲库页面加载失败。' });
    });
    return () => { alive = false; };
  }, [client, categoryId, section, source, requestKey, setPlaylistCategory]);

  const rankGroups = new Map<string, DiscoverSnapshot['ranks']>();
  for (const rank of snapshot?.ranks ?? []) {
    const group = source === 'all' ? '' : rank.group || '';
    const items = rankGroups.get(group) ?? [];
    items.push(rank);
    rankGroups.set(group, items);
  }

  return (
    <>
      {snapshot && snapshot.partialErrors.length > 0 && (
        <div className="route-row" role="alert">
          <span style={{ fontSize: '12.5px', color: 'var(--accent-text)' }}>
            {snapshot.partialErrors.map(({ pluginName, error: issue }) => `${pluginName}：${issue.message}`).join('　')}
          </span>
          <button type="button" className="btn" onClick={reload}>重试</button>
        </div>
      )}
      {section === 'playlists' && categories.length > 0 && (
        <PlaylistCategoryFilter items={categories} selection={categoryId} onSelect={setPlaylistCategory} />
      )}
      {error ? (
        <div className="plug-empty" role="alert">
          <div>{error}</div>
          <button type="button" className="btn" onClick={reload}>重试</button>
        </div>
      ) : !snapshot ? (
        <div className="plug-empty" role="status">正在加载…</div>
      ) : !snapshot.sectionSupported ? (
        <div className="plug-empty">当前曲库未提供此栏目</div>
      ) : section === 'ranks' ? (
        rankGroups.size > 0 ? (
          [...rankGroups].map(([group, ranks]) => (
            <section key={group} className="discover-rank-group">
              {group && <h2 className="h2">{group}</h2>}
              <div className="rank-grid">
                {ranks.map((rk) => (
                  <div
                    key={rk.id}
                    className="rank-card"
                    role="button"
                    tabIndex={0}
                    onClick={() => nav.openPlaylist(rk.playlistId)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        nav.openPlaylist(rk.playlistId);
                      }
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
                ))}
              </div>
            </section>
          ))
        ) : <div className="plug-empty">当前曲库暂无匹配榜单</div>
      ) : snapshot.playlists.length ? (
        <div className="cover-grid">
          {snapshot.playlists.map((playlist) => <PlaylistCard key={playlist.id} playlist={playlist} />)}
        </div>
      ) : (
        <div className="plug-empty">当前筛选条件下暂无匹配歌单</div>
      )}
    </>
  );
}

function PlaylistCategoryFilter({ items, selection, onSelect }: {
  items: DiscoverPlaylistCategory[];
  selection?: string;
  onSelect: (id: string | null) => void;
}) {
  const ui = useUI();
  const quick = items.slice(0, 7);
  const overflow = items.slice(7);
  const activeOverflow = overflow.find((c) => c.id === selection);

  return (
    <div className="pl-genre-pills" role="group" aria-label="歌单分类筛选">
      <button type="button" className={`pl-genre-pill ${selection ? '' : 'active'}`} aria-pressed={!selection} onClick={() => onSelect(null)}>
        全部
      </button>
      {quick.map(({ id, name }) => (
        <button key={id} type="button" className={`pl-genre-pill ${selection === id ? 'active' : ''}`}
          aria-pressed={selection === id} onClick={() => onSelect(id)}>
          {name}
        </button>
      ))}
      {overflow.length > 0 && (
        <button
          type="button"
          className={`pl-genre-pill ${activeOverflow ? 'active' : ''}`}
          onClick={(e) => {
            e.stopPropagation();
            ui.openSelectMenu(
              e.currentTarget,
              [
                { value: '', label: '全部' },
                ...overflow.map((c) => ({ value: c.id, label: c.name, sub: c.group })),
              ],
              selection ?? '',
              (chosen) => onSelect(chosen || null)
            );
          }}
        >
          <span>{activeOverflow ? activeOverflow.name : '更多分类'}</span>
          <ChevDownIcon size={11} />
        </button>
      )}
    </div>
  );
}
