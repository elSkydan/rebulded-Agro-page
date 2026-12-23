import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { getPublishedReviews } from '@/lib/reviews.server';
import { ReviewCard } from './ReviewCard';

/** Homepage teaser: three latest reviews. Hidden until something is published. */
export async function ReviewsPreview() {
  const { data } = await getPublishedReviews();
  if (data.length === 0) return null;

  return (
    <section id="reviews-preview" className="py-16 sm:py-20 bg-white">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="text-center mb-12">
          <span className="inline-block bg-white border border-gray-200 text-gray-600 text-sm font-medium px-4 py-1.5 rounded-full mb-4">
            Відгуки
          </span>
          <h2 className="text-3xl sm:text-4xl font-bold text-gray-900">Що кажуть клієнти</h2>
        </div>

        <ul className="flex flex-wrap justify-center gap-8 mb-10">
          {data.slice(0, 3).map((review) => (
            <li key={review.id} className="w-full md:w-[calc(33.333%-1.5rem)]">
              <ReviewCard review={review} />
            </li>
          ))}
        </ul>

        <div className="text-center">
          <Link
            href="/reviews"
            className="inline-flex items-center gap-2 text-primary font-semibold hover:text-primary-dark transition-colors"
          >
            Усі відгуки та форма
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
          </Link>
        </div>
      </div>
    </section>
  );
}
