export const MAX_BASE_RECEIVED_FUTURE_SKEW_MS = 5 * 60 * 1000;

const RFC3339_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

export function extractBaseReceivedAt(eventData, nowMs = Date.now()) {
  if (!eventData || typeof eventData !== 'object' || Array.isArray(eventData)) {
    return { ok: false, error: 'invalid event_data for base_received_at' };
  }
  if (!Object.prototype.hasOwnProperty.call(eventData, 'base_received_at')) {
    return { ok: true, state: 'legacy', value: null, eventData };
  }

  const value = eventData.base_received_at;
  if (value === null) {
    const storedEventData = { ...eventData };
    delete storedEventData.base_received_at;
    return { ok: true, state: 'unavailable', value: null, eventData: storedEventData };
  }
  if (typeof value !== 'string' || !RFC3339_TIMESTAMP.test(value)) {
    return { ok: false, error: 'invalid base_received_at timestamp' };
  }
  const epochMs = Date.parse(value);
  if (!Number.isFinite(epochMs)) {
    return { ok: false, error: 'invalid base_received_at timestamp' };
  }
  if (epochMs > nowMs + MAX_BASE_RECEIVED_FUTURE_SKEW_MS) {
    return { ok: false, error: 'base_received_at is implausibly far in the future' };
  }

  const storedEventData = { ...eventData };
  delete storedEventData.base_received_at;
  return {
    ok: true,
    state: 'recorded',
    value: new Date(epochMs).toISOString(),
    eventData: storedEventData,
  };
}
