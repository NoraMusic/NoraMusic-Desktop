import { createContext, createElement, useContext, useEffect, useState, type ReactNode } from 'react';
import type { StorageSnapshot } from '../../shared';
import { useUI } from '../state/UIContext';
import { useDesktopClient } from './DesktopContext';

const emptyStorage: StorageSnapshot = { cacheBytes: 0, cacheDir: '', downloadDir: '', cached: [], downloads: [] };
const StorageContext = createContext(emptyStorage);

export function StorageProvider({ children }: { children: ReactNode }) {
  const client = useDesktopClient();
  const { showToast } = useUI();
  const [state, setState] = useState(emptyStorage);
  useEffect(() => {
    let active = true;
    let receivedLiveUpdate = false;
    let previous = new Map<string, StorageSnapshot['downloads'][number]['status']>();
    const statuses = (snapshot: StorageSnapshot) => new Map(snapshot.downloads.map((task) => [task.id, task.status]));
    const unsubscribe = client.subscribe('storage.changed', (snapshot) => {
      receivedLiveUpdate = true;
      const messages = snapshot.downloads.flatMap((task) => {
        const before = previous.get(task.id);
        if (before !== 'queued' && before !== 'downloading') return [];
        if (task.status === 'completed') return [`《${task.track.title}》下载完成`];
        if (task.status === 'failed') return [`《${task.track.title}》下载失败${task.message ? `：${task.message}` : ''}`];
        return [];
      });
      previous = statuses(snapshot);
      setState(snapshot);
      if (messages.length) showToast(messages.join('；'));
    });
    void client.storage.read().then((result) => {
      if (!active || receivedLiveUpdate || !result.ok) return;
      previous = statuses(result.data);
      setState(result.data);
    });
    return () => { active = false; unsubscribe(); };
  }, [client, showToast]);
  return createElement(StorageContext.Provider, { value: state }, children);
}

export function useStorage(): StorageSnapshot { return useContext(StorageContext); }
