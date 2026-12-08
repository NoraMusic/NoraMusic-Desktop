import { constants, createCipheriv, createHash, publicEncrypt, randomBytes } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { getQuickJS, type QuickJSContext, type QuickJSHandle } from 'quickjs-emscripten';
import { GUEST_BOOTSTRAP } from './guestBootstrap';
import { MAX_WIRE, RUNNER_WIRE_VERSION, type GuestMode } from './runnerClient';

const MiB = 1024 * 1024;
const BINARY_LIMIT = 512 * 1024;

type Post = (value: unknown) => void;
interface Active {
  id: number;
  deadline: number;
}

/** This process runs a trusted bootstrap. Package JS is evaluated only in its WASM context. */
export function startGuestRunner(post: Post): (message: unknown) => void {
  let session: string | undefined;
  let vm: QuickJSContext | undefined;
  let api: QuickJSHandle | undefined;
  let active: Active | undefined;
  let booting = false;
  let guestMode: GuestMode;
  let reported: string | undefined;

  function send(message: Record<string, unknown>) {
    post({ wire: RUNNER_WIRE_VERSION, session, ...message });
  }
  function pump() {
    const result = vm!.runtime.executePendingJobs();
    if ('error' in result && result.error) {
      result.error.dispose();
      throw Error('Guest job failed');
    }
  }
  function call(method: string, input: QuickJSHandle[]) {
    const fn = vm!.getProp(api!, method);
    try { return vm!.unwrapResult(vm!.callFunction(fn, vm!.undefined, input)); }
    finally { fn.dispose(); for (const handle of input) handle.dispose(); }
  }
  function native(fn: QuickJSHandle, args: QuickJSHandle[]) {
    try { return vm!.unwrapResult(vm!.callFunction(fn, vm!.undefined, args)); }
    finally { fn.dispose(); for (const handle of args) handle.dispose(); }
  }
  async function boot(message: Record<string, unknown>) {
    vm = (await getQuickJS()).newContext();
    vm.runtime.setMemoryLimit(32 * MiB);
    vm.runtime.setMaxStackSize(512 * 1024);
    vm.runtime.setInterruptHandler(() => !active || Date.now() >= active.deadline);
    const postCall = vm.newFunction('post', (request, method, args) => {
      if (!active) throw Error('No active call');
      const encoded = vm!.getString(args);
      if (Buffer.byteLength(encoded) > MAX_WIRE) throw Error('Host call exceeds size limit');
      send({ type: 'hostCall', id: active.id, rpc: vm!.getNumber(request), method: vm!.getString(method), encoded });
    });
    const cancel = vm.newFunction('cancel', (request) => {
      if (active) send({ type: 'hostCancel', id: active.id, rpc: vm!.getNumber(request) });
    });
    const crypto = vm.newFunction('crypto', (method, args) => {
      const operation = vm!.getString(method);
      if (!active || (guestMode !== 'lx' && !(guestMode === 'nmp' && operation === 'md5'))) {
        throw Error('Crypto is unavailable');
      }
      const raw = vm!.getString(args);
      if (raw.length > 128 * 1024) throw Error('Crypto input exceeds size limit');
      return vm!.newString(cryptoOperation(operation, raw));
    });
    const binary = vm.newFunction('binary', (method, value) => {
      if (!active || guestMode !== 'nmp') throw Error('Binary utilities are unavailable');
      return binaryOperation(vm!, vm!.getString(method), value);
    });
    api = native(vm.unwrapResult(vm.evalCode(GUEST_BOOTSTRAP, 'nora-bootstrap.js')), [postCall, cancel, crypto, binary]);
    call('configure', [vm.newString(String(message.source)), vm.newString(guestMode), vm.newString(String(message.info ?? '{}'))]).dispose();
  }
  async function run(message: Record<string, unknown>, phase: string, load = false) {
    const id = message.id as number;
    active = { id, deadline: Date.now() + Math.min(15_000, Math.max(20, Number(message.budget) || 20)) };
    reported = undefined;
    try {
      if (load) await boot(message);
      if (phase === 'configure') {
        active = undefined;
        send({ type: 'result', id, encoded: 'null' });
        return;
      }
      const result = call('dispatch', [
        vm!.newString(phase), vm!.newString(String(message.encoded ?? '{}')),
        vm!.newString(String(id)), vm!.newNumber(active.deadline),
      ]);
      const promise = vm!.resolvePromise(result);
      result.dispose();
      pump();
      const value = vm!.unwrapResult(await promise);
      try { reported = vm!.getString(value); } finally { value.dispose(); }
      if (Buffer.byteLength(reported) > MAX_WIRE) throw Error('Result exceeds size limit');
      call('finish', []).dispose();
      const encoded = reported;
      active = undefined;
      send({ type: 'result', id, encoded });
    } catch {
      try { if (api && active && active.deadline > Date.now()) call('finish', []).dispose(); } catch {}
      active = undefined;
      send({ type: 'failed', id });
    }
  }

  return (raw: unknown) => {
    if (!raw || typeof raw !== 'object') return;
    const message = raw as Record<string, unknown>;
    if (message.wire !== RUNNER_WIRE_VERSION) return;
    if (message.type === 'load' && !booting && typeof message.session === 'string') {
      booting = true;
      guestMode = message.mode === 'lx' || message.mode === 'ceru' ? message.mode : 'nmp';
      session = message.session;
      void run(message, guestMode === 'lx' ? 'lx.init' : message.phase === 'configure' ? 'configure' : 'setup', true);
    } else if (message.session === session && active && message.type === 'hostResult' && message.id === active.id) {
      try {
        const status = message.ok ? vm!.true : vm!.false;
        call('deliver', [vm!.newNumber(Number(message.rpc)), status, vm!.newString(String(message.encoded ?? 'null'))]).dispose();
        pump();
      } catch {
        send({ type: 'failed', id: active.id });
        active = undefined;
      }
    } else if (api && !active && message.session === session && message.type === 'invoke') {
      void run(message, String(message.phase));
    }
  };
}

function binaryOperation(vm: QuickJSContext, method: string, value: QuickJSHandle): QuickJSHandle {
  if (method === 'base64') {
    const input = vm.getString(value);
    if (input.length > Math.ceil(BINARY_LIMIT / 3) * 4) throw Error('Base64 input exceeds size limit');
    const encoded = input.replace(/\s/g, '');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) || encoded.length % 4 === 1) throw Error('Invalid Base64');
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.length > BINARY_LIMIT) throw Error('Binary input exceeds size limit');
    return vm.newArrayBuffer(Uint8Array.from(bytes).buffer);
  }
  const input = vm.getArrayBuffer(value);
  try {
    const { buffer, byteOffset, byteLength } = input.value;
    if (byteLength > BINARY_LIMIT) throw Error('Binary input exceeds size limit');
    const bytes = Buffer.from(buffer, byteOffset, byteLength);
    if (method === 'utf8') return vm.newString(bytes.toString('utf8'));
    if (method === 'zlib') {
      const decoded = inflateSync(bytes, { maxOutputLength: BINARY_LIMIT });
      return vm.newArrayBuffer(Uint8Array.from(decoded).buffer);
    }
    throw Error('Unsupported binary operation');
  } finally {
    input.dispose();
  }
}

function cryptoOperation(method: string, raw: string): string {
  switch (method) {
    case 'md5': case 'sha256': return createHash(method).update(raw).digest('hex');
    case 'base64': return Buffer.from(raw).toString('base64');
    case 'unbase64': return Buffer.from(raw, 'base64').toString('utf8');
    case 'buffer.from': {
      const [value, encoding] = JSON.parse(raw);
      return JSON.stringify([...Buffer.from(value, encoding)]);
    }
    case 'buffer.toString': {
      const [value, encoding] = JSON.parse(raw);
      return Buffer.from(value).toString(encoding);
    }
    case 'randomBytes': {
      const size: unknown = JSON.parse(raw);
      if (typeof size !== 'number' || !Number.isInteger(size) || size < 0 || size > 4096) throw Error('Invalid random byte count');
      return JSON.stringify([...randomBytes(size)]);
    }
    case 'aesEncrypt': {
      const [value, rawMode, key, iv] = JSON.parse(raw);
      const mode = String(rawMode).toLowerCase();
      if (!/^(aes-(128|192|256)-)?(ecb|cbc)$/.test(mode) || ![16, 24, 32].includes(key.length)) throw Error('Unsupported AES mode');
      const suffix = mode.endsWith('ecb') ? 'ecb' : 'cbc';
      const cipher = createCipheriv(`aes-${key.length * 8}-${suffix}`, Buffer.from(key), suffix === 'ecb' ? null : Buffer.from(iv));
      return JSON.stringify([...Buffer.concat([cipher.update(Buffer.from(value)), cipher.final()])]);
    }
    case 'rsaEncrypt': {
      const [value, key] = JSON.parse(raw);
      if (typeof key !== 'string' || key.length > 4096) throw Error('Invalid key');
      return JSON.stringify([...publicEncrypt({ key, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(value))]);
    }
    default: throw Error('Unsupported crypto function');
  }
}
