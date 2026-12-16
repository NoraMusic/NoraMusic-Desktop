/**
 * Evaluated inside QuickJS before any package code. The returned dispatch
 * functions are held by the trusted runner, and never installed on globalThis.
 */
export const GUEST_BOOTSTRAP = String.raw`
(function (post, cancel, crypto, binaryCall) {
  'use strict';
  const parse = JSON.parse.bind(JSON);
  const json = JSON.stringify.bind(JSON);
  const pending = new Map();
  const providers = new Map();
  let serial = 0;
  let plugin, ceru, ceruInfo, ceruResolve, listener, initialized;
  let notifyInit;
  const initialization = new Promise(resolve => { notifyInit = resolve; });
  let pendingLxRequests = 0;
  let updateAlertSent = false;
  let pendingAlertWork = Promise.resolve();
  const lxIdleWaiters = [];
  function notifyLxIdle() {
    while (lxIdleWaiters.length) lxIdleWaiters.shift()();
  }

  function call(method, args) {
    const id = ++serial;
    const promise = new Promise((resolve, reject) => {
      if (pending.size >= 16) return reject(Error('Pending operation limit exceeded'));
      const encoded = json(args);
      pending.set(id, { resolve, reject });
      try { post(id, method, encoded); }
      catch (error) { pending.delete(id); reject(error); }
    });
    return { id, promise };
  }
  function stop(id) {
    if (pending.delete(id)) cancel(id);
  }
  function rpc(method, args) { return call(method, args).promise; }
  function setTimeout(fn, delay = 0, ...args) {
    if (typeof fn !== 'function') throw TypeError('Expected a timer callback');
    const timer = call('timer.wait', { delay: Number(delay) || 0 });
    timer.promise.then(() => fn(...args)).catch(() => {});
    return timer.id;
  }
  const noop = () => {};
  const logger = Object.freeze({ log: noop, debug: noop, info: noop, warn: noop, error: noop });
  const md5 = value => crypto('md5', String(value));
  const context = Object.freeze({
    catalog: Object.freeze({
      register(key, provider) {
        if (typeof key !== 'string' || !provider || typeof provider !== 'object' || providers.has(key) || providers.size >= 16)
          throw Error('Invalid provider registration');
        const methods = Object.create(null);
        for (const method of ['search', 'home', 'discover', 'getPlaylist', 'getLyrics', 'resolvePlaylistRef']) {
          if (typeof provider[method] === 'function') methods[method] = provider[method].bind(provider);
        }
        providers.set(key, methods);
      }
    }),
    net: Object.freeze({ request: (permissionKey, input) => rpc('net.request', { permissionKey, input }) }),
    crypto: Object.freeze({ md5 }),
    binary: Object.freeze({
      fromBase64: value => new Uint8Array(binaryCall('base64', String(value))),
      toUtf8: value => binaryCall('utf8', bytesBuffer(value)),
      inflateZlib: value => new Uint8Array(binaryCall('zlib', bytesBuffer(value)))
    }),
    kv: Object.freeze({
      get: async key => (await rpc('kv.get', { key })).value,
      set: (key, value) => rpc('kv.set', { key, value }),
      delete: key => rpc('kv.delete', { key })
    }),
    log: logger
  });

  function bytesBuffer(value) {
    if (!(value instanceof Uint8Array) || value.byteLength > 512 * 1024) throw Error('Invalid binary input');
    return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
  }

  const buffer = Object.freeze({
    from(value, encoding = 'utf8') {
      if (Array.isArray(value) || ArrayBuffer.isView(value)) return Uint8Array.from(value);
      return Uint8Array.from(parse(crypto('buffer.from', json([String(value), encoding]))));
    },
    bufToString(value, encoding = 'utf8') { return crypto('buffer.toString', json([Array.from(value), encoding])); },
    toBase64: value => crypto('base64', String(value)),
    fromBase64: value => crypto('unbase64', String(value))
  });
  const toBytes = value => typeof value === 'string' ? buffer.from(value) : value;
  const cryptoUtils = Object.freeze({
    md5,
    sha256: value => crypto('sha256', String(value)),
    randomBytes: size => Uint8Array.from(parse(crypto('randomBytes', json(size)))),
    aesEncrypt: (value, mode, key, iv) => Uint8Array.from(parse(crypto('aesEncrypt',
      json([Array.from(toBytes(value)), mode, Array.from(toBytes(key)), iv == null ? [] : Array.from(toBytes(iv))])))),
    rsaEncrypt: (value, key) => Uint8Array.from(parse(crypto('rsaEncrypt', json([Array.from(toBytes(value)), key]))))
  });
  function lxApi(scriptInfo) {
    return Object.freeze({
      version: '2.0.0', env: 'desktop',
      EVENT_NAMES: Object.freeze({ request: 'request', inited: 'inited', updateAlert: 'updateAlert' }),
      currentScriptInfo: Object.freeze(scriptInfo),
      utils: Object.freeze({ buffer, crypto: cryptoUtils }),
      on(name, handler) {
        if (name !== 'request' || typeof handler !== 'function' || listener) throw Error('Invalid LX handler');
        listener = handler;
        return Promise.resolve();
      },
      send(name, payload) {
        if (name === 'updateAlert') {
          updateAlertSent = true;
          if (payload && typeof payload === 'object') {
            try {
              const work = rpc('lx.updateAlert', payload).then(noop, noop);
              pendingAlertWork = pendingAlertWork.then(() => work, () => work);
            } catch {}
          }
          notifyLxIdle();
          return Promise.resolve();
        }
        if (name !== 'inited' || initialized) throw Error('Invalid LX event');
        initialized = true;
        notifyInit(payload);
        return Promise.resolve();
      },
      request(url, options, cb) {
        if (typeof options === 'function') { cb = options; options = {}; }
        if (typeof cb !== 'function') throw TypeError('Expected an LX request callback');
        const task = call('lx.request', { url, input: options ?? {} });
        let settled = false;
        pendingLxRequests++;
        const done = () => {
          if (settled) return;
          settled = true;
          pendingLxRequests = Math.max(0, pendingLxRequests - 1);
          if (pendingLxRequests === 0) notifyLxIdle();
        };
        task.promise.then(response => {
          let body = response.body;
          try { body = parse(body); } catch {}
          try { return cb(null, { ...response, statusCode: response.status, body }, body); }
          finally { done(); }
        }, error => {
          try { return cb(error, null, undefined); }
          finally { done(); }
        }).catch(() => {});
        return () => { done(); stop(task.id); };
      }
    });
  }
  async function setupCeru() {
    const { manifest, activate } = ceru;
    if (manifest?.manifestVersion !== 3 || manifest.engines?.logicRuntime !== 'ceru-js@1'
      || typeof activate !== 'function') throw Error('Expected packaged Ceru v3 logic');
    const declarations = (manifest.provides?.providers ?? []).filter(
      provider => Array.isArray(provider.protocols) && provider.protocols.includes('music.resolve@1'));
    if (declarations.length !== 1 || typeof declarations[0].id !== 'string') throw Error('Expected one Ceru music resolver');
    const providerId = declarations[0].id;
    let registering = true;
    try {
      await activate(Object.freeze({
        plugin: Object.freeze({ id: ceruInfo.id, name: ceruInfo.name, version: ceruInfo.version }),
        config: Object.freeze({ get: async () => parse(json(manifest.config ?? {})) }),
        providers: Object.freeze({
          register(id, provider) {
            if (!registering || id !== providerId || ceruResolve || typeof provider?.tracks?.resolve !== 'function') {
              throw Error('Invalid Ceru resolver registration');
            }
            ceruResolve = provider.tracks.resolve.bind(provider.tracks);
          }
        }),
        playback: Object.freeze({ failure: (error) => ({ ...error, ok: false }) }),
        http: Object.freeze({
          async request({ permissionKey, url, method, headers, json: body, responseType }) {
            if (responseType !== undefined && responseType !== 'text' && responseType !== 'json') {
              throw Error('Unsupported response type');
            }
            const response = await rpc('net.request', { permissionKey, input: { url, method, headers, body } });
            if (responseType !== 'text') {
              try { return { ...response, body: parse(response.body) }; }
              catch (error) { if (responseType === 'json') throw error; }
            }
            return response;
          }
        }),
        log: logger,
      }));
    } finally { registering = false; }
    if (!ceruResolve) throw Error('Missing Ceru resolver');
    return { id: manifest.id, providerId, qualities: declarations[0].qualities };
  }
  function operation(requestId, deadline) {
    return Object.freeze({
      requestId, deadline, remainingMs: () => Math.max(0, deadline - Date.now()),
      signal: Object.freeze({ get aborted() { return Date.now() >= deadline; } })
    });
  }
  Object.assign(globalThis, { setTimeout, clearTimeout: stop, console: logger, definePlugin: value => value });
  return Object.freeze({
    configure(source, runtime, scriptInfo) {
      if (runtime === 'lx') {
        Object.defineProperty(globalThis, 'lx', { value: lxApi(parse(scriptInfo)) });
        (0, eval)(source);
        return;
      }
      const module = { exports: {} };
      Function('module', 'exports', 'definePlugin', '"use strict";\n' + source)(module, module.exports, globalThis.definePlugin);
      if (runtime === 'ceru') {
        ceru = module.exports;
        ceruInfo = parse(scriptInfo);
        return;
      }
      plugin = module.exports.default ?? module.exports;
      if (!plugin || typeof plugin.setup !== 'function') throw Error('Expected module.exports = definePlugin({ setup })');
    },
    async dispatch(phase, encoded, requestId, deadline) {
      const args = parse(encoded);
      let result;
      if (phase === 'lx.init') {
        result = await initialization;
        if (typeof listener !== 'function') throw Error('Missing LX request handler');
        if (pendingLxRequests > 0 && !updateAlertSent) {
          const grace = Math.min(1800, Math.max(0, deadline - Date.now() - 400));
          if (grace > 20) {
            await new Promise(resolve => {
              const timerId = setTimeout(resolve, grace);
              lxIdleWaiters.push(() => { stop(timerId); resolve(); });
            });
          }
        }
        await pendingAlertWork;
      } else if (phase === 'lx.musicUrl') {
        result = await listener(args);
      } else if (phase === 'ceru.resolve') {
        result = await ceruResolve(args.ref, args.quality, operation(requestId, deadline));
      } else if (phase === 'setup' && ceru) {
        result = await setupCeru();
      } else if (phase === 'setup') {
        providers.clear();
        await plugin.setup(context);
        result = Array.from(providers, ([key, methods]) => ({ key, methods: Object.keys(methods) }));
      } else if (phase === 'migrate') {
        if (typeof plugin.migrate === 'function') await plugin.migrate(Object.freeze({ ...args, kv: context.kv }));
        result = { migrated: typeof plugin.migrate === 'function' };
      } else {
        const method = providers.get(args.providerKey)?.[phase];
        if (!method) throw Error('Missing Provider method');
        result = await method(args.input, operation(requestId, deadline));
      }
      return json(result === undefined ? null : result);
    },
    deliver(id, ok, encoded) {
      const task = pending.get(id);
      if (!task) return;
      pending.delete(id);
      if (ok) task.resolve(parse(encoded));
      else task.reject(Error('Host operation unavailable'));
    },
    finish() { pending.clear(); }
  });
})
`;
