// routes/oPastor/index.js
import express from 'express';
import nodeRoutes from './nodeRoutes.js';
import baseRoutes from './baseRoutes.js';
import alertRoutes from './alertRoutes.js';
import ordersRoutes from './ordersRoutes.js';
import fenceRoutes from './fenceRoutes.js';
import configRoutes from './configRoutes.js';
import phonebookRoutes from './phonebookRoutes.js';
import calibrationRoutes from './calibrationRoutes.js';
import collarRegistryRoutes from './collarRegistryRoutes.js';
import animalRoutes from './animalRoutes.js';
import fieldTransitionRoutes from './fieldTransitionRoutes.js';
import timeRoutes from './timeRoutes.js';

const router = express.Router();

// Everything here will live under /opastor/...
router.use('/nodes', nodeRoutes);
router.use('/bases', baseRoutes);
router.use('/alerts', alertRoutes);
router.use('/orders', ordersRoutes);
router.use('/fences', fenceRoutes);
router.use('/config', configRoutes);
router.use('/phonebook', phonebookRoutes);
router.use('/calibration', calibrationRoutes);
router.use('/bases', collarRegistryRoutes);
router.use('/animals', animalRoutes);
router.use('/farms', fieldTransitionRoutes);
router.use(timeRoutes);

export default router;
