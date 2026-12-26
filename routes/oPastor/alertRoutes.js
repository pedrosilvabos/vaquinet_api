// File: /routes/alertRoutes.js
import express from 'express';
import { getAllAlerts, createAlert, markAlertSent  } from'../../services/oPastor/alertService.js';
import { requireBearerToken, requireApiScope, requireDeviceScope, requireDeviceBaseAccess, requireDeviceAlertAccess } from '../../middleware/auth.js';

const router = express.Router();

router.get('/', requireBearerToken, requireDeviceScope, getAllAlerts);
router.post('/', requireBearerToken, requireDeviceBaseAccess, createAlert);
router.patch('/:id/sent', requireBearerToken, requireDeviceAlertAccess, markAlertSent);

export default router;

