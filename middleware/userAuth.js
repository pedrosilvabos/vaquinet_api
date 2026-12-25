import { opastorDb, getOpastorServiceDb } from '../config/supabase.js';

function bearerFrom(req) {
  const value = req.headers.authorization;
  if (typeof value !== 'string' || !value.startsWith('Bearer ')) return null;
  const token = value.slice(7).trim();
  return token || null;
}

export function createRequireUserSession({ authClient = opastorDb } = {}) {
  return async function requireUserSession(req, res, next) {
    const token = bearerFrom(req);
    if (!token) return res.status(401).json({ error: 'missing_user_session' });
    try {
      const { data, error } = await authClient.auth.getUser(token);
      if (error || !data?.user?.id) {
        return res.status(401).json({ error: 'invalid_user_session' });
      }
      req.user = { id: data.user.id };
      return next();
    } catch {
      return res.status(401).json({ error: 'invalid_user_session' });
    }
  };
}

export function createRequireFarmMembership({ getDb = getOpastorServiceDb } = {}) {
  return async function requireFarmMembership(req, res, next) {
    const farmId = req.params.farmId ?? req.query.farm_id;
    if (typeof farmId !== 'string' || !farmId) {
      return res.status(400).json({ error: 'farm_id_required' });
    }
    try {
      const { data, error } = await getDb()
        .from('farm_memberships')
        .select('farm_id')
        .eq('user_id', req.user.id)
        .eq('farm_id', farmId)
        .maybeSingle();
      if (error) throw error;
      if (!data) return res.status(403).json({ error: 'farm_access_denied' });
      req.authorizedFarmId = data.farm_id;
      return next();
    } catch {
      return res.status(503).json({ error: 'farm_authorization_unavailable' });
    }
  };
}

export function createRequireBaseFarmMembership({ getDb = getOpastorServiceDb } = {}) {
  return async function requireBaseFarmMembership(req, res, next) {
    try {
      const db = getDb();
      const { data: base, error: baseError } = await db
        .from('bases').select('farm_id').eq('id', req.params.baseId).maybeSingle();
      if (baseError) throw baseError;
      if (!base?.farm_id) return res.status(404).json({ error: 'base_not_found' });
      const { data: membership, error } = await db
        .from('farm_memberships').select('farm_id')
        .eq('user_id', req.user.id).eq('farm_id', base.farm_id).maybeSingle();
      if (error) throw error;
      if (!membership) return res.status(403).json({ error: 'farm_access_denied' });
      req.authorizedFarmId = membership.farm_id;
      return next();
    } catch {
      return res.status(503).json({ error: 'farm_authorization_unavailable' });
    }
  };
}

export const requireUserSession = createRequireUserSession();
export const requireFarmMembership = createRequireFarmMembership();
export const requireBaseFarmMembership = createRequireBaseFarmMembership();
