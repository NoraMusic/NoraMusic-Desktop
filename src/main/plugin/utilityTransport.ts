import { utilityProcess } from 'electron';
import type { GuestTransportFactory } from './runnerClient';

export function utilityTransport(entry: string): GuestTransportFactory {
  return () => {
    const child = utilityProcess.fork(entry, [], {
      serviceName: 'NoraMusic plugin runner',
      env: process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {},
      stdio: 'ignore',
      execArgv: [],
    });
    let spawned = false;
    let killed = false;
    const pending: unknown[] = [];
    child.once('spawn', () => {
      spawned = true;
      if (killed) return void child.kill();
      for (const message of pending.splice(0)) child.postMessage(message);
    });
    return {
      post(message) { if (spawned) child.postMessage(message); else pending.push(message); },
      onMessage(receive) { child.on('message', receive); },
      onExit(receive) { child.once('exit', receive); },
      kill() {
        killed = true;
        pending.length = 0;
        if (spawned) child.kill();
      },
    };
  };
}
