'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { CheckCircle, ChevronDown, Star } from 'lucide-react';
import { SERVICE_OPTIONS } from '@/lib/content';
import type { ServiceType } from '@/lib/pricing';
import {
  REVIEW_NAME_MAX,
  REVIEW_NAME_MIN,
  REVIEW_TEXT_MAX,
  REVIEW_TEXT_MIN,
  ReviewSubmitError,
  fetchReviewFormToken,
  submitReview,
  type ReviewFormToken,
} from '@/lib/reviews';

type Field = 'rating' | 'name' | 'text';
type Errors = Partial<Record<Field, string>>;

const INPUT =
  'w-full border rounded-xl px-3 sm:px-4 py-2.5 text-base sm:text-sm bg-white focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-all';

function validate(rating: number, name: string, text: string): Errors {
  const errors: Errors = {};
  if (rating === 0) errors.rating = 'Поставте оцінку від 1 до 5';
  if (name.trim().length < REVIEW_NAME_MIN) errors.name = "Вкажіть ім'я";
  if (text.trim().length < REVIEW_TEXT_MIN) {
    errors.text = `Напишіть трохи докладніше — щонайменше ${REVIEW_TEXT_MIN} символів`;
  }
  return errors;
}

export function ReviewForm() {
  const [rating, setRating] = useState(0);
  const [name, setName] = useState('');
  const [service, setService] = useState<ServiceType | ''>('');
  const [text, setText] = useState('');
  const [website, setWebsite] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [status, setStatus] = useState<'idle' | 'submitting' | 'success'>('idle');
  const tokenRef = useRef<Promise<ReviewFormToken | null> | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const successRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (status === 'success') successRef.current?.focus();
  }, [status]);

  /** Requested on first interaction, so visitors who only read cost the API nothing. */
  function prepareToken() {
    tokenRef.current ??= fetchReviewFormToken().catch(() => null);
  }

  function clearError(field: Field) {
    setErrors((e) => ({ ...e, [field]: undefined }));
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (status === 'submitting') return;

    const found = validate(rating, name, text);
    setErrors(found);
    setSubmitError(null);
    const first = (['rating', 'name', 'text'] as const).find((f) => found[f]);
    if (first) {
      formRef.current?.querySelector<HTMLElement>(`[name="review-${first}"]`)?.focus();
      return;
    }

    setStatus('submitting');
    try {
      const token = await tokenRef.current;
      await submitReview(
        { name: name.trim(), rating, service_type: service || null, text: text.trim(), website },
        token,
      );
      setStatus('success');
    } catch (err) {
      setSubmitError((err instanceof ReviewSubmitError ? err : new ReviewSubmitError('UNKNOWN')).message);
      setStatus('idle');
    } finally {
      tokenRef.current = null;
    }
  }

  if (status === 'success') {
    return (
      <div
        ref={successRef}
        tabIndex={-1}
        role="status"
        className="rounded-2xl bg-white border border-gray-100 p-6 sm:p-8 text-center focus:outline-none"
      >
        <CheckCircle className="w-10 h-10 text-primary mx-auto mb-3" aria-hidden="true" />
        <h2 className="text-lg font-bold text-gray-900 mb-1">Дякуємо за відгук!</h2>
        <p className="text-gray-600 text-sm">Він з&apos;явиться на сайті після перевірки.</p>
      </div>
    );
  }

  return (
    <form
      ref={formRef}
      onSubmit={handleSubmit}
      onFocus={prepareToken}
      noValidate
      aria-labelledby="review-form-title"
      className="rounded-2xl bg-white border border-gray-100 p-5 sm:p-8"
    >
      <h2 id="review-form-title" className="text-lg font-bold text-gray-900 mb-1">
        Залишити відгук
      </h2>
      <p className="text-gray-600 text-sm mb-5">Публікуємо після перевірки.</p>

      <fieldset className="mb-4" aria-describedby={errors.rating ? 'review-rating-error' : undefined}>
        <legend className="block text-sm font-medium text-gray-700 mb-1">Ваша оцінка</legend>
        <div className="flex -ml-2">
          {[1, 2, 3, 4, 5].map((value) => (
            <label
              key={value}
              className="cursor-pointer p-2 rounded-lg has-focus-visible:outline-2 has-focus-visible:outline-primary"
            >
              <input
                type="radio"
                name="review-rating"
                value={value}
                checked={rating === value}
                onChange={() => {
                  setRating(value);
                  clearError('rating');
                }}
                className="sr-only"
                aria-label={`${value} з 5`}
              />
              <Star
                className={`w-7 h-7 ${value <= rating ? 'fill-primary text-primary' : 'text-gray-400'}`}
                aria-hidden="true"
              />
            </label>
          ))}
        </div>
        <FieldError id="review-rating-error" message={errors.rating} />
      </fieldset>

      <div className="grid sm:grid-cols-2 gap-4 mb-4">
        <div>
          <label htmlFor="review-name" className="block text-sm font-medium text-gray-700 mb-1.5">
            Ваше ім&apos;я
          </label>
          <input
            id="review-name"
            name="review-name"
            type="text"
            autoComplete="given-name"
            maxLength={REVIEW_NAME_MAX}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              clearError('name');
            }}
            aria-invalid={Boolean(errors.name)}
            aria-describedby={errors.name ? 'review-name-error' : undefined}
            className={`${INPUT} ${errors.name ? 'border-red-400' : 'border-gray-200'}`}
          />
          <FieldError id="review-name-error" message={errors.name} />
        </div>

        <div>
          <label htmlFor="review-service" className="block text-sm font-medium text-gray-700 mb-1.5">
            Послуга <span className="text-gray-500 font-normal">(необов&apos;язково)</span>
          </label>
          <div className="relative select-wrap">
            <select
              id="review-service"
              value={service}
              onChange={(e) => setService(e.target.value as ServiceType | '')}
              className={`${INPUT} border-gray-200 appearance-none pr-10 cursor-pointer`}
            >
              <option value="">Не вказано</option>
              {SERVICE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            <ChevronDown
              className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400"
              aria-hidden="true"
            />
          </div>
        </div>
      </div>

      <div className="mb-5">
        <label htmlFor="review-text" className="block text-sm font-medium text-gray-700 mb-1.5">
          Відгук
        </label>
        <textarea
          id="review-text"
          name="review-text"
          rows={5}
          maxLength={REVIEW_TEXT_MAX}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            clearError('text');
          }}
          placeholder="Що робили, чи вчасно приїхали, чи задоволені результатом"
          aria-invalid={Boolean(errors.text)}
          aria-describedby={errors.text ? 'review-text-error' : undefined}
          className={`${INPUT} resize-y ${errors.text ? 'border-red-400' : 'border-gray-200'}`}
        />
        <FieldError id="review-text-error" message={errors.text} />
      </div>

      {/* Honeypot: off-screen and out of the tab order; only bots fill it. */}
      <div className="absolute -left-[9999px]" aria-hidden="true">
        <label htmlFor="review-website">Website</label>
        <input
          id="review-website"
          name="website"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          value={website}
          onChange={(e) => setWebsite(e.target.value)}
        />
      </div>

      <button
        type="submit"
        disabled={status === 'submitting'}
        className="w-full sm:w-auto min-h-11 bg-primary hover:bg-primary-dark text-white font-semibold px-6 py-3 rounded-xl transition-colors disabled:opacity-70 disabled:cursor-not-allowed"
      >
        {status === 'submitting' ? 'Надсилаємо…' : 'Надіслати відгук'}
      </button>

      {submitError && (
        <p role="alert" className="text-red-600 text-sm mt-3">
          {submitError}
        </p>
      )}

      <p className="text-gray-500 text-xs mt-4">
        Надсилаючи відгук, ви погоджуєтесь на публікацію імені й тексту та з{' '}
        <Link href="/privacy" className="text-primary font-medium hover:underline">
          політикою конфіденційності
        </Link>
        .
      </p>
    </form>
  );
}

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="text-red-600 text-xs mt-1">
      {message}
    </p>
  );
}
