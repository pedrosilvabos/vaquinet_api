// fcm.js
import admin from "firebase-admin";
import dotenv from "dotenv";

dotenv.config();

export function createFcmService({ adminSdk = admin, env = process.env } = {}) {
  let messaging;

  function getMessaging() {
    if (messaging) return messaging;

    const serviceAccount = {
      projectId: env.FIREBASE_PROJECT_ID,
      clientEmail: env.FIREBASE_CLIENT_EMAIL,
      privateKey: env.FIREBASE_PRIVATE_KEY?.replace(/\\\\n/g, "\n").replace(/\\n/g, "\n"),
    };

    if (!serviceAccount.projectId || !serviceAccount.clientEmail || !serviceAccount.privateKey) {
      throw new Error("Missing Firebase service account environment variables");
    }

    if (!adminSdk.apps.length) {
      adminSdk.initializeApp({
        credential: adminSdk.credential.cert(serviceAccount),
      });
    }
    messaging = adminSdk.messaging();
    return messaging;
  }

  async function sendToToken(token, title, body, data = {}) {
    return getMessaging().send({
    token,
    notification: { title, body },
    data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v)])),
    android: {
      priority: "high",
      notification: {
        channelId: "high_importance_channel", // must match the channel you created in Flutter
        priority: "max",
        defaultSound: true,
      },
    },
    apns: {
      payload: {
        aps: {
          sound: "default",
          alert: { title, body },
        },
      },
    },
    });
  }

  async function sendToTopic(topic, title, body, data = {}) {
    return getMessaging().send({
    topic,
    notification: { title, body },
    data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v)])),
    android: {
      priority: "high",
      notification: {
        channelId: "high_importance_channel",
        priority: "max",
        defaultSound: true,
      },
    },
    apns: {
      payload: {
        aps: {
          sound: "default",
          alert: { title, body },
        },
      },
    },
    });
  }

  return { sendToToken, sendToTopic };
}

const defaultService = createFcmService();
export const sendToToken = (...args) => defaultService.sendToToken(...args);
export const sendToTopic = (...args) => defaultService.sendToTopic(...args);
