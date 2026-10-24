import express from 'express';
import { createSignedTimeHandler } from '../../services/oPastor/signedTimeService.js';

export function createTimeRouter(options = {}) {
  const router = express.Router();
  router.all('/time/v1', createSignedTimeHandler(options));
  return router;
}

const router = createTimeRouter();
export default router;
