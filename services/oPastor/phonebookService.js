// File: services/phonebookService.js
import { opastorDb as supabase } from '../../config/supabase.js';
export async function getAllContacts(req, res) {
  try {
    const baseIds = req.authorizedBaseIds ?? [];
    if (!baseIds.length) return res.json([]);
    const { data: assignments, error: assignmentError } = await supabase
      .from('base_phonebook_access')
      .select('phonebook_id')
      .in('base_id', baseIds);
    if (assignmentError) throw assignmentError;
    const contactIds = (assignments ?? []).map((row) => row.phonebook_id).filter(Number.isInteger);
    if (!contactIds.length) return res.json([]);
    const { data, error } = await supabase.from('phonebook').select('*')
      .in('id', contactIds).order('id');
    if (error) throw error;
    return res.json(data ?? []);
  } catch (error) {
    return res.status(503).json({ error: 'phonebook_authorization_unavailable' });
  }
}

export async function addContact(req, res) {
  const { name, contact } = req.body;
  if (!name || !contact)
    return res.status(400).json({ error: 'name and contact required' });

  const { data, error } = await supabase
    .from('phonebook')
    .insert([{ name, contact }])
    .select('*')
    .single();

  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
}

export async function deleteContactById(req, res) {
  const { id } = req.params;
  const { error } = await supabase.from('phonebook').delete().eq('id', id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ deleted: true });
}
