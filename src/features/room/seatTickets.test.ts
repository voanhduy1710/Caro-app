import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SeatTicketOutcome } from '../history/historyService';
import { createSeatTickets, SEAT_NOTICE_AFTER_MS, SEAT_RETRY_MS } from './seatTickets';
import type { SeatNotice, SeatRequest } from './seatTickets';

const request: SeatRequest = { gameId: 'game-0001', seat: 'X', roomId: 'ROOM01', doubleDown: false };

const setup = (answers: Array<SeatTicketOutcome | 'never'>) => {
  const asked: SeatRequest[] = [];
  const notices: Array<SeatNotice | null> = [];
  const onSaved = vi.fn();
  const tickets = createSeatTickets({
    ask: (r) => {
      asked.push(r);
      const answer = answers.shift() ?? { status: 'failed', why: 'timeout' };
      return answer === 'never' ? new Promise(() => {}) : Promise.resolve(answer);
    },
    onNotice: (_gameId, notice) => notices.push(notice),
    onSaved,
  });
  return { tickets, asked, notices, onSaved };
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('seat tickets', () => {
  it('asks once for a ticket the server writes', async () => {
    const { tickets, asked, notices, onSaved } = setup([{ status: 'ok' }]);
    expect(tickets.want(request)).toBe(true);
    await vi.advanceTimersByTimeAsync(SEAT_NOTICE_AFTER_MS);
    expect(tickets.want(request)).toBe(false);
    expect(asked).toHaveLength(1);
    expect(onSaved).toHaveBeenCalledOnce();
    expect(notices).toEqual([null]);
    expect(tickets.ageMs('game-0001', 'X')).toBe(SEAT_NOTICE_AFTER_MS);
  });

  it('stops at a final refusal and says so at once', async () => {
    const { tickets, asked, notices } = setup([{ status: 'refused', code: 'seat_taken' }]);
    tickets.want(request);
    await vi.advanceTimersByTimeAsync(0);
    expect(notices).toEqual(['refused']);
    await vi.advanceTimersByTimeAsync(SEAT_NOTICE_AFTER_MS);
    expect(tickets.want(request)).toBe(false);
    expect(await tickets.settle(request)).toBe('refused');
    expect(asked).toHaveLength(1);
  });

  it('asks again only after a pause, however often the room changes', async () => {
    const { tickets, asked } = setup([]);
    for (let i = 0; i < 10; i += 1) {
      expect(tickets.want(request)).toBe(true);
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(asked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(SEAT_RETRY_MS);
    tickets.want(request);
    expect(asked).toHaveLength(2);
  });

  it('warns after a while without a ticket, and takes the warning back when it comes', async () => {
    const { tickets, notices } = setup([{ status: 'failed', why: 'http_500' }, { status: 'ok' }]);
    tickets.want(request);
    await vi.advanceTimersByTimeAsync(SEAT_NOTICE_AFTER_MS);
    expect(notices).toEqual(['waiting']);
    tickets.want(request);
    await vi.advanceTimersByTimeAsync(0);
    expect(notices).toEqual(['waiting', null]);
  });

  it('asks one last time when the game is over', async () => {
    const late = setup([{ status: 'failed', why: 'timeout' }, { status: 'ok' }]);
    late.tickets.want(request);
    await vi.advanceTimersByTimeAsync(0);
    expect(await late.tickets.settle(request)).toBe('held');
    const never = setup([]);
    expect(await never.tickets.settle(request)).toBe('missing');
  });

  it('asks again to record a double down, and keeps the ticket if that is refused', async () => {
    const { tickets, asked, notices } = setup([{ status: 'ok' }, { status: 'refused', code: 'http_400' }]);
    tickets.want(request);
    await vi.advanceTimersByTimeAsync(0);
    expect(tickets.want({ ...request, doubleDown: true })).toBe(true);
    await vi.advanceTimersByTimeAsync(SEAT_RETRY_MS);
    tickets.want({ ...request, doubleDown: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(asked[1]?.doubleDown).toBe(true);
    expect(notices).not.toContain('refused');
    expect(await tickets.settle(request)).toBe('held');
  });
});
