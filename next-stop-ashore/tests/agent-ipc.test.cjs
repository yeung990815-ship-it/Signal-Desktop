'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const crypto = require('node:crypto');

const {
  AgentIpcClient,
  AgentIpcServer,
} = require('../shared/agent-ipc.cjs');

async function createPair(dispatch) {
  const token = crypto.randomBytes(32).toString('hex');
  const server = new AgentIpcServer({
    endpoint: { host: '127.0.0.1', port: 0 },
    token,
    accountId: 'acct-test-01',
    dispatch,
  });
  const address = await server.listen();
  const client = new AgentIpcClient({
    endpoint: { host: '127.0.0.1', port: address.port },
    token,
    accountId: 'acct-test-01',
  });
  await client.connect();
  return { server, client };
}

test('authenticated IPC request returns the dispatched result', async t => {
  const { server, client } = await createPair(async (method, params) => ({
    method,
    echo: params.value,
  }));
  t.after(async () => {
    client.close();
    await server.close();
  });

  assert.deepEqual(await client.request('echo', { value: 'hello' }), {
    method: 'echo',
    echo: 'hello',
  });
});

test('agent events reach the connected workbench client', async t => {
  const { server, client } = await createPair(async () => null);
  t.after(async () => {
    client.close();
    await server.close();
  });

  const received = new Promise(resolve => {
    client.once('event', (name, payload) => resolve({ name, payload }));
  });
  assert.equal(server.sendEvent('account-state', { linked: true }), true);
  assert.deepEqual(await received, {
    name: 'account-state',
    payload: { linked: true },
  });
});

test('wrong token is rejected before any request is dispatched', async t => {
  const token = crypto.randomBytes(32).toString('hex');
  const server = new AgentIpcServer({
    endpoint: { host: '127.0.0.1', port: 0 },
    token,
    accountId: 'acct-test-02',
    dispatch: async () => {
      throw new Error('must not run');
    },
  });
  const address = await server.listen();
  t.after(async () => {
    await server.close();
  });

  const client = new AgentIpcClient({
    endpoint: { host: '127.0.0.1', port: address.port },
    token: crypto.randomBytes(32).toString('hex'),
    accountId: 'acct-test-02',
  });
  await assert.rejects(client.connect(), /authentication failed/);
  client.close();
});

test('agent rejects a second simultaneous workbench connection', async t => {
  const { server, client } = await createPair(async () => null);
  t.after(async () => {
    client.close();
    await server.close();
  });

  const second = net.createConnection(client.endpoint);
  const outcome = await new Promise((resolve, reject) => {
    let data = '';
    second.on('data', chunk => {
      data += chunk.toString('utf8');
      const newline = data.indexOf('\n');
      if (newline >= 0) {
        second.destroy();
        resolve(JSON.parse(data.slice(0, newline)));
      }
    });
    second.once('error', reject);
    second.once('close', () => {
      if (!data) {
        resolve(null);
      }
    });
  });

  assert.equal(outcome?.error, 'busy');
});

test('timed-out requests are removed and do not poison later requests', async t => {
  const { server, client } = await createPair(async method => {
    if (method === 'slow') {
      return new Promise(resolve => {
        setTimeout(() => resolve('late'), 100);
      });
    }
    return 'ok';
  });
  t.after(async () => {
    client.close();
    await server.close();
  });

  await assert.rejects(client.request('slow', {}, 10), /timed out/);
  assert.equal(await client.request('fast'), 'ok');
});
