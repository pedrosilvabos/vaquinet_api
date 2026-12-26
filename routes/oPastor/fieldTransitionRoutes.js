import express from 'express';
import fieldTransitionService from '../../services/oPastor/fieldTransitionService.js';
import { requireUserSession, requireFarmMembership } from '../../middleware/userAuth.js';

const router = express.Router();

router.post('/:farmId/field-transitions', requireUserSession, requireFarmMembership, fieldTransitionService.create);

export default router;
