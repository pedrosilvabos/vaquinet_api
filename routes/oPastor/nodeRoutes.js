import express from "express";
import nodeService from "../../services/oPastor/nodeService.js";
import behaviorObservationService from "../../services/oPastor/behaviorObservationService.js";
import coverageService from "../../services/oPastor/coverageService.js";
import areaStatusService from "../../services/oPastor/areaStatusService.js";
import gpsConfigService from "../../services/oPastor/gpsConfigService.js";
import { batchTelemetry } from "../../services/oPastor/telemetryService.js";
import { telemetryV1 } from "../../services/oPastor/telemetryV1Service.js";
import {
  requireBearerToken,
  requireApiScope,
  requireDeviceScope,
  requireDeviceNodeAccess,
  requireDeviceTelemetryAccess,
} from "../../middleware/auth.js";
import { requireAnimalFarmMembership, requireUserSession } from "../../middleware/userAuth.js";
import animalIdentityService from "../../services/oPastor/animalIdentityService.js";

const router = express.Router();

function requireFarmerAnimal(req, res, next) {
  req.params.nodeId ??= req.params.id;
  return requireUserSession(req, res, () => requireAnimalFarmMembership(req, res, next));
}

// Device listing is filtered by the Base assignments associated with the
// calling token. Administrative listing requires an explicit scoped grant.
router.get("/latest/:id", requireFarmerAnimal, nodeService.getLatestNodeEventById);
router.get("/", requireBearerToken, requireDeviceScope, nodeService.getAllNodes);
router.get("/admin/all", requireBearerToken, requireApiScope('nodes:read:all'), nodeService.getAllNodes);
router.get(
  "/animals/:animalId/node-assignment",
  requireBearerToken,
  requireApiScope('assignments:read'),
  animalIdentityService.getCurrentNodeAssignment,
);
router.post(
  "/animals/:animalId/node-assignment",
  requireBearerToken,
  requireApiScope('assignments:write'),
  animalIdentityService.replaceNodeAssignment,
);
router.get("/inactive", requireBearerToken, requireApiScope('nodes:read:all'), nodeService.getInactiveNodes);
router.get("/:id/events", requireFarmerAnimal, nodeService.getNodeEventsById);
router.get("/:id/location/latest", requireFarmerAnimal, coverageService.getLatestNodeLocation);
router.get("/:id/area-status", requireFarmerAnimal, areaStatusService.getNodeAreaStatus);
router.get("/:id/gps-config", requireBearerToken, requireDeviceNodeAccess, gpsConfigService.getNodeGpsConfig);
router.get("/:id/coverage", requireFarmerAnimal, coverageService.getNodeCoverage);
router.put(
  "/:id/gps-config",
  requireBearerToken,
  requireApiScope('nodes:gps-config:write'),
  gpsConfigService.putNodeGpsConfig,
);
router.get("/:id/activity", requireFarmerAnimal, nodeService.getNodeActivityById);
router.get("/:id/movement-timeline", requireFarmerAnimal, nodeService.getNodeMovementTimelineById);
router.get("/:id/battery-timeline", requireFarmerAnimal, nodeService.getNodeBatteryTimelineById);
router.get("/:id/anomaly-evidence", requireFarmerAnimal, nodeService.getNodeAnomalyEvidenceById);
router.get(
  "/:id/behavior-observations",
  requireFarmerAnimal,
  behaviorObservationService.listObservations,
);
router.get(
  "/:id/behavior-observations/active",
  requireFarmerAnimal,
  behaviorObservationService.getActiveObservation,
);
router.post(
  "/:id/behavior-observations/start",
  requireFarmerAnimal,
  behaviorObservationService.startObservation,
);
router.post(
  "/:id/behavior-observations/stop",
  requireFarmerAnimal,
  behaviorObservationService.stopObservation,
);
router.post(
  "/:id/behavior-observations/switch",
  requireFarmerAnimal,
  behaviorObservationService.switchObservation,
);
router.post(
  "/:id/behavior-observations/cancel",
  requireFarmerAnimal,
  behaviorObservationService.cancelObservation,
);
router.get("/:id", requireFarmerAnimal, nodeService.getNodeById);
router.put("/:id", requireBearerToken, requireApiScope('nodes:write'), nodeService.updateNode);
router.patch("/:id", requireBearerToken, requireApiScope('nodes:write'), nodeService.updateNode);
router.delete("/:id", requireBearerToken, requireApiScope('nodes:write'), nodeService.deleteNode);

router.post("/", requireBearerToken, requireApiScope('nodes:write'), nodeService.createNode);
router.post("/batch", requireBearerToken, requireApiScope('nodes:write'), nodeService.batchInsertNodes);
router.post("/sensors", requireBearerToken, requireApiScope('telemetry:write'), nodeService.processSensorData);
router.post("/telemetry/batch", requireBearerToken, requireDeviceTelemetryAccess, batchTelemetry);
router.post("/telemetry/v1", requireBearerToken, requireDeviceTelemetryAccess, telemetryV1);

export default router;
