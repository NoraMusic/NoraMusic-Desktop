// The subset of ws's Node API used by the room transport and its integration fixtures.
declare module 'ws' {
  import { EventEmitter } from 'node:events';
  import type { ClientRequest, IncomingMessage, Server, RequestOptions } from 'node:http';
  import type { Duplex } from 'node:stream';

  interface ClientOptions extends RequestOptions {
    ca?: string[];
    rejectUnauthorized?: boolean;
    followRedirects?: boolean;
    handshakeTimeout?: number;
    perMessageDeflate?: boolean;
    maxPayload?: number;
    autoPong?: boolean;
  }

  export type RawData = Buffer | ArrayBuffer | Buffer[];

  export default class WebSocket extends EventEmitter {
    static readonly CONNECTING: 0;
    static readonly OPEN: 1;
    static readonly CLOSING: 2;
    static readonly CLOSED: 3;
    constructor(url: string, options?: ClientOptions);
    readonly readyState: number;
    send(data: string, callback?: (error?: Error) => void): void;
    ping(data?: string): void;
    close(code?: number, reason?: string): void;
    terminate(): void;
    on(event: 'message', listener: (data: RawData, isBinary: boolean) => void): this;
    on(event: 'close', listener: (code: number, reason: Buffer) => void): this;
    on(event: 'pong', listener: (data: Buffer) => void): this;
    on(event: 'error', listener: (error: Error) => void): this;
    once(event: 'open', listener: () => void): this;
    once(event: 'unexpected-response', listener: (request: ClientRequest, response: IncomingMessage) => void): this;
  }

  export class WebSocketServer extends EventEmitter {
    constructor(options: { noServer?: boolean; server?: Server; perMessageDeflate?: boolean; maxPayload?: number });
    readonly clients: Set<WebSocket>;
    handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer, callback: (ws: WebSocket) => void): void;
    close(callback?: (error?: Error) => void): void;
  }
}
