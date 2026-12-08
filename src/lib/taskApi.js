import { supabase } from './supabase';
import { TaskActionError } from './tasks';

// Every task change goes through a database function: the server identifies
// the employee from the session, validates the change and sets the timestamps.
async function call(fn, args) {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw error;
  if (!data?.ok) throw new TaskActionError(data);
  return data;
}

export const taskApi = {
  create: ({ title, description, start }) =>
    call('task_create', { p_title: title, p_description: description?.trim() || null, p_start: Boolean(start) }),
  update: (id, { title, description }) =>
    call('task_update', { p_task_id: id, p_title: title, p_description: description?.trim() || null }),
  start: (id) => call('task_start', { p_task_id: id }),
  complete: (id) => call('task_complete', { p_task_id: id }),
  remove: (id) => call('task_delete', { p_task_id: id }),
};
