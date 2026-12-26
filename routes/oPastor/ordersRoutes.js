// File: routes/ordersRoutes.js
import express from 'express';
import {
  getAllOrders,
  createOrder,
  markOrderComplete,
  markOrdersDeliveredByNode,
} from '../../services/oPastor/ordersService.js';
import { requireBearerToken, requireApiScope, requireDeviceScope, requireDeviceOrderAccess, requireDeviceNodeAccess } from '../../middleware/auth.js';

const router = express.Router();

router.get('/', requireBearerToken, requireDeviceScope, getAllOrders);
router.post('/', requireBearerToken, requireApiScope('orders:write'), createOrder);
router.get('/mark/:id', requireBearerToken, requireDeviceOrderAccess, (req, res) => res.status(405).set('Allow', 'POST').json({ error: 'method_not_allowed' }));
router.post('/mark/:id', requireBearerToken, requireDeviceOrderAccess, markOrderComplete);
router.get('/mark-delivered/:odeId', requireBearerToken, requireDeviceNodeAccess, (req, res) => res.status(405).set('Allow', 'POST').json({ error: 'method_not_allowed' }));
router.post('/mark-delivered/:odeId', requireBearerToken, requireDeviceNodeAccess, async (req, res) => {
  try {
    const result = await markOrdersDeliveredByNode(req.params.odeId);
    res.json(result); // always 200
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


export default router;
