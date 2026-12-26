// server.js
import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'node:module';

import * as mqttService from './utils/mqttService.js';
import opastorRouter from './routes/oPastor/index.js';
import trailsRouter from './routes/trails/index.js';
import farmRouter from './routes/farmRoutes.js';
import userBaseRouter from './routes/userBaseRoutes.js';
import userFarmRouter from './routes/userFarmRoutes.js';
import { createUserAnimalRouter } from './routes/userAnimalRoutes.js';
import nodeService from './services/oPastor/nodeService.js';
import gpsConfigService from './services/oPastor/gpsConfigService.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);
const { version: appVersion } = require('./package.json');

function renderCommitSha() {
  const commit = process.env.RENDER_GIT_COMMIT;
  return typeof commit === 'string' && /^[a-f0-9]{40}$/i.test(commit)
    ? commit
    : null;
}

const app = express();
const port = process.env.PORT || 10001;
const host = process.env.HOST || '0.0.0.0';

app.use(express.json({ limit: '2mb' }));
app.use(cors());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'opastor-api',
    version: appVersion,
    commit: renderCommitSha(),
  });
});

// Domain mounting
app.use('/farm', farmRouter);
app.use('/user/farms', userFarmRouter);
app.use('/user/bases', userBaseRouter);
app.use('/user/animals', createUserAnimalRouter({
  services: { nodeService, gpsConfigService },
}));
app.use('/opastor', opastorRouter);
app.use('/trails', trailsRouter);

// MQTT logging
mqttService.start();
mqttService.onMessage((topic, message) => {
  try {
    const payload = JSON.parse(message.toString());
    console.log(`[MQTT] ${topic}:`, payload);
  } catch (e) {
    console.log(`[MQTT] ${topic}: ${message.toString()}`);
  }
});

// Root
app.get('/', (req, res) =>
  res.sendFile(path.join(__dirname, 'public', 'index.html')),
);

// 404 + error
app.use((req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

app.listen(port, host, () => {
  console.log(`🚀 Server listening on http://0.0.0.0:${port}`);
});
