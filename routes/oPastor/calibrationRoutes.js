import express from 'express';
import accelCalibrationService from '../../services/oPastor/accelCalibrationService.js';
import { requireBearerToken, requireDeviceNodeAccess, requireDeviceBaseAccess } from '../../middleware/auth.js';

const router = express.Router();

router.get('/accelerometer/diagnostics', requireBearerToken, requireDeviceNodeAccess, accelCalibrationService.getAccelerometerDiagnostics);
router.post('/accelerometer/batch', requireBearerToken, requireDeviceBaseAccess, accelCalibrationService.postAccelerometerBatch);

export default router;
