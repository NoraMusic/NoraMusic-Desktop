import type { IncomingMessage } from 'node:http';
import WebSocket from 'ws';
import { CloudHttpError, object } from '../cloud/cloudApi';
import { networkFailure, type NetworkBroker } from '../plugin/network';

export async function connectRoomSocket(broker: NetworkBroker, base: string, path: string, accessToken: string, signal: AbortSignal): Promise<WebSocket> {
  const origin = new URL(base).origin;
  const abort = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
  const connection = await broker.prepareWebSocket(base + path, (candidate) => {
    if (candidate !== origin) throw new Error('Room socket origin mismatch');
  }, abort);
  try {
    abort.throwIfAborted();
    return await new Promise<WebSocket>((resolve, reject) => {
      const socket = new WebSocket(connection.address, {
        ...connection.options,
        headers: { Authorization: `Bearer ${accessToken}` },
        maxPayload: 8 * 1024 * 1024,
        followRedirects: false,
        perMessageDeflate: false,
        handshakeTimeout: 10_000,
      });
      const cancel = () => {
        reject(abort.reason);
        socket.terminate();
      };
      abort.addEventListener('abort', cancel, { once: true });
      socket.once('open', () => {
        abort.removeEventListener('abort', cancel);
        resolve(socket);
      });
      socket.on('error', (error) => reject(error));
      socket.on('close', () => {
        abort.removeEventListener('abort', cancel);
        reject(new Error('Room socket closed before upgrading'));
      });
      socket.once('unexpected-response', (request, response) => {
        void upgradeError(response).then(reject, () => reject(new CloudHttpError(response.statusCode ?? 502, ''))).finally(() => {
          request.destroy();
          socket.terminate();
        });
      });
    });
  } catch (error) {
    connection.close();
    if (signal.aborted) throw signal.reason;
    throw networkFailure(error, '无法连接一起听，请检查云服务器或代理设置。');
  }
}

async function upgradeError(response: IncomingMessage): Promise<CloudHttpError> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > 32 * 1024) break;
    parts.push(chunk);
  }
  let code = '';
  try {
    const payload = object(JSON.parse(Buffer.concat(parts).toString('utf8')));
    const error = object(payload?.error);
    if (typeof error?.code === 'string') code = error.code;
  } catch { /* The reverse proxy may return an HTML error. */ }
  return new CloudHttpError(response.statusCode ?? 502, code);
}
