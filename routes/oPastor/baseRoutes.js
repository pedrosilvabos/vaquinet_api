import express from 'express';
import {
  getBaseStatusHistory,
  getLatestBaseStatus,
  postBaseStatus,
} from '../../services/oPastor/baseStatusTelemetryService.js';
import { requireBearerToken, requireDeviceBaseAccess } from '../../middleware/auth.js';

const router = express.Router();

router.post('/status', requireBearerToken, postBaseStatus);
router.get('/:baseId/status/latest', requireBearerToken, requireDeviceBaseAccess, getLatestBaseStatus);
router.get('/:baseId/status/history', requireBearerToken, requireDeviceBaseAccess, getBaseStatusHistory);

export default router;
