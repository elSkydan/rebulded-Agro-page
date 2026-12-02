import { describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach } from 'vitest';
import { FunnelStats } from './LeadsPanel';
import { makeFunnel } from './fakeBackend';

afterEach(() => cleanup());

describe('FunnelStats', () => {
  it('shows em dash for null conversions', () => {
    render(
      <FunnelStats
        period="today"
        onPeriodChange={() => {}}
        loaded
        funnel={makeFunnel({
          period: 'today',
          total: 0,
          reached_accepted: 0,
          conversion_accepted: null,
          conversion_completed: null,
          completed_revenue: 0,
          by_service: [],
        })}
      />,
    );

    expect(within(screen.getByRole('group', { name: 'Конверсія прийняття' })).getByText('—')).toBeTruthy();
    expect(within(screen.getByRole('group', { name: 'Конверсія виконання' })).getByText('—')).toBeTruthy();
  });

  it('notifies when the period changes', async () => {
    const user = userEvent.setup();
    const onPeriodChange = vi.fn();
    render(
      <FunnelStats period="7d" onPeriodChange={onPeriodChange} loaded funnel={makeFunnel()} />,
    );

    await user.selectOptions(screen.getByLabelText('Період'), 'all');
    expect(onPeriodChange).toHaveBeenCalledWith('all');
  });
});
