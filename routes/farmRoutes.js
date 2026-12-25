import express from 'express';
import farmService from '../services/oPastor/farmService.js';
import animalIdentityService from '../services/oPastor/animalIdentityService.js';
import { requireBearerToken } from '../middleware/auth.js';
import { requireUserSession, requireFarmMembership } from '../middleware/userAuth.js';

const router = express.Router();

router.get('/overview', requireUserSession, requireFarmMembership, farmService.getOverview);
router.get('/:farmId/timezone', requireUserSession, requireFarmMembership, animalIdentityService.getFarmTimezone);
router.put(
  '/:farmId/timezone',
  requireBearerToken,
  animalIdentityService.setFarmTimezone,
);

export default router;
