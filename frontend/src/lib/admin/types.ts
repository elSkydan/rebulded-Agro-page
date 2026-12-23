import type { Review } from '@/lib/reviews';

/** Contract with the Express admin API (`/api/workers`, `/api/cities`). */

export type EquipmentType = 'motoblock' | 'tractor';

export const EQUIPMENT_LABELS: Record<EquipmentType, string> = {
  motoblock: 'Мотоблок',
  tractor: 'Трактор',
};

export interface Worker {
  id: number;
  name: string;
  phone: string | null;
  /** BIGINT — node-postgres serialises it as a string. */
  telegram_chat_id: string;
  city_id: number;
  city_name: string | null;
  equipment_type: EquipmentType;
  priority: number;
  is_active: boolean;
  last_assigned_at: string | null;
  created_at: string;
}

export interface City {
  id: number;
  name: string;
}

/** Body for POST /api/workers; PATCH accepts any subset. */
export interface WorkerInput {
  name: string;
  city_id: number;
  /** Sent as a decimal string to avoid float precision issues; the API coerces it. */
  telegram_chat_id: string;
  phone: string | null;
  equipment_type: EquipmentType;
  priority: number;
  is_active: boolean;
}

// ── Leads ────────────────────────────────────────────────────────────────────

export type LeadStatus =
  | 'new'
  | 'assigned'
  | 'accepted'
  | 'rejected'
  | 'timeout'
  | 'completed'
  | 'canceled'
  | 'unassigned'
  | 'failed_contact';

/** Order = order in the status filter. */
export const LEAD_STATUS_LABELS: Record<LeadStatus, string> = {
  unassigned: 'Без виконавця',
  new: 'Нова',
  assigned: 'Призначена',
  accepted: 'Прийнята',
  timeout: 'Таймаут',
  rejected: 'Відхилена',
  completed: 'Виконана',
  canceled: 'Скасована',
  failed_contact: "Не зв'язались",
};

/** Mirrors CANCELABLE_STATUSES in server/routes/leads.js. */
export const CANCELABLE_LEAD_STATUSES: ReadonlySet<LeadStatus> = new Set([
  'new',
  'assigned',
  'timeout',
  'unassigned',
]);

/**
 * Statuses where worker_id is the *current* assignee shown in the row.
 * For unassigned/new/canceled the UI must not show a stale worker name.
 */
export const LEAD_STATUSES_WITH_CURRENT_WORKER: ReadonlySet<LeadStatus> = new Set([
  'assigned',
  'accepted',
  'rejected',
  'timeout',
  'completed',
  'failed_contact',
]);

export function leadWorkerLabel(lead: Pick<Lead, 'status' | 'worker_name'>): string {
  if (!LEAD_STATUSES_WITH_CURRENT_WORKER.has(lead.status)) return '—';
  return lead.worker_name ?? '—';
}

/** Mirrors MANUALLY_ASSIGNABLE_STATUSES in server/services/assignmentService.js. */
export const ASSIGNABLE_LEAD_STATUSES: ReadonlySet<LeadStatus> = new Set([
  'new',
  'unassigned',
  'timeout',
  'assigned',
  'rejected',
]);

/** Admin can mark these as completed (#58). */
export const COMPLETABLE_LEAD_STATUSES: ReadonlySet<LeadStatus> = new Set(['accepted']);

export type LeadServiceType = 'ogorod' | 'celina' | 'mowing' | 'tree' | 'washing' | 'drilling';

export const SERVICE_TYPE_LABELS: Record<LeadServiceType, string> = {
  ogorod: 'Город / оранка',
  celina: 'Цілина',
  mowing: 'Покіс трави',
  tree: 'Демонтаж дерева',
  washing: 'Мийка техніки',
  drilling: 'Буріння лунок',
};

export interface Lead {
  id: number;
  name: string | null;
  phone_normalized: string;
  phone_raw: string;
  service_type: LeadServiceType;
  /** NUMERIC — serialised as a string by node-postgres. */
  area: string;
  /** NUMERIC — serialised as a string by node-postgres. */
  total_price: string;
  city_id: number;
  city_name: string | null;
  out_of_city: boolean;
  status: LeadStatus;
  comment: string | null;
  created_at: string;
  updated_at: string;
  worker_id: number | null;
  worker_name: string | null;
}

export interface LeadsPage {
  total: number;
  limit: number;
  offset: number;
  data: Lead[];
}

/** Query window for nested funnel on GET /api/leads/stats (#61). */
export type StatsPeriod = 'today' | '7d' | '30d' | 'all';

export interface LeadFunnelByService {
  service_type: string;
  total: number;
  completed: number;
  revenue: number;
}

/**
 * Cohort funnel for leads *created* in `period` (Europe/Kiev).
 * Status counts = current status of that cohort.
 * Conversions use `reached_accepted` (= accepted + completed + failed_contact)
 * so completed/failed leads still count as “once accepted”.
 * `null` conversion → UI shows «—».
 */
export interface LeadFunnelStats {
  period: StatsPeriod;
  total: number;
  accepted: number;
  completed: number;
  failed_contact: number;
  canceled: number;
  unassigned: number;
  reached_accepted: number;
  conversion_accepted: number | null;
  conversion_completed: number | null;
  completed_revenue: number;
  by_service: LeadFunnelByService[];
}

export interface LeadStats {
  total_leads: number;
  active_workers: number;
  pending_leads: number;
  unassigned_leads: number;
  today_leads: number;
  /** Present when the client requested `?period=`. */
  funnel?: LeadFunnelStats;
}

// ── Reviews ──────────────────────────────────────────────────────────────────

export type ReviewStatus = 'pending' | 'published';

export interface ReviewsPage {
  total: number;
  limit: number;
  offset: number;
  data: Review[];
}
