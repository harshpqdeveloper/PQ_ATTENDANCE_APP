import { supabase } from './supabase';
import { TaskActionError } from './tasks';

// Every task change goes through a database function: the server identifies
// the caller from the session (employee or admin), validates the change, keeps
// the 3-ongoing rule and writes the history entry.
async function call(fn, args) {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw error;
  if (!data?.ok) throw new TaskActionError(data);
  return data;
}

const text = (v) => (v ?? '').trim() || null;

export const taskApi = {
  // Employee (own tasks only). Employees cannot send a deadline.
  create: ({ title, description, priority }) =>
    call('task_create', { p_title: title, p_description: text(description), p_priority: priority || 'medium' }),
  update: (id, { title, description, priority }) =>
    call('task_update', { p_task_id: id, p_title: title, p_description: text(description), p_priority: priority || null }),
  complete: (id) => call('task_complete', { p_task_id: id }),
  remove: (id) => call('task_delete', { p_task_id: id }),

  // Admin
  approve: (id, { deadline, note, priority }) =>
    call('task_admin_approve', { p_task_id: id, p_deadline: deadline, p_note: text(note), p_priority: priority || null }),
  reject: (id, { reason }) => call('task_admin_reject', { p_task_id: id, p_reason: text(reason) }),
  adminUpdate: (id, { deadline, priority, reason }) =>
    call('task_admin_update', { p_task_id: id, p_deadline: deadline || null, p_priority: priority || null, p_reason: text(reason) }),
  comment: (id, note) => call('task_admin_comment', { p_task_id: id, p_note: note }),

  // History of one task (row level security: own tasks, or all for admins).
  async history(taskId) {
    const { data, error } = await supabase
      .from('employee_task_events')
      .select('*')
      .eq('task_id', taskId)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true });
    if (error) throw error;
    return data ?? [];
  },
};
