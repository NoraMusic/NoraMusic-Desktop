import { contextBridge, ipcRenderer } from 'electron';
import { AUDIO_COMMAND, AUDIO_EVENT, type AudioBridge } from '../main/contracts/audio';

const bridge: AudioBridge = {
  send: (event) => ipcRenderer.send(AUDIO_EVENT, event),
  listen: (listener) => {
    ipcRenderer.on(AUDIO_COMMAND, (_event, command) => listener(command));
  },
};
contextBridge.exposeInMainWorld('noraAudio', bridge);
