import type { ServiceType } from './pricing';

/** Contract with `/api/reviews`. Limits mirror server/middlewares/validateReview.js. */
export const REVIEW_NAME_MIN = 2;
export const REVIEW_NAME_MAX = 60;
export const REVIEW_TEXT_MIN = 20;
export const REVIEW_TEXT_MAX = 1000;

export interface Review {
  id: number;
  author_name: string;
  rating: number;
  service_type: ServiceType | null;
  body: string;
  created_at: string;
  published_at: string | null;
}

export interface PublishedReviews {
  total: number;
  average: number | null;
  data: Review[];
}

export interface ReviewInput {
  name: string;
  rating: number;
  service_type: ServiceType | null;
  text: string;
  /** Honeypot — always empty for people. */
  website: string;
}

export interface ReviewFormToken {
  token: string;
  /** Client-clock time from which the server accepts the token. */
  readyAt: number;
}

export class ReviewSubmitError extends Error {
  constructor(public readonly code: string) {
    super(reviewErrorMessage(code));
    this.name = 'ReviewSubmitError';
  }
}

function reviewErrorMessage(code: string): string {
  switch (code) {
    case 'DUPLICATE':
      return 'Такий відгук ми вже отримали. Дякуємо!';
    case 'DAILY_LIMIT':
      return 'Ви вже надіслали кілька відгуків. Наступний можна буде залишити завтра.';
    case 'RATE_LIMITED':
      return 'Забагато спроб. Зачекайте кілька хвилин і спробуйте ще раз.';
    case 'QUEUE_FULL':
      return 'Зараз ми отримали дуже багато відгуків. Спробуйте, будь ласка, пізніше.';
    case 'NETWORK_ERROR':
      return "Немає зв'язку з сервером. Перевірте інтернет і спробуйте ще раз.";
    case 'LINK':
      return 'Приберіть, будь ласка, посилання — відгуки з ними ми не приймаємо.';
    case 'VALIDATION':
      return "Перевірте ім'я, оцінку та текст відгуку.";
    default:
      return 'Не вдалося надіслати відгук. Спробуйте ще раз трохи пізніше.';
  }
}

export async function fetchReviewFormToken(): Promise<ReviewFormToken> {
  let data: { token?: unknown; min_age_ms?: unknown } | null = null;
  try {
    const res = await fetch('/api/reviews/form-token', { cache: 'no-store' });
    if (res.ok) data = await res.json();
  } catch {
    throw new ReviewSubmitError('NETWORK_ERROR');
  }
  if (typeof data?.token !== 'string') throw new ReviewSubmitError('BAD_GATEWAY');
  // Small margin: the server measures from issue time, we measure from arrival.
  return { token: data.token, readyAt: Date.now() + Number(data.min_age_ms ?? 0) + 100 };
}

const STALE_TOKEN = new Set(['TOKEN_INVALID', 'TOKEN_EXPIRED', 'TOKEN_TOO_FRESH', 'TOKEN_USED']);

async function postReview(input: ReviewInput, formToken: ReviewFormToken): Promise<void> {
  const wait = formToken.readyAt - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));

  let res: Response;
  try {
    res = await fetch('/api/reviews/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...input, token: formToken.token }),
    });
  } catch {
    throw new ReviewSubmitError('NETWORK_ERROR');
  }
  if (res.ok) return;

  const data = (await res.json().catch(() => null)) as {
    code?: unknown;
    fields?: { code?: unknown }[];
  } | null;
  const code = typeof data?.code === 'string' ? data.code : 'UNKNOWN';
  const hasLink = code === 'VALIDATION' && data?.fields?.some((f) => f.code === 'LINK');
  throw new ReviewSubmitError(hasLink ? 'LINK' : code);
}

/** Sends the review; a stale form token (page left open for hours) is renewed once, silently. */
export async function submitReview(input: ReviewInput, formToken: ReviewFormToken | null): Promise<void> {
  try {
    await postReview(input, formToken ?? (await fetchReviewFormToken()));
  } catch (err) {
    if (!(err instanceof ReviewSubmitError) || !STALE_TOKEN.has(err.code)) throw err;
    await postReview(input, await fetchReviewFormToken());
  }
}

/** «жовтень 2026» in Kyiv time. */
export function formatReviewDate(iso: string): string {
  const parts = new Intl.DateTimeFormat('uk-UA', {
    timeZone: 'Europe/Kiev',
    month: 'long',
    year: 'numeric',
  }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('month')} ${get('year')}`;
}
