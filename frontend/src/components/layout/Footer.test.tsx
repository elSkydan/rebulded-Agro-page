import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
}));
// Static PNG imports have no dimensions under Vitest; the logo is irrelevant to these tests.
vi.mock('next/image', () => ({
  default: ({ alt }: { alt: string }) => <span role="img" aria-label={alt} />,
}));

import { Footer } from './Footer';
import { siteConfig } from '@/lib/config';

afterEach(cleanup);

describe('Footer legal details', () => {
  it('shows the FOP name, РНОКПП and city', () => {
    const { container } = render(<Footer />);
    const text = container.textContent ?? '';
    expect(text).toContain(siteConfig.legal.entityName);
    expect(text).toContain(`РНОКПП: ${siteConfig.legal.edrpou}`);
    expect(text).toContain(siteConfig.legal.address);
  });

  it('has a 10-digit РНОКПП and no placeholder text', () => {
    expect(siteConfig.legal.edrpou).toMatch(/^\d{10}$/);
    const text = render(<Footer />).container.textContent ?? '';
    for (const stub of ['чернетка', '0000000000', 'уточнюється', 'ЄДРПОУ']) {
      expect(text).not.toContain(stub);
    }
  });
});
