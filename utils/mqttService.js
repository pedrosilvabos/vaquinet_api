// utils/mqttService.js
import mqtt from 'mqtt';
import dotenv from 'dotenv';

dotenv.config();

export const TOPICS = {
  SENSOR: 'nodes/sensors',
  UPDATE: 'nodes/update',
  DELETE: 'nodes/delete',
  NEW: 'nodes/new',
  ALL: 'nodes/all',
  DETAILS: 'nodes/details',
  TELEMETRY: 'nodes/telemetry',
};

export function createMqttService({ connect = mqtt.connect, env = process.env, logger = console } = {}) {
  let client = null;

  // Connecting is an explicit server-startup action. Importing domain services
  // in tests or tooling must not open a broker connection.
  function start() {
    if (client) return client;

    const brokerUrl = env.MQTT_BROKER_URL;
    if (!brokerUrl) throw new Error('❌ Missing MQTT_BROKER_URL in .env');

    client = connect(brokerUrl, {
      username: env.MQTT_USERNAME,
      password: env.MQTT_PASSWORD,
      protocol: 'mqtts',
      port: 8883,
      reconnectPeriod: 5000,
      connectTimeout: 10_000,
    });

    client.on('connect', () => {
      logger.log('✅ MQTT connected');
      client.subscribe('nodes/#', (err) => {
        if (err) logger.error('❌ Subscription error:', err.message);
        else logger.log('📡 Subscribed to nodes/#');
      });
    });
    client.on('reconnect', () => logger.log('🔁 MQTT reconnecting...'));
    client.on('close', () => logger.warn('⚠️ MQTT connection closed'));
    client.on('offline', () => logger.warn('⚠️ MQTT went offline'));
    client.on('error', (err) => logger.error('❌ MQTT error:', err.message));
    client.on('end', () => logger.warn('⚠️ MQTT client ended'));
    return client;
  }

  function publish(topic, payload, options = { qos: 1 }) {
    if (!client?.connected) {
      logger.warn('⚠️ MQTT not connected. Dropping publish to:', topic);
      return;
    }

    const message = typeof payload === 'string' ? payload : JSON.stringify(payload);
    logger.log(`[MQTT ➜] ${topic}: ${message}`);
    client.publish(topic, message, options, (err) => {
      if (err) logger.error(`❌ MQTT publish to ${topic} failed:`, err.message);
    });
  }

  function onMessage(callback) {
    if (!client) return;
    client.on('message', (topic, message) => callback(topic, message));
  }

  return { start, publish, onMessage, get client() { return client; } };
}

const defaultService = createMqttService();
export let client = null;
export const start = (...args) => {
  client = defaultService.start(...args);
  return client;
};
export const publish = (...args) => defaultService.publish(...args);
export const onMessage = (...args) => defaultService.onMessage(...args);
