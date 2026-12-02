import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AdminApp } from './AdminApp';
import { TOKEN_STORAGE_KEY } from '@/lib/admin/token-store';
import { TOKEN, fakeBackend, makeLead, makeWorker } from './fakeBackend';

function leadRow(id: number) {
  return screen.getByRole('listitem', { name: `Заявка #${id}` });
}

function tile(label: string) {
  return screen.getByRole('group', { name: label });
}

beforeEach(() => {
  sessionStorage.clear();
  sessionStorage.setItem(TOKEN_STORAGE_KEY, TOKEN);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AdminApp — leads', () => {
  it('opens on the leads tab with the summary', async () => {
    fakeBackend({ leads: [makeLead()] });
    render(<AdminApp />);

    const tab = await screen.findByRole('tab', { name: 'Заявки' });
    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByRole('heading', { name: 'Заявки (1)' })).toBeTruthy();

    expect(within(tile('Сьогодні')).getByText('4')).toBeTruthy();
    expect(within(tile('Очікують')).getByText('2')).toBeTruthy();
    expect(within(tile('Без виконавця')).getByText('1')).toBeTruthy();
    expect(within(tile('Активні виконавці')).getByText('3')).toBeTruthy();

    expect(await screen.findByRole('heading', { name: 'Воронка та виручка' })).toBeTruthy();
    expect(within(tile('За період')).getByText('20')).toBeTruthy();
    expect(within(tile('Виконані')).getByText('8')).toBeTruthy();
    expect(within(tile('Конверсія прийняття')).getByText('65%')).toBeTruthy();
    expect(within(tile('Виручка')).getByText(/14\s?400 грн/)).toBeTruthy();
    expect(screen.getByLabelText('Період')).toBeTruthy();
  });

  it('reloads funnel when the period changes', async () => {
    const user = userEvent.setup();
    const backend = fakeBackend({ leads: [makeLead()] });
    render(<AdminApp />);
    await screen.findByRole('heading', { name: 'Воронка та виручка' });

    const statsBefore = backend.gets('/api/leads/stats').length;
    await user.selectOptions(screen.getByLabelText('Період'), '30d');

    await waitFor(() => {
      const statsCalls = backend.gets('/api/leads/stats');
      expect(statsCalls.length).toBe(statsBefore + 1);
      expect(statsCalls.at(-1)?.url).toContain('period=30d');
    });
  });

  it('shows the lead details with a callable phone', async () => {
    fakeBackend({
      leads: [makeLead({ comment: 'Ворота зліва', out_of_city: true, worker_name: 'Іван', status: 'assigned' })],
    });
    render(<AdminApp />);
    await screen.findByRole('heading', { name: 'Заявки (1)' });
    const row = leadRow(41);

    expect(within(row).getByText('Олена')).toBeTruthy();
    expect(within(row).getByRole('link', { name: '+380671112233' }).getAttribute('href')).toBe('tel:+380671112233');
    expect(within(row).getByText(/Город \/ оранка/)).toBeTruthy();
    expect(within(row).getByText(/6 сот\./)).toBeTruthy();
    expect(within(row).getByText(/1\s800 грн/)).toBeTruthy();
    expect(within(row).getByText(/Харків/)).toBeTruthy();
    expect(within(row).getByText(/за містом/)).toBeTruthy();
    expect(within(row).getByText(/Іван/)).toBeTruthy();
    expect(within(row).getByText(/Ворота зліва/)).toBeTruthy();
    expect(within(row).getByText('Призначена')).toBeTruthy();
    // 12:05 UTC is 14:05 in Kyiv (EET, November).
    expect(within(row).getByText(/11\.11 14:05/)).toBeTruthy();
  });

  it('does not show a stale worker name on unassigned leads', async () => {
    fakeBackend({
      leads: [makeLead({ status: 'unassigned', worker_id: 9, worker_name: 'Skydan Konstantin' })],
      stats: { total_leads: 3, active_workers: 1, pending_leads: 0, unassigned_leads: 2, today_leads: 3 },
    });
    render(<AdminApp />);
    await screen.findByRole('heading', { name: 'Заявки (1)' });
    const row = leadRow(41);
    expect(within(row).getByText('Без виконавця')).toBeTruthy();
    expect(within(row).getByText(/Виконавець:\s*—/)).toBeTruthy();
    expect(within(row).queryByText(/Skydan/)).toBeNull();
    expect(within(tile('Без виконавця')).getByText('2')).toBeTruthy();
    expect(within(tile('Сьогодні')).getByText('3')).toBeTruthy();
  });

  it('shows an empty state', async () => {
    fakeBackend();
    render(<AdminApp />);
    expect(await screen.findByText('Заявок немає')).toBeTruthy();
  });

  it('filters by status through the API', async () => {
    const backend = fakeBackend({
      leads: [makeLead(), makeLead({ id: 42, status: 'unassigned' })],
    });
    const user = userEvent.setup();
    render(<AdminApp />);
    await screen.findByRole('heading', { name: 'Заявки (2)' });

    await user.selectOptions(screen.getByLabelText('Статус'), 'Без виконавця');

    expect(await screen.findByRole('heading', { name: 'Заявки (1)' })).toBeTruthy();
    expect(leadRow(42)).toBeTruthy();
    expect(screen.queryByRole('listitem', { name: 'Заявка #41' })).toBeNull();
    expect(backend.gets('/api/leads?').at(-1)?.url).toBe('/api/leads?status=unassigned&limit=50&offset=0');
  });

  it('cancels a lead after confirmation and refreshes the summary', async () => {
    const backend = fakeBackend({ leads: [makeLead()] });
    const user = userEvent.setup();
    render(<AdminApp />);
    await screen.findByRole('heading', { name: 'Заявки (1)' });
    const statsCallsBefore = backend.gets('/api/leads/stats').length;

    await user.click(within(leadRow(41)).getByRole('button', { name: 'Скасувати' }));
    expect(backend.mutating()).toEqual([]);
    expect(within(leadRow(41)).getByText('Скасувати заявку #41?')).toBeTruthy();

    await user.click(within(leadRow(41)).getByRole('button', { name: 'Так' }));

    await waitFor(() => expect(within(leadRow(41)).getByText('Скасована')).toBeTruthy());
    expect(backend.mutating()).toEqual([{ method: 'PATCH', url: '/api/leads/41/cancel', body: undefined }]);
    await waitFor(() => expect(backend.gets('/api/leads/stats').length).toBe(statsCallsBefore + 1));
    expect(within(leadRow(41)).queryByRole('button', { name: 'Скасувати' })).toBeNull();
  });

  it('keeps the lead when the confirmation is declined', async () => {
    const backend = fakeBackend({ leads: [makeLead()] });
    const user = userEvent.setup();
    render(<AdminApp />);
    await screen.findByRole('heading', { name: 'Заявки (1)' });
    await user.click(within(leadRow(41)).getByRole('button', { name: 'Скасувати' }));
    await user.click(within(leadRow(41)).getByRole('button', { name: 'Ні' }));
    expect(within(leadRow(41)).getByText('Нова')).toBeTruthy();
    expect(backend.mutating()).toEqual([]);
  });

  it('offers no cancel for leads that are already in progress or closed', async () => {
    fakeBackend({
      leads: [makeLead({ id: 1, status: 'accepted' }), makeLead({ id: 2, status: 'completed' })],
    });
    render(<AdminApp />);
    await screen.findByRole('heading', { name: 'Заявки (2)' });
    expect(within(leadRow(1)).queryByRole('button', { name: 'Скасувати' })).toBeNull();
    expect(within(leadRow(2)).queryByRole('button', { name: 'Скасувати' })).toBeNull();
  });

  it('assigns a lead to a worker and refreshes the summary', async () => {
    const backend = fakeBackend({
      leads: [makeLead({ status: 'unassigned' })],
      workers: [
        makeWorker({ id: 2, name: 'Петро', city_id: 2, city_name: 'Мерефа', is_active: true }),
        makeWorker({ id: 1, name: 'Іван', city_id: 1, city_name: 'Харків', is_active: true }),
        makeWorker({ id: 3, name: 'Олег', city_id: 1, city_name: 'Харків', is_active: false }),
      ],
      stats: { total_leads: 37, active_workers: 2, pending_leads: 2, unassigned_leads: 1, today_leads: 4 },
    });
    const user = userEvent.setup();
    render(<AdminApp />);
    await screen.findByRole('heading', { name: 'Заявки (1)' });
    const statsCallsBefore = backend.gets('/api/leads/stats').length;

    await user.click(within(leadRow(41)).getByRole('button', { name: 'Призначити' }));
    const select = await within(leadRow(41)).findByRole('combobox');
    // Same-city active first: Іван before Петро; inactive Олег still listed but disabled.
    expect(Array.from(select.querySelectorAll('option')).map((o) => o.textContent)).toEqual([
      'Іван (Харків) · Мотоблок',
      'Петро (Мерефа) · Мотоблок',
      'Олег (Харків) · Мотоблок — неактивний',
    ]);
    expect((select as HTMLSelectElement).value).toBe('1');

    await user.click(within(leadRow(41)).getByRole('button', { name: 'Призначити' }));

    await waitFor(() => expect(within(leadRow(41)).getByText('Призначена')).toBeTruthy());
    expect(within(leadRow(41)).getByText(/Іван/)).toBeTruthy();
    expect(backend.mutating()).toEqual([
      { method: 'POST', url: '/api/leads/41/assign', body: { worker_id: 1 } },
    ]);
    await waitFor(() => expect(backend.gets('/api/leads/stats').length).toBe(statsCallsBefore + 1));
    expect(within(tile('Без виконавця')).getByText('0')).toBeTruthy();
  });

  it('hides assign for accepted / completed leads', async () => {
    fakeBackend({
      leads: [makeLead({ id: 1, status: 'accepted' }), makeLead({ id: 2, status: 'completed' })],
    });
    render(<AdminApp />);
    await screen.findByRole('heading', { name: 'Заявки (2)' });
    expect(within(leadRow(1)).queryByRole('button', { name: 'Призначити' })).toBeNull();
    expect(within(leadRow(2)).queryByRole('button', { name: 'Призначити' })).toBeNull();
  });

  it('marks an accepted lead as completed from the admin row', async () => {
    const backend = fakeBackend({
      leads: [makeLead({ status: 'accepted', worker_id: 1, worker_name: 'Іван' })],
    });
    const user = userEvent.setup();
    render(<AdminApp />);
    await screen.findByRole('heading', { name: 'Заявки (1)' });

    await user.click(within(leadRow(41)).getByRole('button', { name: 'Виконано' }));

    await waitFor(() => expect(within(leadRow(41)).getByText('Виконана')).toBeTruthy());
    expect(backend.mutating()).toEqual([
      { method: 'PATCH', url: '/api/leads/41/complete', body: undefined },
    ]);
    expect(within(leadRow(41)).queryByRole('button', { name: 'Виконано' })).toBeNull();
  });

  it('hides the current assignee in the picker and labels dismiss as Закрити', async () => {
    fakeBackend({
      leads: [
        makeLead({
          status: 'assigned',
          worker_id: 1,
          worker_name: 'Іван',
        }),
      ],
      workers: [
        makeWorker({ id: 1, name: 'Іван', city_id: 1, city_name: 'Харків', is_active: true }),
        makeWorker({ id: 2, name: 'Петро', city_id: 1, city_name: 'Харків', is_active: true }),
      ],
    });
    const user = userEvent.setup();
    render(<AdminApp />);
    await screen.findByRole('heading', { name: 'Заявки (1)' });

    await user.click(within(leadRow(41)).getByRole('button', { name: 'Призначити' }));
    const select = await within(leadRow(41)).findByRole('combobox');
    expect(Array.from(select.querySelectorAll('option')).map((o) => o.textContent)).toEqual([
      'Петро (Харків) · Мотоблок',
    ]);
    expect(within(leadRow(41)).getByRole('button', { name: 'Закрити' })).toBeTruthy();
    expect(within(leadRow(41)).queryByRole('button', { name: 'Скасувати' })).toBeNull();
  });

  it('shows assign errors in Ukrainian next to the picker', async () => {
    fakeBackend({
      leads: [makeLead({ status: 'assigned', worker_id: 1, worker_name: 'Іван' })],
      workers: [
        makeWorker({ id: 1, name: 'Іван', city_id: 1, city_name: 'Харків', is_active: true }),
        makeWorker({ id: 2, name: 'Петро', city_id: 1, city_name: 'Харків', is_active: true }),
      ],
    });
    const user = userEvent.setup();
    render(<AdminApp />);
    await screen.findByRole('heading', { name: 'Заявки (1)' });

    const originalFetch = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/assign') && init?.method === 'POST') {
          return new Response(
            JSON.stringify({
              error: 'Lead is already assigned to this worker',
              code: 'ALREADY_ASSIGNED',
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return originalFetch(input, init);
      }),
    );

    await user.click(within(leadRow(41)).getByRole('button', { name: 'Призначити' }));
    await within(leadRow(41)).findByRole('combobox');
    await user.click(within(leadRow(41)).getByRole('button', { name: 'Призначити' }));

    expect(
      await within(leadRow(41)).findByText('Ця заявка вже призначена цьому виконавцю'),
    ).toBeTruthy();
    expect(screen.queryByText('Lead is already assigned to this worker')).toBeNull();
  });

  it('loads more pages on demand', async () => {
    const leads = Array.from({ length: 55 }, (_, i) => makeLead({ id: i + 1 }));
    fakeBackend({ leads });
    const user = userEvent.setup();
    render(<AdminApp />);
    await screen.findByRole('heading', { name: 'Заявки (55)' }, { timeout: 10_000 });
    expect(screen.getAllByRole('listitem', { name: /Заявка #/ })).toHaveLength(50);

    await user.click(screen.getByRole('button', { name: 'Показати ще' }));

    await waitFor(() => expect(screen.getAllByRole('listitem', { name: /Заявка #/ })).toHaveLength(55));
    expect(screen.queryByRole('button', { name: 'Показати ще' })).toBeNull();
  }, 15_000);
});
