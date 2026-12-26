import { opastorDb as supabase, getOpastorServiceDb } from "../../config/supabase.js";
import { interpretActivity } from './activityInterpretationService.js';
import { correlateHerdActivity } from './herdActivityCorrelationService.js';
import { getActiveFieldTransitionsForAnimals } from './fieldTransitionContextService.js';

// Status derivation thresholds. Keep these conservative: they are API-side
// presentation hints, not persisted animal health diagnoses.
const OFFLINE_THRESHOLD_MS = 6 * 60 * 60 * 1000; // latest telemetry older than 6h => Offline.
const RECENT_BEHAVIOR_WINDOW_MS = 3 * 60 * 60 * 1000; // bulk behavior window used for all nodes.
const LOW_BATTERY_VOLTAGE = 3.6; // below this is field-actionable attention.
const RESTLESS_REPEAT_THRESHOLD = 2; // motion_state 3 repeated 2+ times => Atenção.
const STILL_REPEAT_THRESHOLD = 6; // repeated stillness in recent window => Atenção.
const RECENT_EVENTS_BULK_LIMIT = 5000; // safety cap; avoids per-node queries.
const GPS_CONFIG_STATE = {
  saved: "Guardado",
  pending: "A aguardar sincronização da coleira",
  applied: "Aplicado",
  stale: "Coleira sem dados recentes",
  unknown: "Estado desconhecido",
};

const DERIVED_STATUS = {
  normal: { label: "Normal", severity: "normal", reason: null },
  attention: (reason) => ({ label: "Atenção", severity: "attention", reason }),
  alert: (reason) => ({ label: "Alerta", severity: "alert", reason }),
  offline: (reason) => ({ label: "Offline", severity: "offline", reason }),
};

function asNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asBoolean(value) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value === 1;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["true", "1", "yes"].includes(normalized)) return true;
    if (["false", "0", "no"].includes(normalized)) return false;
  }
  return null;
}

function isValidLatLng(lat, lng) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    !(lat === 0 && lng === 0) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

function eventDataOf(event) {
  return event?.event_data && typeof event.event_data === "object"
    ? event.event_data
    : {};
}

function normalizeLegacyBasePowerPlaceholders(event) {
  if (!event) {
    return event;
  }
  const eventData = eventDataOf(event);

  const hasBaseBattery = Object.prototype.hasOwnProperty.call(
    eventData,
    "base_battery",
  );
  const hasBaseBatteryPercent = Object.prototype.hasOwnProperty.call(
    eventData,
    "base_battery_percent",
  );
  const hasBaseVbus = Object.prototype.hasOwnProperty.call(
    eventData,
    "base_vbus",
  );

  if (!hasBaseBattery || !hasBaseBatteryPercent || !hasBaseVbus) {
    return event;
  }

  const baseBattery = asNumber(eventData.base_battery);
  const baseBatteryPercent = asNumber(eventData.base_battery_percent);
  const baseVbus = asNumber(eventData.base_vbus);

  if (baseBattery !== 0 || baseBatteryPercent !== 0 || baseVbus !== 0) {
    return event;
  }

  return {
    ...event,
    event_data: {
      ...eventData,
      base_battery: null,
      base_battery_percent: null,
      base_vbus: null,
    },
  };
}

function hasExplicitAlert(event) {
  const data = eventDataOf(event);
  const isAlerted = asBoolean(data.isAlerted ?? data.is_alerted);
  if (isAlerted === true) return true;

  const alertType = (data.alertType ?? data.alert_type)
    ?.toString()
    .trim()
    .toLowerCase();
  return Boolean(
    alertType && !["none", "normal", "false", "0"].includes(alertType),
  );
}

function gpsExpected(event) {
  const data = eventDataOf(event);
  const flags = asNumber(data.telemetry_flags ?? data.telemetry_mode);
  return flags !== null && (flags & 1) === 1;
}

function hasValidGps(event) {
  const data = eventDataOf(event);
  return isValidLatLng(asNumber(data.latitude), asNumber(data.longitude));
}

function batteryVoltage(event) {
  const data = eventDataOf(event);
  return asNumber(
    data.node_battery_voltage ?? data.node_battery ?? data.batteryVoltage,
  );
}

function motionState(event) {
  return asNumber(eventDataOf(event).motion_state);
}

function groupEventsByNodeId(events) {
  const grouped = new Map();
  for (const event of events || []) {
    if (!event?.node_id) continue;
    const current = grouped.get(event.node_id) || [];
    current.push(event);
    grouped.set(event.node_id, current);
  }
  return grouped;
}

function deriveNodeStatus(latestEvent, recentEvents) {
  if (!latestEvent) {
    return DERIVED_STATUS.offline("No telemetry received");
  }

  const latestAt = Date.parse(latestEvent.created_at);
  if (
    !Number.isFinite(latestAt) ||
    Date.now() - latestAt >= OFFLINE_THRESHOLD_MS
  ) {
    return DERIVED_STATUS.offline("Latest telemetry is stale");
  }

  if (hasExplicitAlert(latestEvent) || recentEvents.some(hasExplicitAlert)) {
    return DERIVED_STATUS.alert("Explicit alert flag in recent telemetry");
  }

  const voltage = batteryVoltage(latestEvent);
  if (voltage !== null && voltage > 0 && voltage < LOW_BATTERY_VOLTAGE) {
    return DERIVED_STATUS.attention(`Low battery (${voltage.toFixed(2)}V)`);
  }

  if (gpsExpected(latestEvent) && !hasValidGps(latestEvent)) {
    return DERIVED_STATUS.attention("GPS expected but latest fix is invalid");
  }

  const motionStates = recentEvents
    .map(motionState)
    .filter((state) => state !== null);
  const restlessCount = motionStates.filter((state) => state === 3).length;
  if (restlessCount >= RESTLESS_REPEAT_THRESHOLD) {
    return DERIVED_STATUS.attention("Repeated restless/high activity");
  }

  const stillCount = motionStates.filter((state) => state === 0).length;
  if (stillCount >= STILL_REPEAT_THRESHOLD) {
    return DERIVED_STATUS.attention("Repeated stillness in recent window");
  }

  return DERIVED_STATUS.normal;
}

function resolveLastPosition(event) {
  const eventData = event?.event_data || {};
  const lat = Number(eventData.latitude);
  const lng = Number(eventData.longitude);

  if (!isValidLatLng(lat, lng)) {
    return { last_lat: null, last_lng: null };
  }

  return { last_lat: lat, last_lng: lng };
}

function normalizeBaseStatus(row) {
  const statusData = row?.status_data || {};

  return {
    base_id: row.base_id,
    status_type: row.status_type,
    status_data: {
      ...statusData,
      ...(row.battery_mv != null ? { battery_mv: row.battery_mv } : {}),
      ...(row.battery_percent != null
        ? { battery_percent: row.battery_percent }
        : {}),
      backhaul_name:
        statusData.backhaul_name ?? statusData.operator_name ?? null,
      backhaul_signal_percent:
        statusData.backhaul_signal_percent ?? statusData.signal_percent ?? null,
    },
    observed_at: row.observed_at ?? null,
    created_at: row.created_at,
  };
}

function baseStatusOrderingTime(row) {
  const timestamp = row?.observed_at ?? row?.created_at;
  const value = Date.parse(timestamp);
  return Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY;
}

function isNewerBaseStatus(candidate, current) {
  const candidateObserved = Date.parse(candidate?.observed_at);
  const currentObserved = Date.parse(current?.observed_at);
  const candidateHasObserved = Number.isFinite(candidateObserved);
  const currentHasObserved = Number.isFinite(currentObserved);
  if (candidateHasObserved !== currentHasObserved) return candidateHasObserved;
  if (candidateHasObserved && candidateObserved !== currentObserved) {
    return candidateObserved > currentObserved;
  }
  const candidateTime = baseStatusOrderingTime(candidate);
  const currentTime = baseStatusOrderingTime(current);
  return candidateTime > currentTime ||
    (candidateTime === currentTime && String(candidate.id ?? "") > String(current.id ?? ""));
}

export function latestByBaseId(rows) {
  const byBase = new Map();

  for (const row of rows || []) {
    if (!row?.base_id) continue;
    const previous = byBase.get(row.base_id);
    if (!previous || isNewerBaseStatus(row, previous)) {
      byBase.set(row.base_id, row);
    }
  }

  return [...byBase.values()].map(normalizeBaseStatus);
}

async function loadLatestBaseStatuses(db, baseIds) {
  const rows = [];
  const batchSize = 20;
  for (let offset = 0; offset < baseIds.length; offset += batchSize) {
    const batch = baseIds.slice(offset, offset + batchSize);
    const results = await Promise.all(batch.map(async (baseId) => {
      const { data, error } = await db.from("base_status")
        .select("id,base_id,status_type,status_data,observed_at,battery_mv,battery_percent,created_at")
        .eq("base_id", baseId)
        .not("observed_at", "is", null)
        .order("observed_at", { ascending: false, nullsFirst: false })
        .order("id", { ascending: false })
        .limit(1);
      if (error) throw error;
      const observed = Array.isArray(data) ? data[0] : data;
      if (observed) return observed;
      const fallback = await db.from("base_status")
        .select("id,base_id,status_type,status_data,observed_at,battery_mv,battery_percent,created_at")
        .eq("base_id", baseId)
        .is("observed_at", null)
        .order("created_at", { ascending: false, nullsFirst: false })
        .order("id", { ascending: false })
        .limit(1);
      if (fallback.error) throw fallback.error;
      return Array.isArray(fallback.data) ? fallback.data[0] : fallback.data;
    }));
    rows.push(...results.filter(Boolean));
  }
  return rows;
}

function normalizeBehavior(row) {
  if (!row?.behavior_feature_id) return null;

  return {
    animal_id: row.animal_id ?? null,
    node_event_id: row.node_event_id,
    behavior_feature_id: row.behavior_feature_id,
    behavior_created_at: row.behavior_created_at,
    movement_mode: row.movement_mode,
    sample_quality: row.sample_quality,
    sample_count: row.sample_count,
    valid_count: row.valid_count,
    count_mismatch: row.count_mismatch,
    score_min: row.score_min,
    score_max: row.score_max,
    score_avg: row.score_avg,
    score_range: row.score_range,
    score_stddev: row.score_stddev,
    quiet_ratio: row.quiet_ratio,
    active_ratio: row.active_ratio,
    spike_count: row.spike_count,
    inactivity_candidate: row.inactivity_candidate,
    abnormal_activity_candidate: row.abnormal_activity_candidate,
  };
}

function normalizeGpsProfile(value) {
  if (typeof value !== "string") {
    return null;
  }

  const normalized = value.trim().toLowerCase();
  if (["off", "occasional", "balanced", "frequent"].includes(normalized)) {
    return normalized;
  }

  return null;
}

function deriveGpsConfigState(desiredConfig, latestEvent) {
  if (!desiredConfig || typeof desiredConfig !== "object") {
    return null;
  }

  const desiredVersion = asNumber(desiredConfig.gps_config_version);
  const desiredProfile = normalizeGpsProfile(desiredConfig.gps_profile);
  const latestEventData = eventDataOf(latestEvent);
  const appliedVersion = asNumber(
    latestEventData.gps_config_version_applied ??
      latestEventData.gpsConfigVersionApplied,
  );
  const appliedProfile = normalizeGpsProfile(
    latestEventData.gps_profile_applied ?? latestEventData.gpsProfileApplied,
  );

  let state = GPS_CONFIG_STATE.unknown;

  if (desiredVersion === null || !desiredProfile) {
    state = GPS_CONFIG_STATE.unknown;
  } else if (!latestEvent) {
    state = GPS_CONFIG_STATE.saved;
  } else {
    const latestAt = Date.parse(latestEvent.created_at ?? "");
    if (!Number.isFinite(latestAt)) {
      state = GPS_CONFIG_STATE.unknown;
    } else if (Date.now() - latestAt >= OFFLINE_THRESHOLD_MS) {
      state = GPS_CONFIG_STATE.stale;
    } else if (appliedVersion === desiredVersion) {
      state = GPS_CONFIG_STATE.applied;
    } else if (appliedVersion === null || appliedVersion < desiredVersion) {
      state = GPS_CONFIG_STATE.pending;
    } else {
      state = GPS_CONFIG_STATE.unknown;
    }
  }

  return {
    desired_profile: desiredProfile,
    desired_version: desiredVersion,
    applied_profile: appliedProfile,
    applied_version: appliedVersion,
    state,
  };
}

export async function getOverview(
  req,
  res,
  { publicDb = supabase, privilegedDb = null } = {},
) {
    try {
      const protectedDb = privilegedDb ?? getOpastorServiceDb();
      const recentWindowStart = new Date(
        Date.now() - RECENT_BEHAVIOR_WINDOW_MS,
      ).toISOString();

      const [
        nodesResult,
        gpsConfigResult,
        latestEventsResult,
        latestBehaviorResult,
        latestBaselineResult,
        recentEventsResult,
        assignmentsResult,
        farmsBasesResult,
      ] = await Promise.all([
        publicDb
          .from("nodes")
          .select("id,name,tag_id,birth_date,breed,status,created_at")
          .order("created_at", { ascending: true }),
        publicDb
          .from("node_gps_config")
          .select("node_id,gps_profile,gps_config_version,updated_at"),
        publicDb
          .from("latest_node_events")
          .select("id,node_id,base_id,event_type,event_data,created_at,animal_id"),
        publicDb
          .from("latest_node_behavior")
          .select(
            "node_id,node_event_id,behavior_feature_id,behavior_created_at,movement_mode,sample_quality,sample_count,valid_count,count_mismatch,score_min,score_max,score_avg,score_range,score_stddev,quiet_ratio,active_ratio,spike_count,inactivity_candidate,abnormal_activity_candidate,animal_id",
          ),
        protectedDb
          .from("latest_animal_activity_baseline")
          .select("animal_id,farm_id,version,status,assessment,candidate_assessment,consecutive_recovery_windows,metric,current_score_avg,expected_score_avg,deviation_percent,robust_z,duration_minutes,anomaly_since,sample_days,sample_count,confidence,data_quality,time_bucket,timezone,observed_at"),
        publicDb
          .from("node_events")
          .select("node_id,event_data,created_at")
          .gte("created_at", recentWindowStart)
          .order("created_at", { ascending: false })
          .limit(RECENT_EVENTS_BULK_LIMIT),
        protectedDb
          .from("animal_node_assignments")
          .select("animal_id,node_id,farm_id,assigned_at,unassigned_at")
          .is("unassigned_at", null),
        req.authorizedFarmId
          ? protectedDb.from("bases").select("id").eq("farm_id", req.authorizedFarmId)
          : protectedDb.from("bases").select("id"),
      ]);

      if (nodesResult.error) throw nodesResult.error;
      if (gpsConfigResult.error) throw gpsConfigResult.error;
      if (latestEventsResult.error) throw latestEventsResult.error;
      if (latestBehaviorResult.error) throw latestBehaviorResult.error;
      if (latestBaselineResult.error) throw latestBaselineResult.error;
      if (recentEventsResult.error) throw recentEventsResult.error;
      if (assignmentsResult.error) throw assignmentsResult.error;
      if (farmsBasesResult.error) throw farmsBasesResult.error;

      const baseStatusRows = await loadLatestBaseStatuses(
        protectedDb,
        (farmsBasesResult.data || []).map((base) => base.id).filter(Boolean),
      );

      const gpsConfigByNodeId = new Map(
        (gpsConfigResult.data || []).map((row) => [row.node_id, row]),
      );
      const latestByNodeId = new Map(
        (latestEventsResult.data || []).map((event) => [event.node_id, event]),
      );
      const behaviorByNodeId = new Map(
        (latestBehaviorResult.data || []).map((row) => [
          row.node_id,
          normalizeBehavior(row),
        ]),
      );
      const baselineByAnimalId = new Map(
        (latestBaselineResult.data || []).map((row) => [row.animal_id, row]),
      );
      const herdActivity = correlateHerdActivity(latestBaselineResult.data || [], {
        evaluatedAt: new Date(),
      });
      const fieldTransitionByAnimal = await getActiveFieldTransitionsForAnimals({
        animalIds: (assignmentsResult.data || []).map((assignment) => assignment.animal_id),
        observedAt: new Date(),
        db: protectedDb,
      });
      const recentByNodeId = groupEventsByNodeId(recentEventsResult.data);
      const assignmentByNodeId = new Map(
        (assignmentsResult.data || []).map((assignment) => [
          assignment.node_id,
          assignment,
        ]),
      );

      const nodes = (nodesResult.data || []).map((node) => {
        const latestEvent = normalizeLegacyBasePowerPlaceholders(
          latestByNodeId.get(node.id) || null,
        );
        const desiredGpsConfig = gpsConfigByNodeId.get(node.id) || null;
        const gpsConfigState = deriveGpsConfigState(
          desiredGpsConfig,
          latestEvent,
        );
        const { last_lat, last_lng } = resolveLastPosition(latestEvent);
        const assignment = assignmentByNodeId.get(node.id) || null;
        const animalId = assignment?.animal_id ?? latestEvent?.animal_id ?? null;
        const baseline = animalId ? baselineByAnimalId.get(animalId) || null : null;
        const behavior = behaviorByNodeId.get(node.id) || null;

        return {
          // `id` remains the legacy node identifier for existing clients.
          id: node.id,
          node_id: node.id,
          animal_id: animalId,
          farm_id: assignment?.farm_id ?? null,
          assignment: assignment
            ? {
                assigned_at: assignment.assigned_at,
                unassigned_at: assignment.unassigned_at,
              }
            : null,
          name: node.name,
          tag_id: node.tag_id,
          birth_date: node.birth_date,
          breed: node.breed,
          status: node.status,
          created_at: node.created_at,
          latest_event: latestEvent,
          behavior,
          activity_baseline: baseline,
          activity_interpretation: interpretActivity({
            baseline: baseline ? { ...baseline, animal_id: animalId } : null,
            behavior,
            herdContext: herdActivity,
            fieldTransition: animalId ? fieldTransitionByAnimal.get(animalId) ?? null : null,
          }),
          derived_status: deriveNodeStatus(
            latestEvent,
            recentByNodeId.get(node.id) || [],
          ),
          gps_config: gpsConfigState,
          last_lat,
          last_lng,
        };
      });

      const farmNodeIds = new Set((assignmentsResult.data || [])
        .filter((assignment) => assignment.farm_id === req.authorizedFarmId)
        .map((assignment) => assignment.node_id));
      const farmBaseIds = new Set((farmsBasesResult.data || []).map((base) => base.id));
      res.json({
        nodes: req.authorizedFarmId ? nodes.filter((node) => farmNodeIds.has(node.node_id)) : nodes,
        bases: req.authorizedFarmId
          ? latestByBaseId(baseStatusRows).filter((base) => farmBaseIds.has(base.base_id))
          : latestByBaseId(baseStatusRows),
        herd_activity: req.authorizedFarmId ? null : (herdActivity.status === 'active' ? herdActivity : null),
      });
    } catch (err) {
      console.error("[GET] Farm overview failed:", err.message);
      res
        .status(500)
        .json({ error: "Failed to fetch farm overview", details: err.message });
    }
}

const farmService = {
  getOverview,
};

export default farmService;
