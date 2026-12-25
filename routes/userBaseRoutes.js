import express from 'express';
import { getUserBaseStatusHistory, getUserLatestBaseStatus } from '../services/oPastor/userBaseStatusService.js';
import { requireUserSession, requireBaseFarmMembership } from '../middleware/userAuth.js';

const router = express.Router();
router.use(requireUserSession, requireBaseFarmMembership);
router.get('/:baseId/status/latest', getUserLatestBaseStatus);
router.get('/:baseId/status/history', getUserBaseStatusHistory);
export default router;
