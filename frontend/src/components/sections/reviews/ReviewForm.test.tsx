import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ReviewForm } from './ReviewForm';

const TEXT = 'Усе зробили швидко й акуратно.';

/** Token endpoint + a scripted list of answers for successive submissions. */
function stubApi(answers: { status: number; body: object }[]) {
  const sent: Record<string, unknown>[] = [];
  let tokens = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/reviews/form-token') {
        return Response.json({ token: `token-${++tokens}`, min_age_ms: 0 });
      }
      sent.push(JSON.parse(String(init?.body)));
      const { status, body } = answers.shift()!;
      return Response.json(body, { status });
    }),
  );
  return sent;
}

async function fillAndSend() {
  const user = userEvent.setup();
  render(<ReviewForm />);
  await user.click(screen.getByRole('radio', { name: '5 з 5' }));
  await user.type(screen.getByLabelText("Ваше ім'я"), 'Ігор');
  await user.type(screen.getByLabelText('Відгук'), TEXT);
  await user.click(screen.getByRole('button', { name: 'Надіслати відгук' }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ReviewForm', () => {
  it('sends the review and says it awaits moderation', async () => {
    const sent = stubApi([{ status: 201, body: { status: 'pending' } }]);
    await fillAndSend();
    expect(await screen.findByText('Дякуємо за відгук!')).toBeTruthy();
    expect(sent).toEqual([
      { name: 'Ігор', rating: 5, service_type: null, text: TEXT, website: '', token: 'token-1' },
    ]);
  });

  it('does not send an incomplete form', async () => {
    const sent = stubApi([]);
    const user = userEvent.setup();
    render(<ReviewForm />);
    await user.click(screen.getByRole('button', { name: 'Надіслати відгук' }));
    expect(screen.getAllByRole('alert')).toHaveLength(3);
    expect(sent).toEqual([]);
  });

  it('renews an expired token once without bothering the visitor', async () => {
    const sent = stubApi([
      { status: 400, body: { code: 'TOKEN_EXPIRED' } },
      { status: 201, body: { status: 'pending' } },
    ]);
    await fillAndSend();
    expect(await screen.findByText('Дякуємо за відгук!')).toBeTruthy();
    expect(sent.map((s) => s.token)).toEqual(['token-1', 'token-2']);
  });

  it('keeps the text and explains a limit', async () => {
    stubApi([{ status: 429, body: { code: 'DAILY_LIMIT' } }]);
    await fillAndSend();
    expect(await screen.findByText(/можна буде залишити завтра/)).toBeTruthy();
    expect(screen.getByLabelText('Відгук')).toHaveProperty('value', TEXT);
  });
});
