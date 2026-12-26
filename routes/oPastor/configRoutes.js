import express from 'express';
import configService from '../../services/oPastor/configService.js';
import { requireBearerToken, requireApiScope } from '../../middleware/auth.js';
const router = express.Router();

// FCM first so it doesn't get caught by :key
router.get('/fcm/token', requireBearerToken, requireApiScope('config:read'), configService.getLatestFcmToken);
router.post('/fcm/token', requireBearerToken, requireApiScope('config:write'), configService.setFcmToken);

// KV after
router.get('/:key', requireBearerToken, requireApiScope('config:read'), configService.getByKey);
router.post('/', requireBearerToken, requireApiScope('config:write'), configService.setByKey);

export default router;
