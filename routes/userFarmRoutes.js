import express from 'express';
import fenceService from '../services/oPastor/fenceService.js';
import fieldTransitionService from '../services/oPastor/fieldTransitionService.js';
import { requireFarmAdmin, requireFarmMembership, requireFenceFarmMembership, requireUserSession } from '../middleware/userAuth.js';

const router = express.Router();
router.use('/:farmId/fences', requireUserSession, requireFarmMembership);
router.use('/:farmId/field-transitions', requireUserSession, requireFarmMembership);

function bindAuthorizedFarm(req, res, next) {
  if (req.body?.farm_id && req.body.farm_id !== req.authorizedFarmId) {
    return res.status(403).json({ error: 'farm_access_denied' });
  }
  req.query.farm_id = req.authorizedFarmId;
  if (req.body && typeof req.body === 'object') req.body.farm_id = req.authorizedFarmId;
  return next();
}

router.get('/:farmId/fences/check', bindAuthorizedFarm, fenceService.checkPoint);
router.get('/:farmId/fences', bindAuthorizedFarm, fenceService.getAllFences);
router.post('/:farmId/fences', requireFarmAdmin, bindAuthorizedFarm, fenceService.createFence);
router.get('/:farmId/fences/:id', requireFenceFarmMembership, fenceService.getFenceById);
router.put('/:farmId/fences/:id', requireFenceFarmMembership, requireFarmAdmin, bindAuthorizedFarm, fenceService.updateFence);
router.delete('/:farmId/fences/:id', requireFenceFarmMembership, requireFarmAdmin, fenceService.deleteFence);
router.post('/:farmId/field-transitions', fieldTransitionService.create);

export default router;
