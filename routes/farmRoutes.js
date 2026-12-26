import express from 'express';
import farmService from '../services/oPastor/farmService.js';
import animalIdentityService from '../services/oPastor/animalIdentityService.js';
import { requireUserSession, requireFarmMembership, requireFarmAdmin } from '../middleware/userAuth.js';

const router = express.Router();

router.get('/overview', requireUserSession, requireFarmMembership, farmService.getOverview);
router.get('/:farmId/timezone', requireUserSession, requireFarmMembership, animalIdentityService.getFarmTimezone);
router.put(
  '/:farmId/timezone',
  requireUserSession,
  requireFarmMembership,
  requireFarmAdmin,
  animalIdentityService.setFarmTimezone,
);

export default router;
