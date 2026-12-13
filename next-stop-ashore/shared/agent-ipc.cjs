'use strict';

const { EventEmitter } = require('node:events');
const { randomUUID, timingSafeEqual } = require('node:crypto');
const net = require('node:net');

const PROTOCOL_VERSION = 1;
const MAX_FRAME_BYTES = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 20_000;

function frame(packet) {
  const json = JSON.stringify(packet);
  if (Buffer.byteLength(json, 'utf8') > MAX_FRAME_BYTES) {
    throw new Error('IPC frame exceeds 1 MiB.');
  }
  return `${json}\n`;
}

function parse(line) {
  const packet = JSON.parse(line);
  if (!packet || typeof packet !== 'object' || Array.isArray(packet)) {
    throw new Error('IPC frame must be a JSON object.');
  }
  return packet;
}

function tokenMatches(received, expected) {
  const a = Buffer.from(String(received || ''), 'utf8');
  const b = Buffer.from(String(expected || ''), 'utf8');
  return a.length >= 32 && a.length === b.length && timingSafeEqual(a, b);
}

class AgentIpcServer extends EventEmitter {
  constructor({ endpoint, token, accountId, dispatch }) {
    super();
    if (!endpoint || typeof token !== 'string' || token.length < 32 || !accountId || typeof dispatch !== 'function') {
      throw new Error('Invalid AgentIpcServer configuration.');
    }
    this.endpoint = endpoint;
    this.token = token;
    this.accountId = String(accountId);
    this.dispatch = dispatch;
    this.server = null;
    this.socket = null;
    this.authenticated = false;
    this.buffer = '';
    this.closed = false;
  }

  listen() {
    if (this.server) throw new Error('Agent IPC server already listening.');
    return new Promise((resolve, reject) => {
      const server = net.createServer(socket => this.#accept(socket));
      this.server = server;
      server.once('error', reject);
      server.listen(this.endpoint, () => {
        server.removeListener('error', reject);
        resolve(server.address());
      });
    });
  }

  #accept(socket) {
    if (this.closed || (this.socket && !this.socket.destroyed)) {
      socket.end(frame({ type: 'hello', ok: false, error: 'busy' }));
      return;
    }
    this.socket = socket;
    this.authenticated = false;
    this.buffer = '';
    socket.setNoDelay(true);
    socket.on('data', chunk => this.#read(chunk));
    socket.on('error', error => this.emit('socketError', error));
    socket.on('close', () => {
      if (this.socket === socket) {
        this.socket = null;
        this.authenticated = false;
        this.buffer = '';
      }
      this.emit('disconnect');
    });
  }

  #read(chunk) {
    if (!this.socket) return;
    this.buffer += chunk.toString('utf8');
    let index;
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index).replace(/\r$/, '');
      this.buffer = this.buffer.slice(index + 1);
      if (!line) continue;
      if (Buffer.byteLength(line, 'utf8') > MAX_FRAME_BYTES) return this.socket.destroy();
      let packet;
      try { packet = parse(line); } catch { return this.socket.destroy(); }
      if (!this.authenticated) this.#handshake(packet);
      else void this.#request(packet);
    }
    if (Buffer.byteLength(this.buffer, 'utf8') > MAX_FRAME_BYTES) this.socket.destroy();
  }

  #handshake(packet) {
    if (packet.type !== 'hello' || packet.protocolVersion !== PROTOCOL_VERSION || !tokenMatches(packet.token, this.token)) {
      this.#write({ type: 'hello', ok: false, error: 'unauthorized' });
      this.socket?.end();
      return;
    }
    this.authenticated = true;
    this.#write({ type: 'hello', ok: true, protocolVersion: PROTOCOL_VERSION, accountId: this.accountId, pid: process.pid });
    this.emit('authenticated');
  }

  async #request(packet) {
    if (packet.type !== 'request' || typeof packet.id !== 'string' || typeof packet.method !== 'string') {
      this.#write({ type: 'protocol-error', error: 'invalid-request' });
      return;
    }
    try {
      const result = await this.dispatch(packet.method, packet.params ?? {});
      this.#write({ type: 'response', id: packet.id, ok: true, result: result ?? null });
    } catch (error) {
      this.#write({ type: 'response', id: packet.id, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }

  #write(packet) {
    if (!this.socket || this.socket.destroyed) return false;
    try { return this.socket.write(frame(packet)); }
    catch (error) { this.emit('socketError', error); return false; }
  }

  sendEvent(name, payload) {
    return this.authenticated && this.#write({ type: 'event', name, payload: payload ?? null });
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
  constructor({ endpoint, token, accountId, timeoutMs = DEFAULT_TIMEOUT_MS }) {
    super();
    if (!endpoint || typeof token !== 'string' || token.length < 32) throw new Error('Invalid AgentIpcClient configuration.');
    this.endpoint = endpoint;
    this.token = token;
    this.accountId = accountId == null ? undefined : String(accountId);
    this.timeoutMs = timeoutMs;
    this.socket = null;
    this.buffer = '';
    this.connected = false;
    this.connecting = null;
    this.pending = new Map();
  }

  connect() {
    if (this.connected) return Promise.resolve();
    if (this.connecting) return this.connecting;
    this.connecting = new Promise((resolve, reject) => {
      const socket = net.createConnection(this.endpoint);
      this.socket = socket;
      let settled = false;
      const finish = error => {
        if (settled) return;
        settled = true;
        if (error) reject(error); else resolve();
      };
      const timer = setTimeout(() => {
        socket.destroy();
        finish(new Error('Timed out authenticating with Signal agent.'));
      }, this.timeoutMs);
      socket.setNoDelay(true);
      socket.once('connect', () => {
        try { socket.write(frame({ type: 'hello', protocolVersion: PROTOCOL_VERSION, token: this.token })); }
        catch (error) { clearTimeout(timer); finish(error); }
      });
      socket.on('data', chunk => {
        try {
          this.#read(chunk, packet => {
            if (packet.type !== 'hello') return false;
            clearTimeout(timer);
            if (!packet.ok || packet.protocolVersion !== PROTOCOL_VERSION) {
              finish(new Error(`Signal agent authentication failed: ${packet.error || 'protocol mismatch'}`));
              socket.destroy();
              return true;
            }
            if (this.accountId && packet.accountId !== this.accountId) {
              finish(new Error('Signal agent account identity mismatch.'));
              socket.destroy();
              return true;
            }
            this.connected = true;
            this.emit('connected', packet);
            finish();
            return true;
          });
        } catch (error) { clearTimeout(timer); finish(error); socket.destroy(); }
      });
      socket.once('error', error => { clearTimeout(timer); finish(error); });
      socket.once('close', () => {
        clearTimeout(timer);
        this.#disconnect(new Error('Signal agent connection closed.'));
        if (!settled) finish(new Error('Signal agent connection closed before authentication.'));
      });
    }).finally(() => { this.connecting = null; });
    return this.connecting;
  }

  #read(chunk, beforeAuth) {
    this.buffer += chunk.toString('utf8');
    let index;
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index).replace(/\r$/, '');
      this.buffer = this.buffer.slice(index + 1);
      if (!line) continue;
      if (Buffer.byteLength(line, 'utf8') > MAX_FRAME_BYTES) throw new Error('Signal agent frame too large.');
      const packet = parse(line);
      if (!this.connected && beforeAuth && beforeAuth(packet)) continue;
      if (packet.type === 'response' && typeof packet.id === 'string') {
        const pending = this.pending.get(packet.id);
        if (!pending) continue;
        this.pending.delete(packet.id);
        clearTimeout(pending.timer);
        if (packet.ok) pending.resolve(packet.result);
        else pending.reject(new Error(packet.error || 'Signal agent request failed.'));
      } else if (packet.type === 'event' && typeof packet.name === 'string') {
        this.emit('event', packet.name, packet.payload);
      } else if (packet.type === 'protocol-error') this.emit('protocolError', packet.error);
    }
    if (Buffer.byteLength(this.buffer, 'utf8') > MAX_FRAME_BYTES) throw new Error('Signal agent frame too large.');
  }

  request(method, params = {}, timeoutMs = this.timeoutMs) {
    return this.connect().then(() => new Promise((resolve, reject) => {
      const id = randomUUID();
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Signal agent request timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.socket.write(frame({ type: 'request', id, method, params })); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    }));
  }

  #disconnect(error) {
    if (this.connected) this.emit('disconnected', error);
    this.connected = false;
    for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(error); }
    this.pending.clear();
    this.socket = null;
  }

  close() {
    const socket = this.socket;
    this.#disconnect(new Error('Signal agent client closed.'));
    if (socket && !socket.destroyed) socket.end();
  }
}

module.exports = { AgentIpcClient, AgentIpcServer, DEFAULT_TIMEOUT_MS, MAX_FRAME_BYTES, PROTOCOL_VERSION };
