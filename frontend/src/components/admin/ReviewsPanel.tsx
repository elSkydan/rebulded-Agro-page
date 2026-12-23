'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { ReviewCard } from '@/components/sections/reviews/ReviewCard';
import { AdminApiError, createAdminApi } from '@/lib/admin/api';
import { formatKyivDateTime } from '@/lib/admin/format';
import type { ReviewStatus } from '@/lib/admin/types';
import type { Review } from '@/lib/reviews';

interface Props {
  token: string;
  onUnauthorized: () => void;
}

export const REVIEWS_PAGE_SIZE = 20;

const FILTERS: { id: ReviewStatus; label: string }[] = [
  { id: 'pending', label: 'На перевірці' },
  { id: 'published', label: 'Опубліковані' },
];

type LoadState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready' };

export function ReviewsPanel({ token, onUnauthorized }: Props) {
  const api = useMemo(() => createAdminApi(token), [token]);
  const [filter, setFilter] = useState<ReviewStatus>('pending');
  const [reviews, setReviews] = useState<Review[]>([]);
  const [total, setTotal] = useState(0);
  const [load, setLoad] = useState<LoadState>({ status: 'loading' });
  const [loadingMore, setLoadingMore] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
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

  const fetchFirstPage = useCallback(
    async (status: ReviewStatus) => {
      const seq = ++requestSeq.current;
      try {
        const page = await api.listReviews({ status, limit: REVIEWS_PAGE_SIZE, offset: 0 });
        if (seq !== requestSeq.current) return;
        setReviews(page.data);
        setTotal(page.total);
        setLoad({ status: 'ready' });
      } catch (err) {
        if (seq !== requestSeq.current) return;
        const message = handleError(err, 'Не вдалося завантажити відгуки');
        if (message) setLoad({ status: 'error', message });
      }
    },
    [api, handleError],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchFirstPage('pending');
  }, [fetchFirstPage]);

  function show(next: ReviewStatus) {
    setFilter(next);
    setConfirmId(null);
    setBanner(null);
    setLoad({ status: 'loading' });
    void fetchFirstPage(next);
  }

  async function loadMore() {
    const seq = requestSeq.current;
    setLoadingMore(true);
    try {
      const page = await api.listReviews({ status: filter, limit: REVIEWS_PAGE_SIZE, offset: reviews.length });
      if (seq !== requestSeq.current) return;
      setReviews((list) => {
        const seen = new Set(list.map((r) => r.id));
        return [...list, ...page.data.filter((r) => !seen.has(r.id))];
      });
      setTotal(page.total);
    } catch (err) {
      const message = handleError(err, 'Не вдалося завантажити відгуки');
      if (message) setBanner({ kind: 'error', text: message });
    } finally {
      setLoadingMore(false);
    }
  }

  /** Publish / delete: both take the review out of the list on screen. */
  async function act(id: number, action: () => Promise<void>, done: string, fallback: string) {
    const seq = requestSeq.current;
    const leaveList = () => {
      if (seq !== requestSeq.current) return;
      setReviews((list) => list.filter((r) => r.id !== id));
      setTotal((t) => Math.max(0, t - 1));
    };
    setBanner(null);
    setBusyId(id);
    try {
      await action();
      leaveList();
      setBanner({ kind: 'ok', text: done });
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 404) {
        leaveList();
        setBanner({ kind: 'error', text: 'Цей відгук уже видалено' });
      } else {
        const message = handleError(err, fallback);
        if (message) setBanner({ kind: 'error', text: message });
      }
    } finally {
      setBusyId(null);
      setConfirmId(null);
    }
  }

  return (
    <section>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <h1 className="text-2xl font-bold text-gray-900">
          Відгуки{load.status === 'ready' ? ` (${total})` : ''}
        </h1>
        <div className="flex items-center gap-2">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={filter === f.id}
              onClick={() => show(f.id)}
              className={`min-h-11 px-3 sm:px-4 rounded-xl border text-sm font-semibold transition-colors ${
                filter === f.id
                  ? 'bg-primary border-primary text-white'
                  : 'bg-white border-gray-300 text-gray-700 hover:bg-gray-50'
              }`}
            >
              {f.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => show(filter)}
            aria-label="Оновити"
            title="Оновити"
            className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl text-gray-500 hover:text-gray-900 hover:bg-gray-100"
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {banner && (
        <p
          role={banner.kind === 'error' ? 'alert' : 'status'}
          className={`mb-4 border rounded-xl px-4 py-3 text-sm ${
            banner.kind === 'error'
              ? 'bg-red-50 border-red-200 text-red-700'
              : 'bg-green-50 border-green-200 text-green-800'
          }`}
        >
          {banner.text}
        </p>
      )}

      {load.status === 'loading' && <p className="text-gray-500">Завантаження…</p>}

      {load.status === 'error' && (
        <div role="alert" className="bg-red-50 border border-red-200 text-red-700 rounded-xl p-4 flex items-center justify-between gap-4">
          <span>{load.message}</span>
          <button type="button" onClick={() => show(filter)} className="font-semibold hover:underline min-h-11 px-2">
            Спробувати ще раз
          </button>
        </div>
      )}

      {load.status === 'ready' && reviews.length === 0 && total === 0 && (
        <p className="bg-white border border-dashed border-gray-300 rounded-2xl p-10 text-center text-gray-500">
          {filter === 'pending' ? 'Нових відгуків немає' : 'Ще нічого не опубліковано'}
        </p>
      )}

      {load.status === 'ready' && reviews.length > 0 && (
        <ul className="space-y-4">
          {reviews.map((review) => {
            const busy = busyId === review.id;
            return (
              <li
                key={review.id}
                aria-label={`Відгук: ${review.author_name}`}
                className="bg-white border border-gray-200 rounded-2xl overflow-hidden"
              >
                <div className="p-5 sm:p-6">
                  <ReviewCard review={review} />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 bg-gray-50 border-t border-gray-200 px-5 sm:px-6 py-3">
                  <span className="text-xs text-gray-500 tabular-nums">
                    Надіслано {formatKyivDateTime(review.created_at)}
                    {review.published_at && ` · опубліковано ${formatKyivDateTime(review.published_at)}`}
                  </span>
                  {confirmId === review.id ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm text-gray-700">Видалити назавжди?</span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void act(
                            review.id,
                            () => api.deleteReview(review.id),
                            'Відгук видалено',
                            'Не вдалося видалити відгук',
                          )
                        }
                        className="min-h-11 px-4 rounded-xl text-sm font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-60"
                      >
                        Так, видалити
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmId(null)}
                        className="min-h-11 px-4 rounded-xl text-sm font-semibold text-gray-700 hover:bg-gray-200 disabled:opacity-60"
                      >
                        Ні
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmId(review.id)}
                        className="min-h-11 px-4 rounded-xl text-sm font-semibold text-red-700 bg-white border border-red-200 hover:bg-red-50 disabled:opacity-60"
                      >
                        Видалити
                      </button>
                      {!review.published_at && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void act(
                              review.id,
                              () => api.publishReview(review.id),
                              'Опубліковано. На сайті з’явиться протягом кількох хвилин.',
                              'Не вдалося опублікувати відгук',
                            )
                          }
                          className="min-h-11 px-4 rounded-xl text-sm font-semibold text-white bg-primary hover:bg-primary-dark disabled:opacity-60"
                        >
                          Опублікувати
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {load.status === 'ready' && reviews.length < total && (
        <div className="mt-4 text-center">
          <button
            type="button"
            onClick={() => void loadMore()}
            disabled={loadingMore}
            className="min-h-11 px-5 py-2.5 rounded-xl font-semibold text-gray-700 bg-white border border-gray-300 hover:bg-gray-50 disabled:opacity-60"
          >
            {loadingMore ? 'Завантаження…' : 'Показати ще'}
          </button>
        </div>
      )}
    </section>
  );
}
