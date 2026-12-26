import express from 'express';
import behaviorObservationService from '../services/oPastor/behaviorObservationService.js';
import coverageService from '../services/oPastor/coverageService.js';
import areaStatusService from '../services/oPastor/areaStatusService.js';
import activityBaselineService from '../services/oPastor/activityBaselineService.js';
import accelCalibrationService from '../services/oPastor/accelCalibrationService.js';
import {
  requireAnimalFarmMembership,
  requireUserSession,
} from '../middleware/userAuth.js';

function nodeIdAsLegacyId(handler) {
  return (req, res, next) => {
    req.params.id = req.params.nodeId;
    return handler(req, res, next);
  };
}

export function createUserAnimalRouter({
  sessionMiddleware = requireUserSession,
  animalMembershipMiddleware = requireAnimalFarmMembership,
  services,
} = {}) {
  if (!services?.nodeService || !services?.gpsConfigService) {
    throw new TypeError('user animal route services are required');
  }
  const router = express.Router();

  // Resolve the node's active assignment and verify membership for every
  // endpoint under this namespace; no client-supplied farm ID is consulted.
  router.use('/:nodeId', sessionMiddleware, animalMembershipMiddleware);

  router.get('/:nodeId', nodeIdAsLegacyId(services.nodeService.getNodeById));
  router.patch('/:nodeId/profile', nodeIdAsLegacyId(services.nodeService.updateNode));
  router.put('/:nodeId/profile', nodeIdAsLegacyId(services.nodeService.updateNode));
  router.get('/:nodeId/latest', nodeIdAsLegacyId(services.nodeService.getLatestNodeEventById));
  router.get('/:nodeId/events', nodeIdAsLegacyId(services.nodeService.getNodeEventsById));
  router.get('/:nodeId/activity', nodeIdAsLegacyId(services.nodeService.getNodeActivityById));
  router.get(
    '/:nodeId/movement-timeline',
    nodeIdAsLegacyId(services.nodeService.getNodeMovementTimelineById),
  );
  router.get(
    '/:nodeId/battery-timeline',
    nodeIdAsLegacyId(services.nodeService.getNodeBatteryTimelineById),
  );
  router.get(
    '/:nodeId/gps-config',
    nodeIdAsLegacyId(services.gpsConfigService.getNodeGpsConfig),
  );
  router.put('/:nodeId/gps-config', nodeIdAsLegacyId(services.gpsConfigService.putNodeGpsConfig));
  router.get('/:nodeId/location/latest', nodeIdAsLegacyId(coverageService.getLatestNodeLocation));
  router.get('/:nodeId/area-status', nodeIdAsLegacyId(areaStatusService.getNodeAreaStatus));
  router.get('/:nodeId/coverage', nodeIdAsLegacyId(coverageService.getNodeCoverage));
  router.get('/:nodeId/anomaly-evidence', nodeIdAsLegacyId(services.nodeService.getNodeAnomalyEvidenceById));
  router.get('/:nodeId/activity-baseline', (req, res, next) => {
    req.params.animalId = req.params.nodeId;
    return activityBaselineService.getAnimalBaseline(req, res, next);
  });
  router.get('/:nodeId/calibration/accelerometer/diagnostics', (req, res, next) => {
    req.query.animalId = req.params.nodeId;
    return accelCalibrationService.getAccelerometerDiagnostics(req, res, next);
  });
  router.get('/:nodeId/behavior-observations', nodeIdAsLegacyId(behaviorObservationService.listObservations));
  router.get('/:nodeId/behavior-observations/active', nodeIdAsLegacyId(behaviorObservationService.getActiveObservation));
  router.post('/:nodeId/behavior-observations/start', nodeIdAsLegacyId(behaviorObservationService.startObservation));
  router.post('/:nodeId/behavior-observations/stop', nodeIdAsLegacyId(behaviorObservationService.stopObservation));
  router.post('/:nodeId/behavior-observations/switch', nodeIdAsLegacyId(behaviorObservationService.switchObservation));
  router.post('/:nodeId/behavior-observations/cancel', nodeIdAsLegacyId(behaviorObservationService.cancelObservation));

  return router;
}
