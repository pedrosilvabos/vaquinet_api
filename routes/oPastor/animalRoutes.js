import express from 'express';
import activityBaselineService from '../../services/oPastor/activityBaselineService.js';
import { requireAnimalFarmMembership, requireUserSession } from '../../middleware/userAuth.js';

const router = express.Router();

router.get('/:animalId/activity-baseline', (req, res, next) => {
  req.params.nodeId = req.params.animalId;
  return requireUserSession(req, res, () =>
    requireAnimalFarmMembership(req, res, () => activityBaselineService.getAnimalBaseline(req, res, next)));
});

export default router;
