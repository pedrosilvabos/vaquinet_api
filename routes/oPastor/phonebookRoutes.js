// File: routes/phonebookRoutes.js
import express from 'express';
import {
  getAllContacts,
  addContact,
  deleteContactById,
} from '../../services/oPastor/phonebookService.js';
import { requireBearerToken, requireApiScope, requireDeviceScope } from '../../middleware/auth.js';

const router = express.Router();

// list all contacts
router.get('/', requireBearerToken, requireDeviceScope, getAllContacts);

// add new contact
router.post('/', requireBearerToken, requireApiScope('phonebook:write'), addContact);

// delete by id (optional)
router.delete('/:id', requireBearerToken, requireApiScope('phonebook:write'), deleteContactById);

export default router;
