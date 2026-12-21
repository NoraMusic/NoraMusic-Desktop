import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { PluginDTO, TrackKey } from '../../shared';
import { useDesktopClient, useDesktopSettings, usePlayerSnapshot, useSourcesSnapshot } from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';

export type PluginCustomViewMode = 'home' | 'inline' | 'overlay';

type PluginPeerEvent = { event: string; data?: unknown };
const peerListeners = new Map<string, Set<(payload: PluginPeerEvent) => void>>();

function subscribePeerEvents(pluginId: string, listener: (payload: PluginPeerEvent) => void): () => void {
  let set = peerListeners.get(pluginId);
  if (!set) {
    set = new Set();
    peerListeners.set(pluginId, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) peerListeners.delete(pluginId);
  };
}

function emitPeerEvent(pluginId: string, payload: PluginPeerEvent): void {
  const set = peerListeners.get(pluginId);
  if (!set) return;
  for (const listener of set) listener(payload);
}

const MAX_PLUGIN_STORAGE_VALUE = 64 * 1024;
function pluginStorageKey(pluginId: string, key: string): string {
  return `nora.plugin.ui.${pluginId}.${key.slice(0, 128)}`;
}

interface BridgeRequest {
  __noraPluginBridge: true;
  pluginId: string;
  requestId: string;
  method: string;
  payload?: unknown;
}

function buildBridgeScript(
  pluginId: string,
  pluginName: string,
  mode: PluginCustomViewMode,
  initialTheme: string,
  accent: { vivid: string; soft: string; text: string },
  initialHasGlobalBg: boolean
): string {
  const safePluginId = JSON.stringify(pluginId);
  const safePluginName = JSON.stringify(pluginName);
  const safeMode = JSON.stringify(mode);
  const safeTheme = JSON.stringify(initialTheme);
  const safeAccent = JSON.stringify(accent);
  const safeHasGlobalBg = JSON.stringify(Boolean(initialHasGlobalBg));
  return `<style id="nora-host-base">
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-corner { background: transparent; }
</style>
<script>
(function () {
  var PLUGIN_ID = ${safePluginId};
  var PLUGIN_NAME = ${safePluginName};
  var MODE = ${safeMode};
  var currentTheme = ${safeTheme};
  var currentAccent = ${safeAccent};
  var currentHasGlobalBg = ${safeHasGlobalBg};
  var seq = 0;
  var pending = new Map();

  function applyTheme(theme, accent, hasGlobalBg) {
    if (theme) {
      currentTheme = theme;
      document.documentElement.setAttribute('data-theme', theme);
    }
    if (accent) {
      currentAccent = accent;
      if (accent.vivid) document.documentElement.style.setProperty('--accent-vivid', accent.vivid);
      if (accent.soft) document.documentElement.style.setProperty('--accent-soft', accent.soft);
      if (accent.text) document.documentElement.style.setProperty('--accent-text', accent.text);
    }
    if (typeof hasGlobalBg === 'boolean') {
      currentHasGlobalBg = hasGlobalBg;
      document.documentElement.setAttribute('data-has-bg', hasGlobalBg ? 'true' : 'false');
    }
  }
  applyTheme(currentTheme, currentAccent, currentHasGlobalBg);

  function invoke(method, payload) {
    return new Promise(function (resolve, reject) {
      var requestId = 'req_' + (++seq);
      pending.set(requestId, { resolve: resolve, reject: reject });
      window.parent.postMessage({
        __noraPluginBridge: true,
        pluginId: PLUGIN_ID,
        requestId: requestId,
        method: method,
        payload: payload
      }, '*');
    });
  }

  window.addEventListener('message', function (event) {
    var msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.__noraPluginBridgeReply && pending.has(msg.requestId)) {
      var entry = pending.get(msg.requestId);
      pending.delete(msg.requestId);
      if (msg.ok) entry.resolve(msg.data);
      else entry.reject(new Error(msg.error || 'Host action failed'));
      return;
    }
    if (msg.__noraPluginEvent === 'theme' && typeof msg.theme === 'string') {
      applyTheme(msg.theme, msg.accent, typeof msg.hasGlobalBg === 'boolean' ? msg.hasGlobalBg : undefined);
      window.dispatchEvent(new CustomEvent('nora:theme', { detail: { theme: msg.theme, accent: msg.accent, hasGlobalBg: currentHasGlobalBg } }));
    }
    if (msg.__noraPluginEvent === 'sources') {
      window.dispatchEvent(new CustomEvent('nora:sources', { detail: msg.snapshot }));
    }
    if (msg.__noraPluginEvent === 'pluginEvent' && typeof msg.event === 'string') {
      window.dispatchEvent(new CustomEvent('nora:pluginEvent', { detail: { event: msg.event, data: msg.data } }));
    }
  });

  window.nora = Object.freeze({
    pluginId: PLUGIN_ID,
    pluginName: PLUGIN_NAME,
    mode: MODE,
    invoke: invoke,
    player: {
      playTrack: function (key) { return invoke('player.playTrack', { key: key }); },
      playTrackList: function (keys, startIndex) { return invoke('player.playTrackList', { keys: keys, startIndex: startIndex || 0 }); },
      playPlaylist: function (playlistId, shuffle) { return invoke('player.playPlaylist', { playlistId: playlistId, shuffle: Boolean(shuffle) }); },
      togglePlay: function () { return invoke('player.togglePlay'); },
      next: function () { return invoke('player.next'); },
      previous: function () { return invoke('player.previous'); },
      getState: function () { return invoke('player.getState'); }
    },
    queue: {
      enqueue: function (key) { return invoke('queue.enqueue', { key: key }); }
    },
    library: {
      setFavorite: function (key, favorite) { return invoke('library.setFavorite', { key: key, favorite: Boolean(favorite) }); },
      addToPlaylist: function (keys) { return invoke('library.addToPlaylist', { keys: Array.isArray(keys) ? keys : [keys] }); },
      openPlaylist: function (playlistId) { return invoke('library.openPlaylist', { playlistId: playlistId }); }
    },
    catalog: {
      getHome: function (input) { return invoke('catalog.getHome', input || { pageId: 'home' }); },
      search: function (query, limit) { return invoke('catalog.search', { query: query, limit: limit || 20 }); }
    },
    search: {
      open: function (query) { return invoke('search.open', { query: query }); }
    },
    ui: {
      showToast: function (message) { return invoke('ui.showToast', { message: String(message || '') }); },
      openSettingsSources: function () { return invoke('ui.openSettingsSources'); },
      setOverlayVisible: function (visible) { return invoke('ui.setOverlayVisible', { visible: Boolean(visible) }); },
      setHeight: function (height) { return invoke('ui.setHeight', { height: Number(height) || 0 }); },
      emit: function (event, data) { return invoke('ui.emit', { event: String(event || ''), data: data }); }
    },
    sources: {
      list: function () { return invoke('sources.list'); },
      importFromUrl: function (input) { return invoke('sources.importFromUrl', input || {}); },
      activate: function (input) { return invoke('sources.activate', input || {}); },
      deactivate: function (input) { return invoke('sources.deactivate', input || {}); },
      reorderActive: function (input) { return invoke('sources.reorderActive', input || {}); },
      testSource: function (input) { return invoke('sources.testSource', input || {}); },
      removeSource: function (input) { return invoke('sources.removeSource', input || {}); }
    },
    clipboard: {
      writeText: function (text) { return invoke('clipboard.writeText', { text: String(text || '') }); }
    },
    storage: {
      get: function (key) { return invoke('storage.get', { key: String(key || '') }); },
      set: function (key, value) { return invoke('storage.set', { key: String(key || ''), value: value }); },
      remove: function (key) { return invoke('storage.remove', { key: String(key || '') }); }
    },
    theme: {
      get: function () { return currentTheme; },
      getAccent: function () { return currentAccent; },
      hasGlobalBg: function () { return currentHasGlobalBg; }
    }
  });
})();
</script>`;
}

function readHostAccent(): { vivid: string; soft: string; text: string } {
  const style = getComputedStyle(document.documentElement);
  return {
    vivid: style.getPropertyValue('--accent-vivid').trim() || '#fa233b',
    soft: style.getPropertyValue('--accent-soft').trim() || 'rgba(250, 35, 59, 0.1)',
    text: style.getPropertyValue('--accent-text').trim() || '#e01b32',
  };
}

function absolutizeArtworkUrls<T>(value: T): T {
  const origin = window.location.origin;
  if (!origin || origin === 'null') return value;
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (!node || typeof node !== 'object') return node;
    const obj = node as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (k === 'url' && typeof v === 'string' && v.startsWith('/')) {
        out[k] = `${origin}${v}`;
      } else {
        out[k] = walk(v);
      }
    }
    return out;
  };
  return walk(value) as T;
}

function injectBridge(
  html: string,
  pluginId: string,
  pluginName: string,
  mode: PluginCustomViewMode,
  theme: string,
  accent: { vivid: string; soft: string; text: string },
  hasGlobalBg: boolean
): string {
  const script = buildBridgeScript(pluginId, pluginName, mode, theme, accent, hasGlobalBg);
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (match) => `${match}\n${script}`);
  }
  return `${script}\n${html}`;
}

export const PluginCustomView: React.FC<{ plugin: PluginDTO; mode?: PluginCustomViewMode }> = ({ plugin, mode = 'home' }) => {
  const client = useDesktopClient();
  const settings = useDesktopSettings();
  const player = usePlayerSnapshot();
  const sourcesSnap = useSourcesSnapshot();
  const nav = useNavigation();
  const ui = useUI();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const playerRef = useRef(player);
  playerRef.current = player;
  const sourcesRef = useRef(sourcesSnap);
  sourcesRef.current = sourcesSnap;
  const hasGlobalBgRef = useRef(settings.bgEnabled);
  hasGlobalBgRef.current = settings.bgEnabled;
  const [overlayVisible, setOverlayVisible] = useState(false);
  const [inlineHeight, setInlineHeight] = useState(0);

  const customUi = plugin.customUi;

  const srcDoc = useMemo(() => {
    if (!customUi || customUi.kind !== 'html') return undefined;
    const theme = document.documentElement.dataset.theme || 'light';
    return injectBridge(customUi.html, plugin.id, plugin.name, mode, theme, readHostAccent(), hasGlobalBgRef.current);
  }, [customUi, mode, plugin.id, plugin.name]);

  // Notify iframe when host theme, accent, or custom global background changes
  useEffect(() => {
    const pushTheme = () => {
      const theme = document.documentElement.dataset.theme || 'light';
      iframeRef.current?.contentWindow?.postMessage(
        { __noraPluginEvent: 'theme', theme, accent: readHostAccent(), hasGlobalBg: hasGlobalBgRef.current },
        '*'
      );
    };
    pushTheme();
    const observer = new MutationObserver(pushTheme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });
    return () => observer.disconnect();
  }, [settings.bgEnabled]);

  // Push sources snapshot to source plugins
  useEffect(() => {
    if (plugin.kind !== 'source') return;
    iframeRef.current?.contentWindow?.postMessage(
      { __noraPluginEvent: 'sources', snapshot: sourcesSnap },
      '*'
    );
  }, [plugin.kind, sourcesSnap]);

  // Subscribe to sibling view events for the same plugin
  useEffect(() => {
    return subscribePeerEvents(plugin.id, ({ event, data }) => {
      iframeRef.current?.contentWindow?.postMessage(
        { __noraPluginEvent: 'pluginEvent', event, data },
        '*'
      );
    });
  }, [plugin.id]);

  // Handle host bridge RPC calls from the sandboxed iframe
  useEffect(() => {
    const onMessage = async (event: MessageEvent) => {
      if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
      const msg = event.data as Partial<BridgeRequest> | null;
      if (!msg || msg.__noraPluginBridge !== true || msg.pluginId !== plugin.id || typeof msg.requestId !== 'string') {
        return;
      }

      const reply = (ok: boolean, data?: unknown, error?: string) => {
        iframeRef.current?.contentWindow?.postMessage(
          { __noraPluginBridgeReply: true, requestId: msg.requestId, ok, data, error },
          '*'
        );
      };

      try {
        const p = (msg.payload && typeof msg.payload === 'object' ? msg.payload : {}) as Record<string, unknown>;
        switch (msg.method) {
          case 'player.playTrack': {
            const res = await client.player.playTrack({ key: p.key as TrackKey });
            if (!res.ok) {
              ui.showToast(res.error.message);
              if (res.error.action === 'chooseSource') nav.openSettingsTab('sources');
              reply(false, undefined, res.error.message);
            } else {
              reply(true, res.data);
            }
            return;
          }
          case 'player.playPlaylist': {
            const playlistId = typeof p.playlistId === 'string' ? p.playlistId.trim() : '';
            if (!playlistId) {
              reply(false, undefined, '无效的歌单 ID');
              return;
            }
            const res = await client.player.playPlaylist({ playlistId, shuffle: p.shuffle === true });
            if (!res.ok) {
              ui.showToast(res.error.message);
              if (res.error.action === 'chooseSource') nav.openSettingsTab('sources');
              reply(false, undefined, res.error.message);
            } else {
              reply(true, res.data);
            }
            return;
          }
          case 'player.playTrackList': {
            const keys = Array.isArray(p.keys) ? (p.keys as TrackKey[]) : [];
            const startIndex = typeof p.startIndex === 'number' ? p.startIndex : 0;
            const res = await client.player.playTrackList({ keys, startIndex });
            if (!res.ok) {
              ui.showToast(res.error.message);
              reply(false, undefined, res.error.message);
            } else {
              reply(true, res.data);
            }
            return;
          }
          case 'player.togglePlay': {
            const res = await client.player.togglePlay();
            reply(res.ok, res.ok ? res.data : undefined, res.ok ? undefined : res.error.message);
            return;
          }
          case 'player.next': {
            const res = await client.player.next();
            reply(res.ok, res.ok ? res.data : undefined, res.ok ? undefined : res.error.message);
            return;
          }
          case 'player.previous': {
            const res = await client.player.previous();
            reply(res.ok, res.ok ? res.data : undefined, res.ok ? undefined : res.error.message);
            return;
          }
          case 'player.getState': {
            const snap = playerRef.current;
            reply(true, { status: snap.status, track: snap.track, volume: snap.volume, muted: snap.muted });
            return;
          }
          case 'queue.enqueue': {
            const res = await client.queue.enqueueBatch({
              keys: [p.key as TrackKey],
              commandId: crypto.randomUUID(),
            });
            if (res.ok) ui.showToast('已加入下一首播放');
            reply(res.ok, res.ok ? res.data : undefined, res.ok ? undefined : res.error.message);
            return;
          }
          case 'library.setFavorite': {
            const fav = Boolean(p.favorite);
            const res = await client.library.setFavorite({ key: p.key as TrackKey, favorite: fav });
            if (res.ok) ui.showToast(fav ? '已添加到「喜爱的歌曲」' : '已取消喜爱');
            reply(res.ok, res.ok ? res.data : undefined, res.ok ? undefined : res.error.message);
            return;
          }
          case 'library.addToPlaylist': {
            const keys = Array.isArray(p.keys) ? (p.keys as TrackKey[]) : [];
            if (keys.length === 0) {
              reply(false, undefined, '缺少曲目参数');
              return;
            }
            ui.openModal({ kind: 'batchPlaylist', keys });
            reply(true, { opened: true });
            return;
          }
          case 'library.openPlaylist': {
            if (typeof p.playlistId === 'string' && p.playlistId.trim()) {
              nav.openPlaylist(p.playlistId.trim());
              reply(true, { opened: true });
            } else {
              reply(false, undefined, '无效的歌单 ID');
            }
            return;
          }
          case 'catalog.getHome': {
            const providerKey = typeof p.providerKey === 'string' && p.providerKey.trim()
              ? p.providerKey.trim()
              : (plugin.homeProviders?.[0] ?? plugin.platforms?.[0] ?? '');
            const pageId = typeof p.pageId === 'string' && p.pageId.trim() ? p.pageId.trim() : 'home';
            const selection = typeof p.selection === 'string' ? p.selection : undefined;
            const cursor = typeof p.cursor === 'string' ? p.cursor : null;
            const res = await client.catalog.getHome({
              pluginId: plugin.id,
              providerKey,
              pageId,
              selection,
              cursor,
            });
            reply(
              res.ok,
              res.ok ? absolutizeArtworkUrls(res.data) : undefined,
              res.ok ? undefined : res.error.message
            );
            return;
          }
          case 'catalog.search': {
            const query = typeof p.query === 'string' ? p.query : '';
            const res = await client.catalog.search({
              query,
              scope: { kind: 'plugin', pluginId: plugin.id },
              cursor: null,
              requestId: crypto.randomUUID(),
            });
            reply(
              res.ok,
              res.ok ? absolutizeArtworkUrls(res.data) : undefined,
              res.ok ? undefined : res.error.message
            );
            return;
          }
          case 'search.open': {
            if (typeof p.query === 'string') {
              nav.openSearch(p.query, plugin.id);
              reply(true, { opened: true });
            } else {
              reply(false, undefined, '无效的搜索词');
            }
            return;
          }
          case 'ui.showToast': {
            if (typeof p.message === 'string' && p.message.trim()) {
              ui.showToast(p.message.trim().slice(0, 120));
            }
            reply(true);
            return;
          }
          case 'ui.openSettingsSources': {
            nav.openSettingsTab('sources');
            reply(true);
            return;
          }
          case 'ui.setOverlayVisible': {
            if (mode === 'overlay') setOverlayVisible(Boolean(p.visible));
            reply(true);
            return;
          }
          case 'ui.setHeight': {
            if (mode === 'inline') {
              const next = Number.isFinite(Number(p.height)) ? Math.max(0, Math.min(2400, Math.ceil(Number(p.height)))) : 0;
              setInlineHeight(next);
            }
            reply(true);
            return;
          }
          case 'ui.emit': {
            if (typeof p.event === 'string' && p.event.trim()) {
              emitPeerEvent(plugin.id, { event: p.event.trim(), data: p.data });
            }
            reply(true);
            return;
          }
          case 'clipboard.writeText': {
            const text = typeof p.text === 'string' ? p.text : '';
            if (navigator.clipboard?.writeText) {
              await navigator.clipboard.writeText(text);
              reply(true);
            } else {
              reply(false, undefined, '剪贴板不可用');
            }
            return;
          }
          case 'storage.get': {
            const key = typeof p.key === 'string' ? p.key.trim() : '';
            if (!key) { reply(true, null); return; }
            try {
              const raw = window.localStorage.getItem(pluginStorageKey(plugin.id, key));
              reply(true, raw == null ? null : JSON.parse(raw));
            } catch {
              reply(true, null);
            }
            return;
          }
          case 'storage.set': {
            const key = typeof p.key === 'string' ? p.key.trim() : '';
            if (!key) { reply(false, undefined, '无效的存储键'); return; }
            try {
              const encoded = JSON.stringify(p.value ?? null);
              if (encoded.length > MAX_PLUGIN_STORAGE_VALUE) {
                reply(false, undefined, '存储数据超出上限');
                return;
              }
              window.localStorage.setItem(pluginStorageKey(plugin.id, key), encoded);
              reply(true);
            } catch {
              reply(false, undefined, '本地存储不可用');
            }
            return;
          }
          case 'storage.remove': {
            const key = typeof p.key === 'string' ? p.key.trim() : '';
            if (key) {
              try { window.localStorage.removeItem(pluginStorageKey(plugin.id, key)); } catch {}
            }
            reply(true);
            return;
          }
          case 'sources.list': {
            if (plugin.kind !== 'source') { reply(false, undefined, '无权访问音源管理'); return; }
            reply(true, sourcesRef.current);
            return;
          }
          case 'sources.importFromUrl': {
            if (plugin.kind !== 'source') { reply(false, undefined, '无权访问音源管理'); return; }
            const url = typeof p.url === 'string' ? p.url.trim() : '';
            const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim() : undefined;
            const res = await client.sources.importFromUrl({ url, ...(name ? { name } : {}) });
            reply(res.ok, res.ok ? res.data : undefined, res.ok ? undefined : res.error.message);
            return;
          }
          case 'sources.activate': {
            if (plugin.kind !== 'source') { reply(false, undefined, '无权访问音源管理'); return; }
            const sourceId = typeof p.sourceId === 'string' ? p.sourceId : '';
            const res = await client.sources.activate({ sourceId });
            reply(res.ok, res.ok ? res.data : undefined, res.ok ? undefined : res.error.message);
            return;
          }
          case 'sources.deactivate': {
            if (plugin.kind !== 'source') { reply(false, undefined, '无权访问音源管理'); return; }
            const sourceId = typeof p.sourceId === 'string' ? p.sourceId : undefined;
            const res = await client.sources.deactivate(sourceId ? { sourceId } : {});
            reply(res.ok, res.ok ? res.data : undefined, res.ok ? undefined : res.error.message);
            return;
          }
          case 'sources.reorderActive': {
            if (plugin.kind !== 'source') { reply(false, undefined, '无权访问音源管理'); return; }
            const sourceIds = Array.isArray(p.sourceIds) ? p.sourceIds.filter((id): id is string => typeof id === 'string') : [];
            const res = await client.sources.reorderActive({ sourceIds });
            reply(res.ok, res.ok ? res.data : undefined, res.ok ? undefined : res.error.message);
            return;
          }
          case 'sources.testSource': {
            if (plugin.kind !== 'source') { reply(false, undefined, '无权访问音源管理'); return; }
            const sourceId = typeof p.sourceId === 'string' ? p.sourceId : '';
            const res = await client.sources.testSource({ sourceId });
            reply(res.ok, res.ok ? res.data : undefined, res.ok ? undefined : res.error.message);
            return;
          }
          case 'sources.removeSource': {
            if (plugin.kind !== 'source') { reply(false, undefined, '无权访问音源管理'); return; }
            const sourceId = typeof p.sourceId === 'string' ? p.sourceId : '';
            const res = await client.sources.removeSource({ sourceId });
            reply(res.ok, res.ok ? res.data : undefined, res.ok ? undefined : res.error.message);
            return;
          }
          default:
            reply(false, undefined, `Unsupported bridge method: ${String(msg.method)}`);
        }
      } catch (err) {
        reply(false, undefined, err instanceof Error ? err.message : 'Bridge error');
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [client, mode, nav, plugin.homeProviders, plugin.id, plugin.kind, plugin.platforms, ui]);

  if (!customUi) return null;

  const handleLoad = () => {
    const theme = document.documentElement.dataset.theme || 'light';
    iframeRef.current?.contentWindow?.postMessage(
      { __noraPluginEvent: 'theme', theme, accent: readHostAccent(), hasGlobalBg: hasGlobalBgRef.current },
      '*'
    );
    if (plugin.kind === 'source') {
      iframeRef.current?.contentWindow?.postMessage(
        { __noraPluginEvent: 'sources', snapshot: sourcesRef.current },
        '*'
      );
    }
  };

  const hostStyle: React.CSSProperties | undefined = mode === 'overlay'
    ? overlayVisible
      ? { position: 'fixed', inset: 0, zIndex: 1200, background: 'transparent', border: 0 }
      : { position: 'fixed', width: 0, height: 0, overflow: 'hidden', opacity: 0, pointerEvents: 'none', border: 0 }
    : mode === 'inline'
      ? inlineHeight > 0
        ? { width: '100%', height: inlineHeight, minHeight: 0, background: 'transparent', border: 0, overflow: 'hidden' }
        : { width: '100%', height: 0, minHeight: 0, overflow: 'hidden', opacity: 0, pointerEvents: 'none', border: 0 }
      : undefined;

  return (
    <section
      className={mode === 'home' ? 'plugin-custom-host' : undefined}
      style={hostStyle}
      aria-label={`${plugin.name} 自定义页面`}
    >
      {customUi.kind === 'html' ? (
        <iframe
          ref={iframeRef}
          className={mode === 'home' ? 'plugin-custom-frame' : undefined}
          style={mode === 'home' ? undefined : { width: '100%', height: '100%', border: 0, display: 'block', background: 'transparent' }}
          title={plugin.name}
          sandbox="allow-scripts allow-forms allow-popups"
          srcDoc={srcDoc}
          onLoad={handleLoad}
        />
      ) : (
        <iframe
          ref={iframeRef}
          className={mode === 'home' ? 'plugin-custom-frame' : undefined}
          style={mode === 'home' ? undefined : { width: '100%', height: '100%', border: 0, display: 'block', background: 'transparent' }}
          title={plugin.name}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          referrerPolicy="no-referrer"
          src={customUi.url}
          onLoad={handleLoad}
        />
      )}
    </section>
  );
};
