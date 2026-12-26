import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

test('MQTT startup is lazy and idempotent while retaining subscription and message delivery', async () => {
  const module = await import('../utils/mqttService.js');
  assert.equal(module.client, null, 'module import must not connect');
  let connectCalls = 0;
  const connect = () => {
    connectCalls += 1;
    const client = new EventEmitter();
    client.connected = false;
    client.subscriptions = [];
    client.subscribe = (topic) => client.subscriptions.push(topic);
    return client;
  };
  const env = {};
  const logs = { log() {}, warn() {}, error() {} };
  const service = module.createMqttService({ connect, env, logger: logs });

  assert.throws(() => service.start(), /Missing MQTT_BROKER_URL/);

  env.MQTT_BROKER_URL = 'mqtts://test.invalid';
  const client = service.start();
  assert.equal(service.start(), client);
  assert.equal(connectCalls, 1, 'server startup must connect exactly once');

  client.emit('connect');
  assert.deepEqual(client.subscriptions, ['nodes/#']);

  let received;
  service.onMessage((topic, message) => { received = [topic, message]; });
  const bytes = Buffer.from('payload');
  client.emit('message', 'nodes/sensors', bytes);
  assert.deepEqual(received, ['nodes/sensors', bytes]);
});

test('Firebase setup errors stay visible and mocked token/topic sends preserve delivery payloads', async () => {
  const module = await import('../fcm.js');
  const empty = module.createFcmService({ adminSdk: {}, env: {} });
  await assert.rejects(empty.sendToToken('token', 'title', 'body'), /Missing Firebase service account/);
  const initializationFailure = module.createFcmService({
    adminSdk: {
      apps: [],
      credential: { cert: () => ({}) },
      initializeApp() { throw new Error('test initialization failure'); },
    },
    env: {
      FIREBASE_PROJECT_ID: 'test-project',
      FIREBASE_CLIENT_EMAIL: 'test@example.invalid',
      FIREBASE_PRIVATE_KEY: 'test-private-key',
    },
  });
  await assert.rejects(
    initializationFailure.sendToToken('token', 'title', 'body'),
    /test initialization failure/,
  );

  const sent = [];
  const send = async (message) => {
    sent.push(message);
    return `message-${sent.length}`;
  };
  const initialized = [];
  const adminSdk = {
    apps: [],
    credential: { cert: (account) => ({ account }) },
    initializeApp: (options) => initialized.push(options),
    messaging: () => ({ send }),
  };
  const service = module.createFcmService({
    adminSdk,
    env: {
      FIREBASE_PROJECT_ID: 'test-project',
      FIREBASE_CLIENT_EMAIL: 'test@example.invalid',
      FIREBASE_PRIVATE_KEY: 'test-private-key',
    },
  });

  assert.equal(await service.sendToToken('device-token', 'Hello', 'World', { count: 2 }), 'message-1');
  assert.equal(await service.sendToTopic('herd-updates', 'Update', 'Ready'), 'message-2');
  assert.equal(initialized.length, 1);
  assert.equal(sent[0].token, 'device-token');
  assert.deepEqual(sent[0].data, { count: '2' });
  assert.equal(sent[1].topic, 'herd-updates');
  assert.equal(sent[0].android.notification.channelId, 'high_importance_channel');
  assert.equal(sent[0].apns.payload.aps.alert.title, 'Hello');
});
