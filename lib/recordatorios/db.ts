// Reminders (hito 7): what the database says is due and how we mark it sent. Supabase implementation + the interface the
// tests fake. The rules (N hours before, the 07:30 → evening-before shift, the 12 h rating nudge) live in SQL (0025).

import { supabase } from '../supabase'

export type ReminderKind = 'cita' | 'rating'

export type DueReminder = {
  kind: ReminderKind
  jobId: string
  scheduledAt: string
  serviceName: string
  proPhone: string
  proName: string
  clientWa: string | null
  clientName: string
  addressLine: string | null
}

export interface ReminderDb {
  due(): Promise<DueReminder[]>
  markSent(jobId: string, kind: ReminderKind): Promise<void>
}

function fail(where: string, error: unknown): never {
  console.error(`[recordatorios/db] ${where}:`, error)
  throw new Error(`${where} failed`)
}

type DueRow = {
  kind: ReminderKind; job_id: string; scheduled_at: string; service_name: string
  pro_phone: string; pro_name: string; client_wa: string | null; client_name: string; address_line: string | null
}

export const supabaseReminderDb: ReminderDb = {
  async due() {
    const { data, error } = await supabase().rpc('reminders_due')
    if (error) fail('due', error)
    return ((data as DueRow[] | null) ?? []).map((r) => ({
      kind: r.kind, jobId: r.job_id, scheduledAt: r.scheduled_at, serviceName: r.service_name,
      proPhone: r.pro_phone, proName: r.pro_name, clientWa: r.client_wa, clientName: r.client_name, addressLine: r.address_line,
    }))
  },
  async markSent(jobId, kind) {
    const { error } = await supabase().rpc('reminder_mark_sent', { p_job: jobId, p_kind: kind })
    if (error) fail('markSent', error)
  },
}
