import express from 'express';
import fenceService from '../../services/oPastor/fenceService.js';
import { requireBearerToken, requireApiScope } from '../../middleware/auth.js';

const router = express.Router();
const UUIDv4 = '([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})';

// Specific routes first
router.get('/check', requireBearerToken, requireApiScope('fences:read:any'), fenceService.checkPoint);

// Collection
router.get('/', requireBearerToken, requireApiScope('fences:read:any'), fenceService.getAllFences);
router.post('/', requireBearerToken, requireApiScope('fences:write:any'), fenceService.createFence);

// Item routes with UUID guard
router.get(`/:id${UUIDv4}`, requireBearerToken, requireApiScope('fences:read:any'), fenceService.getFenceById);
router.put(`/:id${UUIDv4}`, requireBearerToken, requireApiScope('fences:write:any'), fenceService.updateFence);
router.delete(`/:id${UUIDv4}`, requireBearerToken, requireApiScope('fences:write:any'), fenceService.deleteFence);

export default router;
