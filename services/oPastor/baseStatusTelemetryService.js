import { createHash } from "node:crypto";

const BASE_STATUS_COLUMNS =
  "id,base_id,status_type,status_data,producer_namespace,event_key,payload_digest,observed_at,battery_mv,battery_percent,created_at";
const EVENT_FIELDS = [
  "producer_namespace",
  "event_key",
  "payload_digest",
  "observed_at",
  "battery_mv",
];

async function defaultGetDb() {
  const { getOpastorServiceDb } = await import("../../config/supabase.js");
  return getOpastorServiceDb();
}

function optionalText(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value).sort().map((key) => [key, stableValue(value[key])]),
    );
  }
  return value;
}

export function canonicalBaseStatusEvent({
  base_id,
  observed_at,
  battery_mv,
  battery_percent = null,
}) {
  const baseId = optionalText(base_id);
  if (!baseId) throw new Error("missing base_id");
  if (
    typeof observed_at !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(observed_at)
  ) {
    throw new Error("observed_at must be canonical UTC RFC3339 with milliseconds");
  }
  const parsedAt = new Date(observed_at);
  if (!Number.isFinite(parsedAt.getTime()) || parsedAt.toISOString() !== observed_at) {
    throw new Error("invalid observed_at");
  }
  if (!Number.isInteger(battery_mv) || battery_mv < 0 || battery_mv > 10000) {
    throw new Error("battery_mv must be an integer from 0 to 10000");
  }
  if (
    battery_percent !== null &&
    (!Number.isInteger(battery_percent) || battery_percent < 0 || battery_percent > 100)
  ) {
    throw new Error("battery_percent must be null or an integer from 0 to 100");
  }

  // Firmware contract: UTF-8 JSON, no whitespace, keys sorted lexicographically,
  // percent always present (null when omitted), then SHA-256 over these exact bytes.
  return JSON.stringify(
    stableValue({
      base_id: baseId,
      observed_at,
      battery_mv,
      battery_percent,
    }),
  );
}

export function baseStatusDigest(event) {
  return `sha256:${createHash("sha256")
    .update(canonicalBaseStatusEvent(event), "utf8")
    .digest("hex")}`;
}

function isIdentifiedRequest(payload) {
  return EVENT_FIELDS.some((field) => Object.hasOwn(payload, field));
}

function validateIdentifiedRequest(payload) {
  for (const field of EVENT_FIELDS) {
    if (!Object.hasOwn(payload, field) || payload[field] == null) {
      throw new Error(`missing ${field}`);
    }
  }
  const producerNamespace = optionalText(payload.producer_namespace);
  const eventKey = optionalText(payload.event_key);
  if (!producerNamespace) throw new Error("missing producer_namespace");
  if (!eventKey) throw new Error("missing event_key");
  if (
    typeof payload.payload_digest !== "string" ||
    !/^sha256:[0-9a-f]{64}$/.test(payload.payload_digest)
  ) {
    throw new Error("invalid payload_digest");
  }
  const event = {
    base_id: payload.base_id,
    observed_at: payload.observed_at,
    battery_mv: payload.battery_mv,
    battery_percent: payload.battery_percent ?? null,
  };
  if (baseStatusDigest(event) !== payload.payload_digest) {
    throw new Error("payload_digest mismatch");
  }
  return { producerNamespace, eventKey, event };
}

function legacyStatusData(payload) {
  return {
    battery_voltage: payload.battery_voltage ?? null,
    battery_percent: payload.battery_percent ?? null,
    vbus_voltage: payload.vbus_voltage ?? null,
    external_power_present: payload.external_power_present ?? null,
    backhaul: optionalText(payload.backhaul),
    backhaul_name: optionalText(payload.backhaul_name ?? payload.operator_name),
    backhaul_signal_percent:
      payload.backhaul_signal_percent ?? payload.signal_percent ?? null,
    lte_signal_quality: payload.lte_signal_quality ?? null,
  };
}

function baseStatusEventRow(identity) {
  const { event, producerNamespace, eventKey } = identity;
  const statusData = {
    battery_voltage: event.battery_mv / 1000,
    battery_mv: event.battery_mv,
    battery_percent: event.battery_percent,
    vbus_voltage: null,
    external_power_present: null,
    backhaul: null,
    backhaul_name: null,
    backhaul_signal_percent: null,
    lte_signal_quality: null,
  };
  return {
    base_id: event.base_id,
    status_type: "STATUS",
    status_data: statusData,
    producer_namespace: producerNamespace,
    event_key: eventKey,
    payload_digest: baseStatusDigest(event),
    observed_at: event.observed_at,
    battery_mv: event.battery_mv,
    battery_percent: event.battery_percent,
  };
}

function eventReceipt(status, row) {
  const observedAt = new Date(row.observed_at).toISOString();
  return {
    protocol_version: 1,
    event_key: row.event_key,
    payload_digest: row.payload_digest,
    storage: { status, event_id: row.id },
    analysis: { status: "complete" },
    retryable: false,
    observed_at: observedAt,
    created_at: row.created_at,
  };
}

function jsonCursor(row) {
  return Buffer.from(
    JSON.stringify({ observed_at: new Date(row.observed_at).toISOString(), id: row.id }),
    "utf8",
  ).toString("base64url");
}

function parseCursor(cursor) {
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    const id = String(value?.id ?? "");
    const observedAt = String(value?.observed_at ?? "");
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(observedAt) ||
      new Date(observedAt).toISOString() !== observedAt
    ) return null;
    return { id, observedAt };
  } catch {
    return null;
  }
}

async function authorizeBase(db, tokenId, baseId) {
  if (!tokenId || !baseId) return false;
  const { data, error } = await db
    .from("api_token_base_access")
    .select("base_id")
    .eq("api_token_id", tokenId)
    .eq("base_id", baseId)
    .maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

export function createBaseStatusTelemetryHandlers({
  getDb = defaultGetDb,
  isBaseAuthorized = authorizeBase,
} = {}) {
  async function postBaseStatus(req, res) {
    const payload = req.body && typeof req.body === "object" ? req.body : {};
    const baseId = optionalText(payload.base_id);
    if (!baseId) return res.status(400).json({ error: "missing base_id" });

    let identity = null;
    if (isIdentifiedRequest(payload)) {
      try {
        identity = validateIdentifiedRequest(payload);
      } catch (error) {
        return res.status(400).json({ error: error.message });
      }
      if (identity.event.base_id !== baseId) {
        return res.status(400).json({ error: "invalid base_id" });
      }
    }

    let db;
    try {
      db = await getDb();
      if (!(await isBaseAuthorized(db, req.tokenInfo?.id, baseId))) {
        return res.status(403).json({ error: "base_access_denied" });
      }
    } catch (error) {
      console.error("[base-status] authorization lookup failed:", error?.message || error);
      return res.status(503).json({ error: "base_authorization_unavailable", retryable: true });
    }

    if (!identity) {
      const row = {
        base_id: baseId,
        status_type: optionalText(payload.status_type) || "STATUS",
        status_data: legacyStatusData(payload),
      };
      try {
        const { error } = await db.from("base_status").insert([row]);
        if (error) throw error;
        return res.status(201).json({ ok: true });
      } catch (error) {
        console.error("[base-status] legacy persistence failed:", error?.message || error);
        return res.status(500).json({ error: "base_status_storage_failed" });
      }
    }

    const row = baseStatusEventRow(identity);
    try {
      const { data, error } = await db
        .from("base_status")
        .upsert([row], {
          onConflict: "base_id,producer_namespace,event_key",
          ignoreDuplicates: true,
        })
        .select(BASE_STATUS_COLUMNS)
        .maybeSingle();
      if (error) throw error;
      if (data) return res.status(201).json(eventReceipt("stored", data));

      const replayResult = await db
        .from("base_status")
        .select(BASE_STATUS_COLUMNS)
        .eq("base_id", baseId)
        .eq("producer_namespace", identity.producerNamespace)
        .eq("event_key", identity.eventKey)
        .maybeSingle();
      if (replayResult.error) throw replayResult.error;
      const prior = replayResult.data;
      if (!prior) throw new Error("upsert conflict row unavailable");

      if (prior.payload_digest !== payload.payload_digest) {
        return res.status(409).json({
          protocol_version: 1,
          event_key: identity.eventKey,
          error: "event_key_conflict",
        });
      }
      return res.status(200).json(eventReceipt("already_stored", prior));
    } catch (error) {
      console.error("[base-status] event persistence failed:", error?.message || error);
      return res.status(503).json({
        protocol_version: 1,
        event_key: identity.eventKey,
        error: "raw_storage_unavailable",
        retryable: true,
      });
    }
  }

  async function getLatestBaseStatus(req, res) {
    const baseId = optionalText(req.params.baseId);
    if (!baseId) return res.status(400).json({ error: "missing base_id" });
    let db;
    try {
      db = await getDb();
      if (!(await isBaseAuthorized(db, req.tokenInfo?.id, baseId))) {
        return res.status(403).json({ error: "base_access_denied" });
      }
      const { data, error } = await db
        .from("base_status")
        .select(BASE_STATUS_COLUMNS)
        .eq("base_id", baseId)
        .not("observed_at", "is", null)
        .order("observed_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return res.status(200).json({ data: data ?? null });
    } catch (error) {
      console.error("[base-status] latest lookup failed:", error?.message || error);
      return res.status(503).json({ error: "base_status_unavailable", retryable: true });
    }
  }

  async function getBaseStatusHistory(req, res) {
    const baseId = optionalText(req.params.baseId);
    if (!baseId) return res.status(400).json({ error: "missing base_id" });
    const requestedLimit = Number(req.query.limit ?? 50);
    if (!Number.isInteger(requestedLimit) || requestedLimit < 1) {
      return res.status(400).json({ error: "limit must be an integer from 1 to 100" });
    }
    const limit = Math.min(requestedLimit, 100);
    let cursor = null;
    if (req.query.cursor != null) {
      cursor = parseCursor(String(req.query.cursor));
      if (!cursor) return res.status(400).json({ error: "invalid cursor" });
    }

    try {
      const db = await getDb();
      if (!(await isBaseAuthorized(db, req.tokenInfo?.id, baseId))) {
        return res.status(403).json({ error: "base_access_denied" });
      }
      let query = db
        .from("base_status")
        .select(BASE_STATUS_COLUMNS)
        .eq("base_id", baseId)
        .not("observed_at", "is", null);
      if (cursor) {
        query = query.or(
          `observed_at.lt.${cursor.observedAt},and(observed_at.eq.${cursor.observedAt},id.lt.${cursor.id})`,
        );
      }
      const { data, error } = await query
        .order("observed_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(limit + 1);
      if (error) throw error;
      const rows = data ?? [];
      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      return res.status(200).json({
        data: page,
        next_cursor: hasMore && page.length ? jsonCursor(page[page.length - 1]) : null,
        limit,
      });
    } catch (error) {
      console.error("[base-status] history lookup failed:", error?.message || error);
      return res.status(503).json({ error: "base_status_unavailable", retryable: true });
    }
  }

  return { postBaseStatus, getLatestBaseStatus, getBaseStatusHistory };
}

const defaultHandlers = createBaseStatusTelemetryHandlers();
export const postBaseStatus = defaultHandlers.postBaseStatus;
export const getLatestBaseStatus = defaultHandlers.getLatestBaseStatus;
export const getBaseStatusHistory = defaultHandlers.getBaseStatusHistory;
