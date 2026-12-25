import { getOpastorServiceDb } from '../../config/supabase.js';

const COLUMNS = 'id,base_id,status_type,status_data,observed_at,battery_mv,battery_percent,created_at';

function parseCursor(value) {
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (!parsed?.observed_at || !/^[0-9a-f-]{36}$/i.test(parsed.id)) return null;
    const date = new Date(parsed.observed_at);
    if (!Number.isFinite(date.getTime()) || date.toISOString() !== parsed.observed_at) return null;
    return parsed;
  } catch { return null; }
}

function cursorFor(row) {
  return Buffer.from(JSON.stringify({ observed_at: new Date(row.observed_at).toISOString(), id: row.id })).toString('base64url');
}

export function createUserBaseStatusHandlers({ getDb = getOpastorServiceDb } = {}) {
  async function getUserLatestBaseStatus(req, res) {
    try {
      const { data, error } = await getDb().from('base_status').select(COLUMNS)
        .eq('base_id', req.params.baseId).not('observed_at', 'is', null)
        .order('observed_at', { ascending: false }).order('id', { ascending: false })
        .limit(1).maybeSingle();
      if (error) throw error;
      return res.status(200).json({ data: data ?? null });
    } catch {
      return res.status(503).json({ error: 'base_status_unavailable', retryable: true });
    }
  }

  async function getUserBaseStatusHistory(req, res) {
    const requestedLimit = Number(req.query.limit ?? 50);
    if (!Number.isInteger(requestedLimit) || requestedLimit < 1) {
      return res.status(400).json({ error: 'limit must be an integer from 1 to 100' });
    }
    const limit = Math.min(requestedLimit, 100);
    const cursor = req.query.cursor == null ? null : parseCursor(String(req.query.cursor));
    if (req.query.cursor != null && !cursor) return res.status(400).json({ error: 'invalid cursor' });
    try {
      let query = getDb().from('base_status').select(COLUMNS)
        .eq('base_id', req.params.baseId).not('observed_at', 'is', null);
      if (cursor) query = query.or(`observed_at.lt.${cursor.observed_at},and(observed_at.eq.${cursor.observed_at},id.lt.${cursor.id})`);
      const { data, error } = await query.order('observed_at', { ascending: false })
        .order('id', { ascending: false }).limit(limit + 1);
      if (error) throw error;
      const rows = data ?? [];
      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      return res.status(200).json({ data: page, next_cursor: hasMore ? cursorFor(page.at(-1)) : null, limit });
    } catch {
      return res.status(503).json({ error: 'base_status_unavailable', retryable: true });
    }
  }
  return { getUserLatestBaseStatus, getUserBaseStatusHistory };
}

const handlers = createUserBaseStatusHandlers();
export const getUserLatestBaseStatus = handlers.getUserLatestBaseStatus;
export const getUserBaseStatusHistory = handlers.getUserBaseStatusHistory;
