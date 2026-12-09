import React, { useEffect, useMemo, useRef } from 'react';
import type { PluginDTO, TrackKey } from '../../shared';
import { useDesktopClient, usePlayerSnapshot } from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';

interface BridgeRequest {
  __noraPluginBridge: true;
  pluginId: string;
  requestId: string;
  method: string;
  payload?: unknown;
}

function buildBridgeScript(pluginId: string, initialTheme: string): string {
  const safePluginId = JSON.stringify(pluginId);
  const safeTheme = JSON.stringify(initialTheme);
  return `<script>
(function () {
  var PLUGIN_ID = ${safePluginId};
  var currentTheme = ${safeTheme};
  var seq = 0;
  var pending = new Map();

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
      currentTheme = msg.theme;
      window.dispatchEvent(new CustomEvent('nora:theme', { detail: { theme: msg.theme } }));
    }
  });

  window.nora = Object.freeze({
    pluginId: PLUGIN_ID,
    invoke: invoke,
    player: {
      playTrack: function (key) { return invoke('player.playTrack', { key: key }); },
      playTrackList: function (keys, startIndex) { return invoke('player.playTrackList', { keys: keys, startIndex: startIndex || 0 }); },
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
      search: function (query, limit) { return invoke('catalog.search', { query: query, limit: limit || 20 }); }
    },
    search: {
      open: function (query) { return invoke('search.open', { query: query }); }
    },
    ui: {
      showToast: function (message) { return invoke('ui.showToast', { message: String(message || '') }); }
    },
    theme: {
      get: function () { return currentTheme; }
    }
  });
})();
</script>`;
}

function injectBridge(html: string, pluginId: string, theme: string): string {
  const script = buildBridgeScript(pluginId, theme);
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (match) => `${match}\n${script}`);
  }
  return `${script}\n${html}`;
}

export const PluginCustomView: React.FC<{ plugin: PluginDTO }> = ({ plugin }) => {
  const client = useDesktopClient();
  const player = usePlayerSnapshot();
  const nav = useNavigation();
  const ui = useUI();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const playerRef = useRef(player);
  playerRef.current = player;

  const customUi = plugin.customUi;

  const srcDoc = useMemo(() => {
    if (!customUi || customUi.kind !== 'html') return undefined;
    const theme = document.documentElement.dataset.theme || 'light';
    return injectBridge(customUi.html, plugin.id, theme);
  }, [customUi, plugin.id]);

  // Notify iframe when host theme changes
  useEffect(() => {
    const observer = new MutationObserver(() => {
      const theme = document.documentElement.dataset.theme || 'light';
      iframeRef.current?.contentWindow?.postMessage({ __noraPluginEvent: 'theme', theme }, '*');
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);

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
          case 'catalog.search': {
            const query = typeof p.query === 'string' ? p.query : '';
            const res = await client.catalog.search({
              query,
              scope: { kind: 'plugin', pluginId: plugin.id },
              cursor: null,
              requestId: crypto.randomUUID(),
            });
            reply(res.ok, res.ok ? res.data : undefined, res.ok ? undefined : res.error.message);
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
          default:
            reply(false, undefined, `Unsupported bridge method: ${String(msg.method)}`);
        }
      } catch (err) {
        reply(false, undefined, err instanceof Error ? err.message : 'Bridge error');
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [client, nav, plugin.id, ui]);

  if (!customUi) return null;

  return (
    <section className="plugin-custom-host" aria-label={`${plugin.name} 自定义页面`}>
      {customUi.kind === 'html' ? (
        <iframe
          ref={iframeRef}
          className="plugin-custom-frame"
          title={plugin.name}
          sandbox="allow-scripts allow-forms allow-popups"
          srcDoc={srcDoc}
        />
      ) : (
        <iframe
          ref={iframeRef}
          className="plugin-custom-frame"
          title={plugin.name}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          referrerPolicy="no-referrer"
          src={customUi.url}
        />
      )}
    </section>
  );
};
