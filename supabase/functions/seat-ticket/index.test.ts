import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

type Answer = { data: unknown; error: { code?: string; message: string } | null };
const db = vi.hoisted(() => ({ player: { data: null, error: null } as Answer, seats: { data: [], error: null } as Answer, inserted: [] as unknown[] }));
vi.mock('jsr:@supabase/functions-js/edge-runtime.d.ts', () => ({}));
vi.mock('jsr:@supabase/supabase-js@2', () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: 'player-1' } } }) },
    from: (table: string) => ({
      select: () => ({ eq: () => (table === 'gomoku_users' ? { maybeSingle: async () => db.player } : Promise.resolve(db.seats)) }),
      insert: async (row: unknown) => { db.inserted.push(row); return { error: null }; },
    }),
  }),
}));

let handler!: (req: Request) => Promise<Response>;
vi.stubGlobal('Deno', { env: { get: () => 'x' }, serve: (fn: typeof handler) => { handler = fn; } });
await import('./index');
afterAll(() => vi.unstubAllGlobals());

const ask = () => handler(new Request('http://localhost/seat-ticket', {
  method: 'POST',
  headers: { Authorization: 'Bearer x' },
  body: JSON.stringify({ gameId: 'game-0001', seat: 'X', roomId: 'ROOM01' }),
}));

beforeEach(() => {
  db.player = { data: { uid: 'player-1' }, error: null };
  db.seats = { data: [], error: null };
  db.inserted = [];
});

describe('seat-ticket', () => {
  it('writes a ticket for a registered player', async () => {
    expect((await ask()).status).toBe(200);
    expect(db.inserted).toMatchObject([{ uid: 'player-1', seat: 'X' }]);
  });

  it('answers 500, not a refusal, when the player or the seats cannot be read', async () => {
    db.player = { data: null, error: { message: 'timeout' } };
    expect((await ask()).status).toBe(500);
    db.player = { data: { uid: 'player-1' }, error: null };
    db.seats = { data: null, error: { message: 'timeout' } };
    expect((await ask()).status).toBe(500);
    expect(db.inserted).toEqual([]);
  });

  it('refuses a player who is not registered', async () => {
    db.player = { data: null, error: null };
    const answer = await ask();
    expect([answer.status, (await answer.json()).code]).toEqual([403, 'caller_not_rated']);
  });
});
