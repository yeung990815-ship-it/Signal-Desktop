'use strict';

const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');
const net = require('node:net');

const PROTOCOL_VERSION = 1;
const MAX_LINE_BYTES = 1024 * 1024;
const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;

function encodePacket(packet) {
  const json = JSON.stringify(packet);
  if (Buffer.byteLength(json, 'utf8') > MAX_LINE_BYTES) {
    throw new Error('Agent IPC packet exceeds the maximum frame size.');
  }
  return `${json}\n`;
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ''), 'utf8');
  const b = Buffer.from(String(right || ''), 'utf8');
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

function parseFrame(line) {
  let packet;
  try {
    packet = JSON.parse(line);
  } catch {
    throw new Error('Agent IPC received malformed JSON.');
  }
  if (!packet || typeof packet !== 'object' || Array.isArray(packet)) {
    throw new Error('Agent IPC packet must be an object.');
  }
  return packet;
}

class AgentIpcServer extends EventEmitter {
  constructor({ endpoint, token, accountId, dispatch, maxLineBytes = MAX_LINE_BYTES }) {
    super();
    if (!endpoint) throw new Error('Agent IPC endpoint is required.');
    if (typeof token !== 'string' || token.length < 32) throw new Error('Agent IPC token must contain at least 32 characters.');
    if (!accountId) throw new Error('Agent IPC accountId is required.');
    if (typeof dispatch !== 'function') throw new Error('Agent IPC dispatch function is required.');
    this.endpoint = endpoint;
    this.token = token;
    this.accountId = String(accountId);
    this.dispatch = dispatch;
    this.maxLineBytes = maxLineBytes;
    this.server = null;
    this.socket = null;
    this.authenticated = false;
    this.closed = false;
    this.buffer = '';
  }

  listen() {
    if (this.server) return Promise.reject(new Error('Agent IPC server is already listening.'));
    return new Promise((resolve, reject) => {
      const server = net.createServer(socket => this.#accept(socket));
      this.server = server;
      const onError = error => {
        server.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve(server.address());
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(this.endpoint);
    });
  }

  #accept(socket) {
    if (this.closed || (this.socket && !this.socket.destroyed)) {
      socket.end(`${JSON.stringify({ type: 'hello', ok: false, error: 'busy' })}\n`);
      return;
    }
    this.socket = socket;
    this.authenticated = false;
    this.buffer = '';
    socket.setNoDelay(true);
    socket.on('data', chunk => this.#onData(chunk));
    socket.on('error', error => this.emit('socketError', error));
    socket.on('close', () => {
      if (this.socket === socket) {
        this.socket = null;
        this.authenticated = false;
        this.buffer = '';
      }
      this.emit('disconnect');
    });
    this.emit('connection');
  }

  #onData(chunk) {
    if (!this.socket) return;
    this.buffer += chunk.toString('utf8');
    if (Buffer.byteLength(this.buffer, 'utf8') > this.maxLineBytes && !this.buffer.includes('\n')) {
      this.socket.destroy(new Error('Agent IPC frame exceeds the maximum size.'));
      return;
    }
    let newline;
    while ((newline = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, newline).replace(/\r$/, '');
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      if (Buffer.byteLength(line, 'utf8') > this.maxLineBytes) {
        this.socket.destroy(new Error('Agent IPC frame exceeds the maximum size.'));
        return;
      }
      let packet;
      try {
        packet = parseFrame(line);
      } catch (error) {
        this.#write({ type: 'protocol-error', error: error.message });
        this.socket.destroy();
        return;
      }
      if (!this.authenticated) {
        this.#authenticate(packet);
      } else {
        void this.#handlePacket(packet);
      }
    }
    if (Buffer.byteLength(this.buffer, 'utf8') > this.maxLineBytes && !this.buffer.includes('\n')) {
      this.socket?.destroy(new Error('Agent IPC frame exceeds the maximum size.'));
    }
  }

  #authenticate(packet) {
    if (packet.type !== 'hello' || packet.protocolVersion !== PROTOCOL_VERSION || !safeEqual(packet.token, this.token)) {
      this.#write({ type: 'hello', ok: false, error: 'unauthorized' });
      this.socket?.end();
      return;
    }
    this.authenticated = true;
    this.#write({
      type: 'hello',
      ok: true,
      protocolVersion: PROTOCOL_VERSION,
      accountId: this.accountId,
      pid: process.pid,
    });
    this.emit('authenticated');
  }

  async #handlePacket(packet) {
    if (packet.type !== 'request' || typeof packet.id !== 'string' || typeof packet.method !== 'string') {
      this.#write({ type: 'protocol-error', error: 'invalid-request' });
      return;
    }
    try {
      const result = await this.dispatch(packet.method, packet.params ?? {});
      this.#write({ type: 'response', id: packet.id, ok: true, result: result ?? null });
    } catch (error) {
      this.#write({
        type: 'response',
        id: packet.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  #write(packet) {
    if (!this.socket || this.socket.destroyed) return false;
    try {
      return this.socket.write(encodePacket(packet));
    } catch (error) {
      this.emit('socketError', error);
      return false;
    }
  }

  sendEvent(name, payload) {
    if (!this.authenticated) return false;
    return this.#write({ type: 'event', name, payload: payload ?? null });
  }

  close() {
    if (this.closed) return Promise.resolve();
    this.closed = true;
    this.socket?.destroy();
    this.socket = null;
    if (!this.server) return Promise.resolve();
    const server = this.server;
    this.server = null;
    return new Promise(resolve => server.close(() => resolve()));
  }
}

class AgentIpcClient extends EventEmitter {
  constructor({ endpoint, token, accountId, requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS, maxLineBytes = MAX_LINE_BYTES }) {
    super();
    if (!endpoint) throw new Error('Agent IPC endpoint is required.');
    if (typeof token !== 'string' || token.length < 32) throw new Error('Agent IPC token must contain at least 32 characters.');
    this.endpoint = endpoint;
    this.token = token;
    this.accountId = accountId == null ? undefined : String(accountId);
    this.requestTimeoutMs = requestTimeoutMs;
    this.maxLineBytes = maxLineBytes;
    this.socket = null;
    this.buffer = '';
    this.connected = false;
    this.connectPromise = null;
    this.pending = new Map();
  }

  connect() {
    if (this.connected) return Promise.resolve();
    if (this.connectPromise) return this.connectPromise;
    this.connectPromise = new Promise((resolve, reject) => {
      const socket = net.createConnection(this.endpoint);
      this.socket = socket;
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        if (error) reject(error); else resolve();
      };
      const timer = setTimeout(() => {
        socket.destroy();
        finishnew = new Error('Timed out authenticating with Signal agent.'));
      }, this.requestTimeoutMs);
      socket.setNdDelay(true);
      socket.once('connect', () => {
        try {
          socket.write(encodePacket({ type: 'hello', protocolVersion: PROTOCOL_VERSION, token: this.token }));
        } catch (error) {
          clearTimeout(timer);
          finish(error);
        }
      });
      socket.on('data', chunk => {
        try {
          this.#onData(chunk, packet => {
            if (packet.type !== 'hello') return false;
            clearTimeout(timer);
            if (!packet.ok || packet.protocolVersion !== PROTOCOL_VERSION) {
              finishnew = new Error(`Signal agent authentication failed: ${packet.error || 'protocol mismatch'}`));
              socket.destroy();
              return true;
            }
            if (this.accountId && packet.accountId !== this.accountId) {
              finishnew Error('Signal agent account identity does not match the requested account.');
              socket.destroy();
              return true;
            }
            this.connected = true;
            this.emit('connected', packet);
            finish();
            return true;
          });
        } catch (error) {
          clearTimeout(timer);
          finish(error);
          socket.destroy();
        }
      });
      socket.once('error', error => {
        clearTimeout(timer);
        finish(error);
      });
      socket.once('close', () => {
        clearTimeout(timer);
        this.#disconnect(new Error('Signal agent connection closed.'));
        if (!settled) finishnew = new Error('Signal agent connection closed before authentication.');
      });
    }).finally(() => { this.connectPromise = null; });
    return this.connectPromise;
  }

  #onData(chunk, beforeAuth) {
    this.buffer += chunk.toString('utf8');
    if (Buffer.byteLength(this.buffer, 'utf8') > this.maxLineBytes && !this.buffer.includes('\n')) {
      throw new Error('Signal agent response exceeds the maximum frame size.');
    }
    let newline;
    while ((newline = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, newline).replace(/\r$/, '');
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      if (Buffer.byteLength(line, 'utf8') > this.maxLineBytes) throw new Error('Signal agent response exceeds the maximum frame size.');
      const packet = parseFrame(line);
      if (!this.connected && beforeAuth && beforeAuth(packet)) continue;
      if (packet.type === 'response' && typeof packet.id === 'string') {
        const pending = this.pending.get(packet.id);
        if (!pending) continue;
        this.pending.delete(packet.id);
        clearTimeout(pending.timer);
        if (packet.ok) pending.resolve(packet.result);
        else pending.reject(new Errop(packet.error || 'Signal agent request failed.'));
      } else if (packet.type === 'event' && typeof packet.name === 'string') {
        this.emit('event', packet.name, packet.payload);
      } else if (packet.type === 'protocol-error') {
        this.emit('protocolError', packet.error);
      }
    }
    if (Buffer.byteLength(this.buffer, 'utf8') > this.maxLineBytes && !this.buffer.includes('\\n')) {
      throw new Error('Signal agent response exceeds the maximum frame size.');
    }
  }

  request(method, params = {}, timeoutMs = this.requestTimeoutMs) {
    return this.connect().then(() => new Promise((resolve, reject) => {
      const id = crypto.randomUUID();
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("Signal agent request timed out: ${method}"));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this.socket.write(encodePacket({ type: 'request', id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    }));
  }

  #disconnect(error) {
    if (this.connected) this.emit('disconnected', error);
    this.connected = false;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.socket = null;
  }

  close() {
    const socket = this.socket;
    this.#disconnect(new Error('Signal agent client closed.'));
    if (socket && !socket.destroyed) socket.end();
  }
}

module.exports = {
  AgentIpcClient,
  AgentIpcServer,
  DEFAULT_REQUEST_TIMEOUT_MS,
  MAX_LINE_BYTES,
  PROTOCOL_VERSION,
};
