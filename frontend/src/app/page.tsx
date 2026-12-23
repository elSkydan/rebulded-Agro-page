import { Navbar } from '@/components/layout/Navbar';
import { Footer } from '@/components/layout/Footer';
import { Hero } from '@/components/sections/Hero';
import { HowWeWork } from '@/components/sections/HowWeWork';
import { WorksPreview } from '@/components/sections/WorksPreview';
import { ReviewsPreview } from '@/components/sections/reviews/ReviewsPreview';
import { ExploreMore } from '@/components/sections/ExploreMore';

export default function HomePage() {
  return (
    <>
      <Navbar />
      <main className="flex-1">
        <Hero />
        <HowWeWork />
        <WorksPreview />
        <ReviewsPreview />
        <ExploreMore />
      </main>
      <Footer />
    </>
  );
}
