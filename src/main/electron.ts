import { app, dialog, Menu } from 'electron';
import { isAbsolute, join } from 'node:path';
import { DesktopHost, registerDesktopSchemes } from './desktopHost';
import { readPublisher } from './plugin/artifact';

declare const NORA_OFFICIAL_PUBLISHERS: Array<Parameters<typeof readPublisher>[0]>;

const userData = app.commandLine.getSwitchValue('user-data-dir');
if (isAbsolute(userData)) app.setPath('userData', userData);
registerDesktopSchemes();

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let host: DesktopHost | undefined;
  let exitAllowed = false;
  let closing = false;
  app.on('second-instance', () => { if (!closing) host?.showMain(); });
  app.on('activate', () => { if (!closing) host?.showMain(); });
  app.on('before-quit', (event) => {
    if (exitAllowed || !host) return;
    event.preventDefault();
    if (closing) return;
    closing = true;
    const deadline = setTimeout(() => app.exit(1), 5_000);
    void host.stop().catch((error) => {
      console.error('NoraMusic shutdown failed', (error as Error).message);
    }).finally(() => {
      clearTimeout(deadline);
      exitAllowed = true;
      app.quit();
    });
  });
  void app.whenReady().then(async () => {
    if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
    const publishers = typeof NORA_OFFICIAL_PUBLISHERS === 'undefined' ? [] : NORA_OFFICIAL_PUBLISHERS.map(readPublisher);
    host = new DesktopHost(__dirname, join(app.getPath('userData'), 'desktop'), undefined, true, undefined, publishers);
    await host.start();
  }).catch((error) => {
    console.error('NoraMusic startup failed', (error as Error).message);
    dialog.showErrorBox('NoraMusic', '无法启动桌面服务。请确认应用文件完整且资料库目录可写。');
    app.quit();
  });
}
