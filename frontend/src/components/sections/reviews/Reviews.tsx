import { ExternalLink } from 'lucide-react';
import { siteConfig } from '@/lib/config';
import { getPublishedReviews } from '@/lib/reviews.server';
import { ReviewCard, Stars } from './ReviewCard';
import { ReviewForm } from './ReviewForm';

/** Published reviews, the submission form and the Google Business Profile link. */
export async function Reviews() {
  const { data, total, average } = await getPublishedReviews();

  return (
    <section className="flex-1 py-16 sm:py-20 bg-gray-50">
      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="text-center mb-12">
          <span className="inline-block bg-white border border-gray-200 text-gray-600 text-sm font-medium px-4 py-1.5 rounded-full mb-4">
            Відгуки
          </span>
          <h1 className="text-3xl sm:text-4xl font-bold text-gray-900 mb-3">
            Що кажуть клієнти в {siteConfig.regionLocative}
          </h1>
          {average !== null && (
            <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-gray-600">
              <Stars rating={average} />
              <p>
                <span className="font-semibold text-gray-900">{average.toFixed(1).replace('.', ',')}</span> з 5
                {' · '}
                відгуків: {total}
              </p>
            </div>
          )}
        </div>

        {data.length > 0 ? (
          <ul className="space-y-8 mb-12">
            {data.map((review) => (
              <li key={review.id}>
                <ReviewCard review={review} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-center text-gray-500 mb-12">
            Тут ще немає відгуків. Замовляли в нас роботу? Розкажіть, як усе пройшло.
          </p>
        )}

        <ReviewForm />

        <div className="mt-8 text-center text-sm text-gray-600">
          <a
            href={siteConfig.googleReviewsUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center justify-center gap-2 min-h-11 text-primary font-semibold hover:text-primary-dark transition-colors"
          >
            Наш профіль і відгуки в Google
            <ExternalLink className="w-4 h-4" aria-hidden="true" />
          </a>
        </div>
      </div>
    </section>
  );
}
