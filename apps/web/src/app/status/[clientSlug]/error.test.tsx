import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import StatusError from './error';

afterEach(() => vi.useRealTimers());

describe('status page error (S21, D-084 item 10)', () => {
  it('is the neutral unavailable page, with an h1, and re-fetches every minute', () => {
    vi.useFakeTimers();
    const retry = vi.fn();
    render(<StatusError error={new Error('db down')} retry={retry} />);
    expect(
      screen.getByRole('heading', { level: 1, name: 'Live status temporarily unavailable' }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/db down/)).toBeNull();
    vi.advanceTimersByTime(60_000);
    expect(retry).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(retry).toHaveBeenCalledTimes(2);
  });
});
