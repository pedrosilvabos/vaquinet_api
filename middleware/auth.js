// middleware/auth.js
import { getOpastorServiceDb } from '../config/supabase.js';

export async function requireBearerToken(req, res, next) {
  const auth = req.headers.authorization;

  if (!auth || !auth.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing Bearer token' });
  }

  const token = auth.split(' ')[1];

  const { data, error } = await getOpastorServiceDb()
    .from('api_tokens')
    .select('id, is_active, expires_at')
    .eq('token', token)
    .single();

  if (error || !data) {
    return res.status(403).json({ error: 'Invalid token' });
  }

  if (!data.is_active) {
    return res.status(403).json({ error: 'Token disabled' });
  }

  if (data.expires_at && new Date(data.expires_at) < new Date()) {
    return res.status(403).json({ error: 'Token expired' });
  }

  req.tokenInfo = data;
  next();
}

export function createRequireApiScope({ getDb = getOpastorServiceDb } = {}) {
  return (scope) => async function requireApiScope(req, res, next) {
    if (!req.tokenInfo?.id) return res.status(401).json({ error: 'api_token_required' });
    try {
      const { data, error } = await getDb()
        .from('api_token_scopes')
        .select('scope')
        .eq('api_token_id', req.tokenInfo.id)
        .eq('scope', scope)
        .maybeSingle();
      if (error) throw error;
      if (!data) return res.status(403).json({ error: 'operation_not_authorized' });
      req.authorizedApiScope = scope;
      return next();
    } catch {
      return res.status(503).json({ error: 'api_scope_authorization_unavailable' });
    }
  };
}

export function createRequireDeviceBaseAccess({ getDb = getOpastorServiceDb } = {}) {
  return async function requireDeviceBaseAccess(req, res, next) {
    if (!req.tokenInfo?.id) return res.status(401).json({ error: 'api_token_required' });
    const requestedBase = req.params?.baseId ?? req.body?.base_id ?? req.query?.base_id;
    if (typeof requestedBase !== 'string' || !requestedBase.trim()) {
      return res.status(400).json({ error: 'base_id_required' });
    }
    try {
      const { data, error } = await getDb()
        .from('api_token_base_access')
        .select('base_id')
        .eq('api_token_id', req.tokenInfo.id)
        .eq('base_id', requestedBase.trim())
        .maybeSingle();
      if (error) throw error;
      if (!data) return res.status(403).json({ error: 'base_access_denied' });
      req.authorizedBaseId = data.base_id;
      return next();
    } catch {
      return res.status(503).json({ error: 'base_authorization_unavailable' });
    }
  };
}

export function createRequireDeviceNodeAccess({ getDb = getOpastorServiceDb } = {}) {
  return async function requireDeviceNodeAccess(req, res, next) {
    if (!req.tokenInfo?.id) return res.status(401).json({ error: 'api_token_required' });
    const nodeId = req.params?.id ?? req.params?.odeId ?? req.query?.animalId;
    if (typeof nodeId !== 'string' || !nodeId.trim()) {
      return res.status(400).json({ error: 'animal_id_required' });
    }
    try {
      const db = getDb();
      const { data: grants, error: grantsError } = await db
        .from('api_token_base_access').select('base_id').eq('api_token_id', req.tokenInfo.id);
      if (grantsError) throw grantsError;
      const baseIds = (grants ?? []).map((row) => row.base_id).filter(Boolean);
      if (!baseIds.length) return res.status(403).json({ error: 'device_scope_required' });
      const { data: assignments, error } = await db
        .from('base_collar_registry').select('base_id')
        .eq('cow_id', nodeId.trim()).eq('active', true).in('base_id', baseIds).limit(1);
      if (error) throw error;
      if (!assignments?.length) return res.status(403).json({ error: 'device_resource_denied' });
      req.authorizedBaseId = assignments[0].base_id;
      return next();
    } catch {
      return res.status(503).json({ error: 'device_authorization_unavailable' });
    }
  };
}

export function createRequireDeviceOrderAccess({ getDb = getOpastorServiceDb } = {}) {
  return async function requireDeviceOrderAccess(req, res, next) {
    if (!req.tokenInfo?.id) return res.status(401).json({ error: 'api_token_required' });
    try {
      const db = getDb();
      const { data: order, error: orderError } = await db.from('orders')
        .select('id,payload').eq('id', req.params.id).maybeSingle();
      if (orderError) throw orderError;
      if (!order) return res.status(404).json({ error: 'order_not_found' });
      const baseId = order.payload?.base_id;
      let permitted = false;
      const { data: grants, error: grantError } = await db.from('api_token_base_access')
        .select('base_id').eq('api_token_id', req.tokenInfo.id);
      if (grantError) throw grantError;
      const baseIds = (grants ?? []).map((row) => row.base_id).filter(Boolean);
      if (baseId && baseIds.includes(baseId)) permitted = true;
      if (!permitted && order.payload?.node_id && baseIds.length) {
        const { data: assigned, error } = await db.from('base_collar_registry')
          .select('base_id').eq('cow_id', order.payload.node_id).eq('active', true)
          .in('base_id', baseIds).limit(1);
        if (error) throw error;
        permitted = Boolean(assigned?.length);
      }
      if (!permitted) return res.status(403).json({ error: 'device_resource_denied' });
      return next();
    } catch {
      return res.status(503).json({ error: 'device_authorization_unavailable' });
    }
  };
}

export function createRequireDeviceAlertAccess({ getDb = getOpastorServiceDb } = {}) {
  return async function requireDeviceAlertAccess(req, res, next) {
    if (!req.tokenInfo?.id) return res.status(401).json({ error: 'api_token_required' });
    try {
      const db = getDb();
      const { data: alert, error: alertError } = await db.from('alerts')
        .select('id,base_id,cow_id').eq('id', req.params.id).maybeSingle();
      if (alertError) throw alertError;
      if (!alert) return res.status(404).json({ error: 'alert_not_found' });
      const { data: grants, error: grantError } = await db.from('api_token_base_access')
        .select('base_id').eq('api_token_id', req.tokenInfo.id);
      if (grantError) throw grantError;
      const baseIds = (grants ?? []).map((row) => row.base_id).filter(Boolean);
      let permitted = Boolean(alert.base_id && baseIds.includes(alert.base_id));
      if (!permitted && alert.cow_id && baseIds.length) {
        const { data: assigned, error } = await db.from('base_collar_registry')
          .select('base_id').eq('cow_id', alert.cow_id).eq('active', true)
          .in('base_id', baseIds).limit(1);
        if (error) throw error;
        permitted = Boolean(assigned?.length);
      }
      if (!permitted) return res.status(403).json({ error: 'device_resource_denied' });
      return next();
    } catch {
      return res.status(503).json({ error: 'device_authorization_unavailable' });
    }
  };
}

export function createRequireDeviceScope({ getDb = getOpastorServiceDb } = {}) {
  return async function requireDeviceScope(req, res, next) {
    if (!req.tokenInfo?.id) return res.status(401).json({ error: 'api_token_required' });
    try {
      const { data, error } = await getDb()
        .from('api_token_base_access').select('base_id').eq('api_token_id', req.tokenInfo.id);
      if (error) throw error;
      const baseIds = (data ?? []).map((row) => row.base_id).filter(Boolean);
      if (!baseIds.length) return res.status(403).json({ error: 'device_scope_required' });
      req.authorizedBaseIds = baseIds;
      return next();
    } catch {
      return res.status(503).json({ error: 'device_authorization_unavailable' });
    }
  };
}

export function createRequireDeviceTelemetryAccess({ getDb = getOpastorServiceDb } = {}) {
  return async function requireDeviceTelemetryAccess(req, res, next) {
    if (!req.tokenInfo?.id) return res.status(401).json({ error: 'api_token_required' });
    const items = req.path.endsWith('/v1')
      ? [req.body?.event]
      : (Array.isArray(req.body?.data) ? req.body.data : req.body?.events);
    if (!Array.isArray(items) || !items.length) {
      return res.status(400).json({ error: 'telemetry_base_scope_required' });
    }
    if (items.some((item) => typeof item?.base_id !== 'string' || !item.base_id.trim())) {
      return res.status(400).json({ error: 'telemetry_base_id_required' });
    }
    const baseIds = [...new Set(items.map((item) => item.base_id.trim()))];
    try {
      const { data, error } = await getDb()
        .from('api_token_base_access').select('base_id')
        .eq('api_token_id', req.tokenInfo.id).in('base_id', baseIds);
      if (error) throw error;
      const permitted = new Set((data ?? []).map((row) => row.base_id));
      if (baseIds.some((baseId) => !permitted.has(baseId))) {
        return res.status(403).json({ error: 'base_access_denied' });
      }
      req.authorizedBaseIds = baseIds;
      return next();
    } catch {
      return res.status(503).json({ error: 'device_authorization_unavailable' });
    }
  };
}

export const requireApiScope = createRequireApiScope();
export const requireDeviceBaseAccess = createRequireDeviceBaseAccess();
export const requireDeviceNodeAccess = createRequireDeviceNodeAccess();
export const requireDeviceScope = createRequireDeviceScope();
export const requireDeviceTelemetryAccess = createRequireDeviceTelemetryAccess();
export const requireDeviceOrderAccess = createRequireDeviceOrderAccess();
export const requireDeviceAlertAccess = createRequireDeviceAlertAccess();
