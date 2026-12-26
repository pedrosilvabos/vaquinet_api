// routes/nodeRoutes.js
import express from 'express';
import nodeService from '../../services/oPastor/nodeService.js';
import { batchTelemetry } from '../../services/oPastor/telemetryService.js';
import { requireBearerToken, requireApiScope, requireDeviceTelemetryAccess } from '../../middleware/auth.js';
import { requireAnimalFarmMembership, requireUserSession } from '../../middleware/userAuth.js';

const router = express.Router();
function requireFarmerAnimal(req, res, next) {
  req.params.nodeId ??= req.params.id;
  return requireUserSession(req, res, () => requireAnimalFarmMembership(req, res, next));
}

// Specific before generic
router.get('/latest/:id', requireFarmerAnimal, nodeService.getLatestNodeEventById);

router.get('/', requireBearerToken, requireApiScope('nodes:read:all'), nodeService.getAllNodes);
router.get('/:id/events', requireFarmerAnimal, nodeService.getNodeEventsById);
router.get('/:id', requireFarmerAnimal, nodeService.getNodeById);

router.post('/', requireBearerToken, requireApiScope('nodes:write'), nodeService.createNode);
router.put('/:id', requireBearerToken, requireApiScope('nodes:write'), nodeService.updateNode);
router.delete('/:id', requireBearerToken, requireApiScope('nodes:write'), nodeService.deleteNode);
router.post('/batch', requireBearerToken, requireApiScope('nodes:write'), nodeService.batchInsertNodes);
router.post('/sensors', requireBearerToken, requireApiScope('telemetry:write'), nodeService.processSensorData);
router.post('/telemetry/batch', requireBearerToken, requireDeviceTelemetryAccess, batchTelemetry);

export default router;
