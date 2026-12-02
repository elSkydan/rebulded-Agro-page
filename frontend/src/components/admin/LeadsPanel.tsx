'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MessageSquareText, Phone, RefreshCw } from 'lucide-react';
import { AdminApiError, createAdminApi } from '@/lib/admin/api';
import { formatArea, formatKyivDateTime, formatMoney } from '@/lib/admin/format';
import {
  DEFAULT_STATS_PERIOD,
  STATS_PERIOD_OPTIONS,
  formatConversion,
  type StatsPeriodOption,
} from '@/lib/admin/statsFormat';
import {
  ASSIGNABLE_LEAD_STATUSES,
  CANCELABLE_LEAD_STATUSES,
  COMPLETABLE_LEAD_STATUSES,
  EQUIPMENT_LABELS,
  LEAD_STATUS_LABELS,
  SERVICE_TYPE_LABELS,
  leadWorkerLabel,
  type Lead,
  type LeadFunnelStats,
  type LeadServiceType,
  type LeadStats,
  type LeadStatus,
  type Worker,
} from '@/lib/admin/types';

interface Props {
  token: string;
  onUnauthorized: () => void;
}

export const LEADS_PAGE_SIZE = 50;

type LoadState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready' };

/** Map backend assign error codes to short Ukrainian copy for the inline picker. */
export function assignLeadErrorMessage(err: unknown, fallback: string): string {
  if (!(err instanceof AdminApiError)) return fallback;
  switch (err.code) {
    case 'ALREADY_ASSIGNED':
      return 'Ця заявка вже призначена цьому виконавцю';
    case 'INVALID_WORKER':
      return 'Цей виконавець недоступний для призначення';
    case 'INVALID_TRANSITION':
      return 'Заявку в цьому статусі не можна призначити';
    case 'NOT_FOUND':
      return 'Заявку або виконавця не знайдено';
    case 'CONFLICT':
      return 'Статус заявки щойно змінився — оновіть список і спробуйте знову';
    case 'UNAUTHORIZED':
      return err.message;
    default:
      return err.message && !/^[A-Za-z]/.test(err.message) ? err.message : fallback;
  }
}

const STATUS_BADGE: Record<LeadStatus, string> = {
  unassigned: 'bg-red-100 text-red-800',
  new: 'bg-amber-100 text-amber-800',
  assigned: 'bg-amber-100 text-amber-800',
  timeout: 'bg-amber-100 text-amber-800',
  accepted: 'bg-blue-100 text-blue-800',
  completed: 'bg-green-100 text-green-800',
  rejected: 'bg-gray-100 text-gray-600',
  canceled: 'bg-gray-100 text-gray-600',
  failed_contact: 'bg-gray-100 text-gray-600',
};

/** Active same-city first, then other active, inactive last (disabled in the select). */
export function sortWorkersForLead(workers: Worker[], cityId: number): Worker[] {
  return [...workers].sort((a, b) => {
    const rank = (w: Worker) => (w.is_active ? (w.city_id === cityId ? 0 : 1) : 2);
    const diff = rank(a) - rank(b);
    if (diff !== 0) return diff;
    return a.name.localeCompare(b.name, 'uk');
  });
}

export function LeadsPanel({ token, onUnauthorized }: Props) {
  const api = useMemo(() => createAdminApi(token), [token]);
  const [statusFilter, setStatusFilter] = useState<LeadStatus | ''>('');
  const [leads, setLeads] = useState<Lead[]>([]);
  const [total, setTotal] = useState(0);
  const [load, setLoad] = useState<LoadState>({ status: 'loading' });
  const [loadingMore, setLoadingMore] = useState(false);
  const [stats, setStats] = useState<LeadStats | null>(null);
  const [statsPeriod, setStatsPeriod] = useState<StatsPeriodOption>(DEFAULT_STATS_PERIOD);
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const [cancelingId, setCancelingId] = useState<number | null>(null);
  const [completingId, setCompletingId] = useState<number | null>(null);
  const [assignId, setAssignId] = useState<number | null>(null);
  const [assigningId, setAssigningId] = useState<number | null>(null);
  const [workers, setWorkers] = useState<Worker[] | null>(null);
  const [workersError, setWorkersError] = useState<string | null>(null);
  const [assignError, setAssignError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  /** Guards against an older (slower) response overwriting a newer filter's results. */
  const requestSeq = useRef(0);

  const handleError = useCallback(
    (err: unknown, fallback: string) => {
      if (err instanceof AdminApiError && err.code === 'UNAUTHORIZED') {
        onUnauthorized();
        return null;
      }
      return err instanceof AdminApiError ? err.message : fallback;
    },
    [onUnauthorized],
  );

  const fetchStats = useCallback(async () => {
    try {
      setStats(await api.getStats(statsPeriod));
    } catch (err) {
      // The summary is secondary: surface auth problems, otherwise keep the list usable.
      handleError(err, '');
    }
  }, [api, handleError, statsPeriod]);

  const fetchFirstPage = useCallback(
    async (status: LeadStatus | '') => {
      const seq = ++requestSeq.current;
      try {
        const page = await api.listLeads({ status: status || undefined, limit: LEADS_PAGE_SIZE, offset: 0 });
        if (seq !== requestSeq.current) return;
        setLeads(page.data);
        setTotal(page.total);
        setLoad({ status: 'ready' });
      } catch (err) {
        if (seq !== requestSeq.current) return;
        const message = handleError(err, 'Не вдалося завантажити заявки');
        if (message) setLoad({ status: 'error', message });
      }
    },
    [api, handleError],
  );

  useEffect(() => {
    // Initial / token change — do not reset the list when only the funnel period changes.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchFirstPage('');
  }, [fetchFirstPage]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchStats();
  }, [fetchStats]);

  function changeFilter(next: LeadStatus | '') {
    setStatusFilter(next);
    setConfirmId(null);
    setAssignId(null);
    setAssignError(null);
    setLoad({ status: 'loading' });
    void fetchFirstPage(next);
  }

  function refresh() {
    setBanner(null);
    setAssignError(null);
    setConfirmId(null);
    setAssignId(null);
    setLoad({ status: 'loading' });
    void fetchFirstPage(statusFilter);
    void fetchStats();
  }

  async function loadMore() {
    const seq = requestSeq.current;
    setLoadingMore(true);
    try {
      const page = await api.listLeads({
        status: statusFilter || undefined,
        limit: LEADS_PAGE_SIZE,
        offset: leads.length,
      });
      if (seq !== requestSeq.current) return;
      setLeads((list) => {
        const seen = new Set(list.map((l) => l.id));
        return [...list, ...page.data.filter((l) => !seen.has(l.id))];
      });
      setTotal(page.total);
    } catch (err) {
      const message = handleError(err, 'Не вдалося завантажити заявки');
      if (message) setBanner(message);
    } finally {
      setLoadingMore(false);
    }
  }

  async function ensureWorkers() {
    if (workers) return workers;
    setWorkersError(null);
    try {
      const list = await api.listWorkers();
      setWorkers(list);
      return list;
    } catch (err) {
      const message = handleError(err, 'Не вдалося завантажити виконавців');
      if (message) setWorkersError(message);
      return null;
    }
  }

  async function openAssign(id: number) {
    setBanner(null);
    setAssignError(null);
    setConfirmId(null);
    setAssignId(id);
    await ensureWorkers();
  }

  async function cancelLead(id: number) {
    setBanner(null);
    setCancelingId(id);
    try {
      await api.cancelLead(id);
      setLeads((list) => list.map((l) => (l.id === id ? { ...l, status: 'canceled' } : l)));
      setConfirmId(null);
      void fetchStats();
    } catch (err) {
      const message = handleError(err, 'Не вдалося скасувати заявку');
      if (message) setBanner(message);
      setConfirmId(null);
    } finally {
      setCancelingId(null);
    }
  }

  async function completeLead(id: number) {
    setBanner(null);
    setCompletingId(id);
    try {
      await api.completeLead(id);
      setLeads((list) => list.map((l) => (l.id === id ? { ...l, status: 'completed' } : l)));
      void fetchStats();
    } catch (err) {
      const message = handleError(err, 'Не вдалося позначити заявку виконаною');
      if (message) setBanner(message);
    } finally {
      setCompletingId(null);
    }
  }

  async function assignLead(id: number, workerId: number) {
    setBanner(null);
    setAssignError(null);
    setAssigningId(id);
    try {
      const result = await api.assignLead(id, workerId);
      setLeads((list) =>
        list.map((l) =>
          l.id === id
            ? { ...l, status: 'assigned', worker_id: result.worker_id, worker_name: result.worker_name }
            : l,
        ),
      );
      setAssignId(null);
      setAssignError(null);
      void fetchStats();
    } catch (err) {
      if (err instanceof AdminApiError && err.code === 'UNAUTHORIZED') {
        onUnauthorized();
        return;
      }
      setAssignError(assignLeadErrorMessage(err, 'Не вдалося призначити виконавця'));
    } finally {
      setAssigningId(null);
    }
  }

  return (
    <section>
      <StatsBar stats={stats} />
      <FunnelStats
        period={statsPeriod}
        onPeriodChange={setStatsPeriod}
        funnel={stats?.funnel ?? null}
        loaded={stats != null}
      />

      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <h1 className="text-2xl font-bold text-gray-900">
          Заявки{load.status === 'ready' ? ` (${total})` : ''}
        </h1>
        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <label htmlFor="lead-status-filter" className="text-sm font-medium text-gray-600">
            Статус
          </label>
          <select
            id="lead-status-filter"
            value={statusFilter}
            onChange={(e) => changeFilter(e.target.value as LeadStatus | '')}
            className="min-h-11 flex-1 sm:flex-none rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none"
          >
            <option value="">Усі</option>
            {(Object.keys(LEAD_STATUS_LABELS) as LeadStatus[]).map((s) => (
              <option key={s} value={s}>
                {LEAD_STATUS_LABELS[s]}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={refresh}
            aria-label="Оновити"
            title="Оновити"
            className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl text-gray-500 hover:text-gray-900 hover:bg-gray-100"
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {banner && (
        <p role="alert" className="mb-4 bg-red-50 border border-red-200 text-red-700 rounded-xl px-4 py-3 text-sm">
          {banner}
        </p>
      )}

      {load.status === 'loading' && <p className="text-gray-500">Завантаження…</p>}

      {load.status === 'error' && (
        <div role="alert" className="bg-red-50 border border-red-200 text-red-700 rounded-xl p-4 flex items-center justify-between gap-4">
          <span>{load.message}</span>
          <button type="button" onClick={refresh} className="font-semibold hover:underline min-h-11 px-2">
            Спробувати ще раз
          </button>
        </div>
      )}

      {load.status === 'ready' &&
        (leads.length === 0 ? (
          <p className="bg-white border border-dashed border-gray-300 rounded-2xl p-10 text-center text-gray-500">
            Заявок немає
          </p>
        ) : (
          <>
            <ul className="bg-white border border-gray-200 rounded-2xl divide-y divide-gray-100 overflow-hidden">
              {leads.map((lead) => (
                <LeadRow
                  key={lead.id}
                  lead={lead}
                  confirming={confirmId === lead.id}
                  canceling={cancelingId === lead.id}
                  completing={completingId === lead.id}
                  assigning={assigningId === lead.id}
                  assignOpen={assignId === lead.id}
                  workers={workers}
                  workersError={assignId === lead.id ? workersError : null}
                  assignError={assignId === lead.id ? assignError : null}
                  onAskCancel={() => {
                    setAssignId(null);
                    setAssignError(null);
                    setConfirmId(lead.id);
                  }}
                  onConfirmCancel={() => cancelLead(lead.id)}
                  onDeclineCancel={() => setConfirmId(null)}
                  onComplete={() => void completeLead(lead.id)}
                  onAskAssign={() => void openAssign(lead.id)}
                  onConfirmAssign={(workerId) => void assignLead(lead.id, workerId)}
                  onDeclineAssign={() => {
                    setAssignId(null);
                    setAssignError(null);
                  }}
                />
              ))}
            </ul>
            {leads.length < total && (
              <div className="mt-4 text-center">
                <button
                  type="button"
                  onClick={loadMore}
                  disabled={loadingMore}
                  className="min-h-11 px-5 py-2.5 rounded-xl font-semibold text-gray-700 bg-white border border-gray-300 hover:bg-gray-50 disabled:opacity-60"
                >
                  {loadingMore ? 'Завантаження…' : 'Показати ще'}
                </button>
              </div>
            )}
          </>
        ))}
    </section>
  );
}

function StatsBar({ stats }: { stats: LeadStats | null }) {
  // Once stats loaded, always show numbers (0), never "—" for a missing key.
  const num = (v: number | undefined) => (stats == null ? undefined : (v ?? 0));
  const tiles: { label: string; value: number | undefined; alert?: boolean }[] = [
    { label: 'Сьогодні', value: num(stats?.today_leads) },
    { label: 'Очікують', value: num(stats?.pending_leads) },
    { label: 'Без виконавця', value: num(stats?.unassigned_leads), alert: (stats?.unassigned_leads ?? 0) > 0 },
    { label: 'Активні виконавці', value: num(stats?.active_workers) },
  ];
  return (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
      {tiles.map((t) => (
        <div
          key={t.label}
          role="group"
          aria-label={t.label}
          className={`rounded-2xl border p-4 ${t.alert ? 'bg-red-50 border-red-200' : 'bg-white border-gray-200'}`}
        >
          <p className={`text-xs font-medium ${t.alert ? 'text-red-700' : 'text-gray-500'}`}>{t.label}</p>
          <p className={`mt-1 text-2xl font-bold tabular-nums ${t.alert ? 'text-red-700' : 'text-gray-900'}`}>
            {t.value ?? '—'}
          </p>
        </div>
      ))}
    </div>
  );
}

function serviceLabel(serviceType: string): string {
  return SERVICE_TYPE_LABELS[serviceType as LeadServiceType] ?? serviceType;
}

export function FunnelStats({
  period,
  onPeriodChange,
  funnel,
  loaded,
}: {
  period: StatsPeriodOption;
  onPeriodChange: (p: StatsPeriodOption) => void;
  funnel: LeadFunnelStats | null;
  loaded: boolean;
}) {
  const n = (v: number | undefined) => (!loaded || funnel == null ? undefined : (v ?? 0));
  const statusTiles: { label: string; value: number | undefined }[] = [
    { label: 'За період', value: n(funnel?.total) },
    { label: 'Прийняті зараз', value: n(funnel?.accepted) },
    { label: 'Виконані', value: n(funnel?.completed) },
    { label: "Не зв'язались", value: n(funnel?.failed_contact) },
    { label: 'Скасовані', value: n(funnel?.canceled) },
    { label: 'Без виконавця (період)', value: n(funnel?.unassigned) },
  ];

  return (
    <div className="mb-8">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <h2 className="text-sm font-semibold text-gray-700">Воронка та виручка</h2>
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="stats-period" className="text-sm font-medium text-gray-600">
            Період
          </label>
          <select
            id="stats-period"
            value={period}
            onChange={(e) => onPeriodChange(e.target.value as StatsPeriodOption)}
            className="min-h-11 min-w-[9.5rem] rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none"
          >
            {STATS_PERIOD_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mb-3">
        {statusTiles.map((t) => (
          <div
            key={t.label}
            role="group"
            aria-label={t.label}
            className="rounded-2xl border border-gray-200 bg-white p-4 min-w-0"
          >
            <p className="text-xs font-medium text-gray-500 leading-snug">{t.label}</p>
            <p className="mt-1 text-xl font-bold tabular-nums text-gray-900">{t.value ?? '—'}</p>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-3">
        <div role="group" aria-label="Конверсія прийняття" className="rounded-2xl border border-gray-200 bg-white p-4 min-w-0">
          <p className="text-xs font-medium text-gray-500">Прийнято / усього</p>
          <p className="mt-1 text-xl font-bold tabular-nums text-gray-900">
            {!loaded || funnel == null ? '—' : formatConversion(funnel.conversion_accepted)}
          </p>
          <p className="mt-1 text-xs text-gray-500">
            Досягли прийняття: {!loaded || funnel == null ? '—' : funnel.reached_accepted}
          </p>
        </div>
        <div role="group" aria-label="Конверсія виконання" className="rounded-2xl border border-gray-200 bg-white p-4 min-w-0">
          <p className="text-xs font-medium text-gray-500">Виконано / прийнято</p>
          <p className="mt-1 text-xl font-bold tabular-nums text-gray-900">
            {!loaded || funnel == null ? '—' : formatConversion(funnel.conversion_completed)}
          </p>
        </div>
        <div role="group" aria-label="Виручка" className="rounded-2xl border border-gray-200 bg-white p-4 min-w-0">
          <p className="text-xs font-medium text-gray-500">Виручка (виконані)</p>
          <p className="mt-1 text-xl font-bold tabular-nums text-gray-900 break-words">
            {!loaded || funnel == null ? '—' : formatMoney(funnel.completed_revenue)}
          </p>
        </div>
      </div>

      {funnel && funnel.by_service.length > 0 && (
        <div className="rounded-2xl border border-gray-200 bg-white overflow-hidden">
          <p className="px-4 pt-3 pb-2 text-xs font-medium text-gray-500">За послугами</p>
          <div className="divide-y divide-gray-100">
            {funnel.by_service.map((row) => (
              <div
                key={row.service_type}
                className="px-4 py-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm"
              >
                <span className="font-medium text-gray-800 min-w-0">{serviceLabel(row.service_type)}</span>
                <span className="tabular-nums text-gray-600">
                  {row.total} · виконано {row.completed} · {formatMoney(row.revenue)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

interface LeadRowProps {
  lead: Lead;
  confirming: boolean;
  canceling: boolean;
  completing: boolean;
  assigning: boolean;
  assignOpen: boolean;
  workers: Worker[] | null;
  workersError: string | null;
  assignError: string | null;
  onAskCancel: () => void;
  onConfirmCancel: () => void;
  onDeclineCancel: () => void;
  onComplete: () => void;
  onAskAssign: () => void;
  onConfirmAssign: (workerId: number) => void;
  onDeclineAssign: () => void;
}

/** Drop the worker who already holds an assigned lead — that choice can only 400. */
export function workersForAssignPicker(workers: Worker[], lead: Lead): Worker[] {
  const sorted = sortWorkersForLead(workers, lead.city_id);
  if (lead.status !== 'assigned' || lead.worker_id == null) return sorted;
  return sorted.filter((w) => w.id !== lead.worker_id);
}

function LeadRow({
  lead,
  confirming,
  canceling,
  completing,
  assigning,
  assignOpen,
  workers,
  workersError,
  assignError,
  onAskCancel,
  onConfirmCancel,
  onDeclineCancel,
  onComplete,
  onAskAssign,
  onConfirmAssign,
  onDeclineAssign,
}: LeadRowProps) {
  const cancelable = CANCELABLE_LEAD_STATUSES.has(lead.status);
  const assignable = ASSIGNABLE_LEAD_STATUSES.has(lead.status);
  const completable = COMPLETABLE_LEAD_STATUSES.has(lead.status);
  const sorted = useMemo(
    () => (workers ? workersForAssignPicker(workers, lead) : []),
    [workers, lead.city_id, lead.status, lead.worker_id],
  );
  const defaultWorkerId = sorted.find((w) => w.is_active)?.id ?? '';
  const [selectedWorkerId, setSelectedWorkerId] = useState<number | ''>(defaultWorkerId);

  useEffect(() => {
    if (assignOpen) setSelectedWorkerId(defaultWorkerId);
  }, [assignOpen, defaultWorkerId]);

  return (
    <li aria-label={`Заявка #${lead.id}`} className="px-5 py-4 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-2">
        <span className="font-semibold text-gray-900">#{lead.id}</span>
        <span className="text-gray-500 tabular-nums">{formatKyivDateTime(lead.created_at)}</span>
        <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS_BADGE[lead.status]}`}>
          {LEAD_STATUS_LABELS[lead.status]}
        </span>
      </div>

      <div className="grid gap-x-6 gap-y-1 md:grid-cols-2">
        <p className="flex flex-wrap items-center gap-x-2">
          <span className="font-medium text-gray-900">{lead.name || 'Без імені'}</span>
          <a
            href={`tel:${lead.phone_normalized}`}
            className="inline-flex items-center gap-1 text-primary font-medium hover:underline tabular-nums min-h-11"
          >
            <Phone className="w-3.5 h-3.5" aria-hidden="true" />
            {lead.phone_normalized}
          </a>
        </p>
        <p className="text-gray-700">
          {SERVICE_TYPE_LABELS[lead.service_type] ?? lead.service_type} · {formatArea(lead.area)} ·{' '}
          <span className="font-semibold text-gray-900">{formatMoney(lead.total_price)}</span>
        </p>
        <p className="text-gray-700">
          {lead.city_name ?? '—'}
          {lead.out_of_city ? ' · за містом' : ''}
        </p>
        <p className="text-gray-700">Виконавець: {leadWorkerLabel(lead)}</p>
      </div>

      {lead.comment && (
        <p className="mt-2 flex gap-1.5 text-gray-600 bg-gray-50 rounded-lg px-3 py-2">
          <MessageSquareText className="w-4 h-4 mt-0.5 shrink-0 text-gray-400" aria-hidden="true" />
          <span className="break-words">{lead.comment}</span>
        </p>
      )}

      {(assignable || cancelable || completable) && (
        <div className="mt-3 flex flex-col gap-2">
          {assignOpen ? (
            <div className="bg-primary/5 border border-primary/20 rounded-xl px-3 py-3 text-gray-800">
              <p className="font-medium mb-2">Призначити заявку #{lead.id}</p>
              {workersError ? (
                <p role="alert" className="text-sm text-red-700 mb-2">
                  {workersError}
                </p>
              ) : workers === null ? (
                <p className="text-sm text-gray-500 mb-2">Завантаження виконавців…</p>
              ) : sorted.length === 0 ? (
                <p className="text-sm text-gray-500 mb-2">Немає інших активних виконавців</p>
              ) : (
                <label className="block mb-3">
                  <span className="sr-only">Виконавець</span>
                  <select
                    value={selectedWorkerId === '' ? '' : String(selectedWorkerId)}
                    onChange={(e) => setSelectedWorkerId(e.target.value ? Number(e.target.value) : '')}
                    className="w-full min-h-11 rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none"
                  >
                    {sorted.map((w) => (
                      <option key={w.id} value={w.id} disabled={!w.is_active}>
                        {w.name}
                        {w.city_name ? ` (${w.city_name})` : ''} · {EQUIPMENT_LABELS[w.equipment_type]}
                        {!w.is_active ? ' — неактивний' : ''}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {assignError ? (
                <p role="alert" className="text-sm text-red-700 mb-2">
                  {assignError}
                </p>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => selectedWorkerId !== '' && onConfirmAssign(selectedWorkerId)}
                  disabled={assigning || selectedWorkerId === '' || workers === null}
                  className="min-h-11 px-4 rounded-xl font-semibold text-white bg-primary hover:bg-primary-dark disabled:opacity-60"
                >
                  Призначити
                </button>
                <button
                  type="button"
                  onClick={onDeclineAssign}
                  disabled={assigning}
                  className="min-h-11 px-4 rounded-xl font-semibold text-gray-700 hover:bg-gray-100 disabled:opacity-60"
                >
                  Закрити
                </button>
              </div>
            </div>
          ) : confirming ? (
            <div className="inline-flex flex-wrap items-center gap-2 bg-red-50 border border-red-200 rounded-xl px-3 py-2 text-red-800">
              <span>Скасувати заявку #{lead.id}?</span>
              <button
                type="button"
                onClick={onConfirmCancel}
                disabled={canceling}
                className="min-h-11 px-4 rounded-lg font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-60"
              >
                Так
              </button>
              <button
                type="button"
                onClick={onDeclineCancel}
                disabled={canceling}
                className="min-h-11 px-4 rounded-lg font-semibold hover:bg-red-100"
              >
                Ні
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              {completable && (
                <button
                  type="button"
                  onClick={onComplete}
                  disabled={completing}
                  className="min-h-11 text-sm font-medium text-primary hover:underline disabled:opacity-60"
                >
                  {completing ? 'Зберігаємо…' : 'Виконано'}
                </button>
              )}
              {assignable && (
                <button
                  type="button"
                  onClick={onAskAssign}
                  className="min-h-11 text-sm font-medium text-primary hover:underline"
                >
                  Призначити
                </button>
              )}
              {cancelable && (
                <button
                  type="button"
                  onClick={onAskCancel}
                  className="min-h-11 text-sm font-medium text-red-600 hover:underline"
                >
                  Скасувати
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </li>
  );
}
