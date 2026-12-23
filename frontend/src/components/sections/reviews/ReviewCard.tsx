import { Star } from 'lucide-react';
import { serviceLabel } from '@/lib/pricing';
import { formatReviewDate, type Review } from '@/lib/reviews';

export function Stars({ rating }: { rating: number }) {
  return (
    <div className="flex items-center gap-0.5" role="img" aria-label={`Оцінка ${rating} з 5`}>
      {Array.from({ length: 5 }, (_, i) => (
        <Star
          key={i}
          className={`h-4 w-4 ${i < Math.round(rating) ? 'fill-primary text-primary' : 'text-gray-300'}`}
          aria-hidden="true"
        />
      ))}
    </div>
  );
}

/** One review as visitors see it. The admin preview renders this same component. */
export function ReviewCard({ review }: { review: Review }) {
  return (
    <article className="border-l-4 border-primary/40 pl-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-2">
        <Stars rating={review.rating} />
        <span className="text-sm text-gray-500">{formatReviewDate(review.created_at)}</span>
      </div>
      <p className="text-gray-900 text-base leading-relaxed mb-3 whitespace-pre-line break-words">
        &ldquo;{review.body}&rdquo;
      </p>
      <p className="text-sm text-gray-600 break-words">
        <span className="font-semibold text-gray-900">{review.author_name}</span>
        {review.service_type && ` · ${serviceLabel(review.service_type)}`}
      </p>
    </article>
  );
}
