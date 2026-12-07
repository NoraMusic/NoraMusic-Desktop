import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { NoraPreloadBridge, TopicListener, TopicName } from '../shared';
import { IPC_FILE_SELECTED, IPC_INVOKE, IPC_TOPIC, isIpcChannel, isTopicName } from '../main/contracts/ipc';

const bridge: NoraPreloadBridge = {
  async invoke<T>(channel: string, payload?: unknown) {
    if (!isIpcChannel(channel)) {
      return { ok: false, error: { code: 'UNKNOWN', message: '命令不可用。', retryable: false } };
    }
    try {
      return await ipcRenderer.invoke(IPC_INVOKE, channel, payload);
    } catch {
      return { ok: false, error: { code: 'UNKNOWN', message: '桌面服务不可用。', retryable: true } };
    }
  },
  subscribe<K extends TopicName>(topic: K, listener: TopicListener<K>) {
    if (!isTopicName(topic) || typeof listener !== 'function') return () => {};
    const receive = (_: unknown, incomingTopic: unknown, data: Parameters<TopicListener<K>>[0]) => {
      if (incomingTopic === topic) listener(data);
    };
    ipcRenderer.on(IPC_TOPIC, receive);
    return () => { ipcRenderer.removeListener(IPC_TOPIC, receive); };
  },
};

function noteFile(event: Event, file: File | undefined): void {
  if (!event.isTrusted || !file || !/\.(nmp|js)$/i.test(file.name)) return;
  const path = webUtils.getPathForFile(file);
  if (path) ipcRenderer.send(IPC_FILE_SELECTED, file.name, path);
}

window.addEventListener('drop', (event) => {
  noteFile(event, event.dataTransfer?.files[0]);
}, true);
window.addEventListener('change', (event) => {
  const target = event.target;
  if (target instanceof HTMLInputElement && target.type === 'file') noteFile(event, target.files?.[0]);
}, true);

contextBridge.exposeInMainWorld('noraDesktop', bridge);
