import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AdminApp } from './AdminApp';
import { TOKEN_STORAGE_KEY } from '@/lib/admin/token-store';
import { TOKEN, fakeBackend, makeReview } from './fakeBackend';

async function renderReviews() {
  const user = userEvent.setup();
  render(<AdminApp />);
  await user.click(await screen.findByRole('tab', { name: 'Відгуки' }));
  return user;
}

beforeEach(() => {
  sessionStorage.setItem(TOKEN_STORAGE_KEY, TOKEN);
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

describe('AdminApp — reviews', () => {
  it('previews a pending review and publishes it', async () => {
    const backend = fakeBackend({ reviews: [makeReview()] });
    const user = await renderReviews();
    const item = await screen.findByRole('listitem', { name: 'Відгук: Марія' });
    expect(within(item).getByText(/трава була вище пояса/)).toBeTruthy();
    expect(within(item).getByRole('img', { name: 'Оцінка 4 з 5' })).toBeTruthy();

    await user.click(within(item).getByRole('button', { name: 'Опублікувати' }));
    expect(await screen.findByText('Нових відгуків немає')).toBeTruthy();
    expect(backend.mutating()).toEqual([{ method: 'PATCH', url: '/api/reviews/7/publish', body: undefined }]);

    await user.click(screen.getByRole('button', { name: 'Опубліковані' }));
    const published = await screen.findByRole('listitem', { name: 'Відгук: Марія' });
    expect(within(published).queryByRole('button', { name: 'Опублікувати' })).toBeNull();
    expect(within(published).getByRole('button', { name: 'Видалити' })).toBeTruthy();
  });

  it('deletes only after confirmation', async () => {
    const backend = fakeBackend({ reviews: [makeReview()] });
    const user = await renderReviews();
    await user.click(await screen.findByRole('button', { name: 'Видалити' }));
    await user.click(screen.getByRole('button', { name: 'Ні' }));
    expect(backend.mutating()).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'Видалити' }));
    await user.click(screen.getByRole('button', { name: 'Так, видалити' }));
    expect(await screen.findByText('Відгук видалено')).toBeTruthy();
    expect(backend.mutating()).toEqual([{ method: 'DELETE', url: '/api/reviews/7', body: undefined }]);
  });

  it('keeps the review on screen when publishing fails', async () => {
    fakeBackend({ reviews: [makeReview()], failWith: { status: 500, body: { error: 'Database error' } } });
    const user = await renderReviews();
    await user.click(await screen.findByRole('button', { name: 'Опублікувати' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('listitem', { name: 'Відгук: Марія' })).toBeTruthy();
  });
});
