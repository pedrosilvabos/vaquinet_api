import express from 'express';
import {
  getBaseStatusHistory,
  getLatestBaseStatus,
  postBaseStatus,
} from '../../services/oPastor/baseStatusTelemetryService.js';
import { requireBearerToken } from '../../middleware/auth.js';

const router = express.Router();

router.post('/status', requireBearerToken, postBaseStatus);
router.get('/:baseId/status/latest', requireBearerToken, getLatestBaseStatus);
router.get('/:baseId/status/history', requireBearerToken, getBaseStatusHistory);

export default router;
