import type { PublishedReviews } from './reviews';

const EMPTY: PublishedReviews = { total: 0, average: null, data: [] };

/**
 * Published reviews for server components. Pages are regenerated at most once a
 * minute, so visitor traffic never reaches the API or the database.
 *
 * In production a failure is thrown on purpose: Next then keeps serving the last
 * good page instead of replacing it with an empty one. A build must not depend on
 * the API being up, so there (and in dev) the list is just empty.
 */
export async function getPublishedReviews(): Promise<PublishedReviews> {
  const backendUrl = process.env.BACKEND_URL ?? 'http://localhost:3000';
  try {
    const res = await fetch(`${backendUrl}/api/reviews`, {
      next: { revalidate: 60 },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`GET /api/reviews answered ${res.status}`);
    return (await res.json()) as PublishedReviews;
  } catch (err) {
    const serving =
      process.env.NODE_ENV === 'production' && process.env.NEXT_PHASE !== 'phase-production-build';
    if (serving) throw err;
    console.warn('[reviews] list unavailable, rendering without reviews:', err);
    return EMPTY;
  }
}
