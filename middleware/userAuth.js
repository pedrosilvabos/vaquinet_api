import { opastorDb, getOpastorServiceDb } from '../config/supabase.js';

const USER_SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

function bearerFrom(req) {
  const value = req.headers.authorization;
  if (typeof value !== 'string' || !value.startsWith('Bearer ')) return null;
  const token = value.slice(7).trim();
  return token || null;
}

function verifiedAuthTime(token) {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return Number.isInteger(claims.auth_time) ? claims.auth_time : null;
  } catch {
    return null;
  }
}

export function createRequireUserSession({
  authClient = opastorDb,
  now = () => Date.now(),
  maxAgeSeconds = USER_SESSION_MAX_AGE_SECONDS,
} = {}) {
  return async function requireUserSession(req, res, next) {
    const token = bearerFrom(req);
    if (!token) return res.status(401).json({ error: 'missing_user_session' });
    try {
      const { data, error } = await authClient.auth.getUser(token);
      if (error || !data?.user?.id) {
        return res.status(401).json({ error: 'invalid_user_session' });
      }
      // getUser() verifies the JWT with Supabase; only then use its auth_time
      // claim when the issuer provides it. Supabase's documented required JWT
      // claims do not include auth_time, so its absence is not evidence that a
      // verified session is expired. The app separately enforces its fixed
      // 30-day remembered-session deadline; server-side time-boxing requires
      // Supabase Auth session configuration or a trusted session-age source.
      const authTime = verifiedAuthTime(token);
      if (authTime != null) {
        const ageSeconds = now() / 1000 - authTime;
        if (ageSeconds < 0 || ageSeconds >= maxAgeSeconds) {
          return res.status(401).json({ error: 'user_session_expired' });
        }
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
    const farmId = req.params.farmId ?? req.query.farm_id ?? req.body?.farm_id;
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

export function createRequireFarmAdmin({ getDb = getOpastorServiceDb } = {}) {
  return async function requireFarmAdmin(req, res, next) {
    const farmId = req.authorizedFarmId ?? req.params.farmId;
    if (!req.user?.id || typeof farmId !== 'string' || !farmId) {
      return res.status(403).json({ error: 'farm_admin_required' });
    }
    try {
      const { data, error } = await getDb()
        .from('farm_memberships')
        .select('role')
        .eq('user_id', req.user.id)
        .eq('farm_id', farmId)
        .maybeSingle();
      if (error) throw error;
      if (data?.role !== 'farm_admin') {
        return res.status(403).json({ error: 'farm_admin_required' });
      }
      return next();
    } catch {
      return res.status(503).json({ error: 'farm_authorization_unavailable' });
    }
  };
}

export function createRequireFenceFarmMembership({ getDb = getOpastorServiceDb } = {}) {
  return async function requireFenceFarmMembership(req, res, next) {
    try {
      const { data: fence, error: fenceError } = await getDb()
        .from('fences').select('farm_id').eq('id', req.params.id).maybeSingle();
      if (fenceError) throw fenceError;
      if (!fence?.farm_id) return res.status(404).json({ error: 'fence_not_found' });
      if (req.params.farmId && req.params.farmId !== fence.farm_id) {
        return res.status(404).json({ error: 'fence_not_found' });
      }
      if (req.body?.farm_id && req.body.farm_id !== fence.farm_id) {
        return res.status(403).json({ error: 'farm_transfer_not_authorized' });
      }
      const { data: membership, error } = await getDb()
        .from('farm_memberships').select('farm_id')
        .eq('user_id', req.user.id).eq('farm_id', fence.farm_id).maybeSingle();
      if (error) throw error;
      if (!membership) return res.status(403).json({ error: 'farm_access_denied' });
      req.authorizedFarmId = membership.farm_id;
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

export function createRequireAnimalFarmMembership({ getDb = getOpastorServiceDb } = {}) {
  return async function requireAnimalFarmMembership(req, res, next) {
    const nodeId = req.params.nodeId ?? req.params.id;
    if (typeof nodeId !== 'string' || !nodeId.trim()) {
      return res.status(400).json({ error: 'animal_id_required' });
    }

    try {
      const db = getDb();
      const { data: assignment, error: assignmentError } = await db
        .from('animal_node_assignments')
        .select('animal_id,node_id,farm_id')
        .eq('node_id', nodeId)
        .is('unassigned_at', null)
        .maybeSingle();
      if (assignmentError) throw assignmentError;
      if (!assignment?.farm_id) {
        return res.status(404).json({ error: 'animal_not_found' });
      }

      const { data: membership, error: membershipError } = await db
        .from('farm_memberships')
        .select('farm_id')
        .eq('user_id', req.user.id)
        .eq('farm_id', assignment.farm_id)
        .maybeSingle();
      if (membershipError) throw membershipError;
      if (!membership) return res.status(403).json({ error: 'farm_access_denied' });

      req.authorizedFarmId = membership.farm_id;
      req.authorizedAnimalId = assignment.animal_id;
      req.authorizedNodeId = assignment.node_id;
      return next();
    } catch {
      return res.status(503).json({ error: 'animal_authorization_unavailable' });
    }
  };
}

export const requireUserSession = createRequireUserSession();
export const requireFarmMembership = createRequireFarmMembership();
export const requireFarmAdmin = createRequireFarmAdmin();
export const requireBaseFarmMembership = createRequireBaseFarmMembership();
export const requireAnimalFarmMembership = createRequireAnimalFarmMembership();
export const requireFenceFarmMembership = createRequireFenceFarmMembership();
