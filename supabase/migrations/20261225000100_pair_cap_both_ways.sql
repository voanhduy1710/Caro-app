-- What: finalize_due_match_claims again, with one rule changed. Once either of
--   two players has gained PAIR_DAILY_GAIN_CAP (60) from the other on a UTC day,
--   their further games that day are recorded unrated for BOTH: no gain and no
--   loss. The game that reaches the cap still counts for what is left of it.
--   Everything else in the function is as in 20261118000400_rated_match_limits.sql.
-- Why: until now only the winner's own gain was looked at. The player at the
--   cap won nothing more, but still lost points on a defeat, and the other
--   player still gained them. Owner's decision of 2026-12-25: no gain and no
--   loss until the next day, for both.
-- Constants (keep in step with supabase/functions/submit-match/rules.ts):
--   PAIR_DAILY_RATED_LIMIT 10, PAIR_DAILY_GAIN_CAP 60, MIN_RATED_MOVES 9,
--   MIN_RATED_SECONDS 20.
-- When: after 20261118000400, together with the submit-match that has the same
--   rule (applyPairLimits in rules.ts), in either order. Between the two, a
--   result reported by its loser follows submit-match and a claim follows this
--   function, so for those minutes the old rule may still apply to one of them;
--   nothing fails. The website needs no change for it.
-- Data: no table, column, grant or existing row changes.
-- Rollback: re-run the finalize_due_match_claims definition from
--   20261118000400_rated_match_limits.sql.

create or replace function public.finalize_due_match_claims()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  -- Keep in step with supabase/functions/submit-match/rules.ts.
  pair_daily_rated_limit constant integer := 10;
  pair_daily_gain_cap constant integer := 60;
  min_rated_moves constant integer := 9;
  min_rated_seconds constant integer := 20;

  due record;
  claim public.gomoku_match_claims%rowtype;
  winners text[];
  u1 public.gomoku_users%rowtype;
  u2 public.gomoku_users%rowtype;
  has1 boolean;
  has2 boolean;
  score1 numeric;
  d1 integer;
  d2 integer;
  bonus integer;
  seat_count integer;
  ticket_count integer;
  first_ticket_at timestamptz;
  stats record;
  room integer;
  reason text;
  inserted_id text;
  finalized integer := 0;
begin
  for due in
    select distinct game_id
    from public.gomoku_match_claims
    where status = 'pending' and confirm_after <= now()
  loop
    -- Serialise with any other finaliser working on the same game.
    perform 1 from public.gomoku_match_claims where game_id = due.game_id for update;

    -- The loser already conceded through submit-match: nothing left to apply.
    if exists (select 1 from public.gomoku_matches where game_id = due.game_id) then
      update public.gomoku_match_claims set status = 'superseded'
        where game_id = due.game_id and status = 'pending';
      continue;
    end if;

    -- Claims that disagree, or any dispute, and the game counts for nobody.
    select array_agg(distinct winner_uid) into winners
      from public.gomoku_match_claims
      where game_id = due.game_id and status in ('pending', 'disputed');
    if coalesce(array_length(winners, 1), 0) <> 1 or winners[1] = 'DISPUTED' then
      update public.gomoku_match_claims set status = 'disputed'
        where game_id = due.game_id and status = 'pending';
      continue;
    end if;

    select * into claim from public.gomoku_match_claims
      where game_id = due.game_id and status = 'pending'
      order by created_at
      limit 1;
    if not found then
      continue;
    end if;

    select * into u1 from public.gomoku_users where uid = claim.player1_uid;
    has1 := found;
    select * into u2 from public.gomoku_users where uid = claim.player2_uid;
    has2 := found;

    -- Both players seated in this game on opposite seats, both registered,
    -- and a game of some length. Claims written by an older submit-match were
    -- not checked for this, so it is checked here for every claim.
    select count(*), count(distinct seat), min(created_at)
      into ticket_count, seat_count, first_ticket_at
      from public.gomoku_game_seats
      where game_id = claim.game_id and uid in (claim.player1_uid, claim.player2_uid);
    if not has1 or not has2 or ticket_count <> 2 or seat_count <> 2
      or claim.created_at < first_ticket_at + make_interval(secs => min_rated_seconds)
      or (claim.move_count is not null and claim.move_count < min_rated_moves)
      or (claim.duration_ms is not null and claim.duration_ms < min_rated_seconds * 1000)
    then
      update public.gomoku_match_claims set status = 'disputed'
        where game_id = due.game_id and status = 'pending';
      continue;
    end if;

    score1 := case
      when claim.winner_uid = 'DRAW' then 0.5
      when claim.winner_uid = claim.player1_uid then 1
      else 0
    end;
    d1 := floor(32 * (score1 - 1 / (1 + power(10::numeric, (coalesce(u2.elo, 1200) - coalesce(u1.elo, 1200))::numeric / 400))) + 0.5);
    d2 := floor(32 * ((1 - score1) - 1 / (1 + power(10::numeric, (coalesce(u1.elo, 1200) - coalesce(u2.elo, 1200))::numeric / 400))) + 0.5);
    -- At least 1 point either way on a decisive game, before any double-down bonus.
    if score1 = 1 then
      d1 := greatest(d1, 1);
      d2 := least(d2, -1);
    elsif score1 = 0 then
      d1 := least(d1, -1);
      d2 := greatest(d2, 1);
    end if;

    -- A double down counts only when both players consented through their own
    -- session, exactly as submit-match decides it.
    bonus := 0;
    if claim.winner_uid <> 'DRAW' and (
      select count(*) from public.gomoku_game_seats
      where game_id = claim.game_id and double_down
        and uid in (claim.player1_uid, claim.player2_uid)
    ) = 2 then
      bonus := 20;
    end if;
    d1 := d1 + case when score1 = 1 then bonus else -bonus end;
    d2 := d2 + case when score1 = 0 then bonus else -bonus end;

    -- Per-pair daily limits, as applyPairLimits in rules.ts.
    reason := null;
    select * into stats from public.gomoku_pair_day_stats(claim.player1_uid, claim.player2_uid);
    if stats.rated_games >= pair_daily_rated_limit then
      reason := 'pair_daily_limit';
    elsif stats.gained_a >= pair_daily_gain_cap or stats.gained_b >= pair_daily_gain_cap then
      -- Whoever reached it, the game counts for neither: no gain and no loss.
      reason := 'pair_gain_cap';
    elsif d1 > pair_daily_gain_cap - stats.gained_a then
      room := pair_daily_gain_cap - stats.gained_a;
      d1 := room;
      d2 := greatest(d2, -room);
    elsif d2 > pair_daily_gain_cap - stats.gained_b then
      room := pair_daily_gain_cap - stats.gained_b;
      d2 := room;
      d1 := greatest(d1, -room);
    end if;
    if reason is not null then
      d1 := 0;
      d2 := 0;
    end if;

    inserted_id := null;
    insert into public.gomoku_matches (
      mode, board_size, winner_uid, player1_uid, player1_name, player2_uid, player2_name,
      elo_delta_player1, elo_delta_player2, "timestamp", game_id, seat_log,
      moves_count, duration_seconds, unrated_reason
    ) values (
      claim.mode, claim.board_size, claim.winner_uid,
      claim.player1_uid, coalesce(nullif(btrim(left(u1.display_name, 40)), ''), 'Player 1'),
      claim.player2_uid, coalesce(nullif(btrim(left(u2.display_name, 40)), ''), 'Player 2'),
      d1, d2, now(), claim.game_id, claim.seat_log,
      claim.move_count, case when claim.duration_ms is null then null else round(claim.duration_ms / 1000.0)::integer end,
      reason
    )
    on conflict (game_id) do nothing
    returning id into inserted_id;

    -- An unrated game is on record for history only: no W/L/D, no streak.
    if inserted_id is not null and reason is null then
      update public.gomoku_users set
        elo = greatest(100, coalesce(u1.elo, 1200) + d1),
        wins = coalesce(u1.wins, 0) + case when claim.winner_uid = claim.player1_uid then 1 else 0 end,
        losses = coalesce(u1.losses, 0) + case when claim.winner_uid not in (claim.player1_uid, 'DRAW') then 1 else 0 end,
        draws = coalesce(u1.draws, 0) + case when claim.winner_uid = 'DRAW' then 1 else 0 end,
        streak = case
          when claim.winner_uid = 'DRAW' then 0
          when claim.winner_uid = claim.player1_uid then greatest(coalesce(u1.streak, 0), 0) + 1
          else least(coalesce(u1.streak, 0), 0) - 1
        end,
        updated_at = now()
      where uid = claim.player1_uid;
      update public.gomoku_users set
        elo = greatest(100, coalesce(u2.elo, 1200) + d2),
        wins = coalesce(u2.wins, 0) + case when claim.winner_uid = claim.player2_uid then 1 else 0 end,
        losses = coalesce(u2.losses, 0) + case when claim.winner_uid not in (claim.player2_uid, 'DRAW') then 1 else 0 end,
        draws = coalesce(u2.draws, 0) + case when claim.winner_uid = 'DRAW' then 1 else 0 end,
        streak = case
          when claim.winner_uid = 'DRAW' then 0
          when claim.winner_uid = claim.player2_uid then greatest(coalesce(u2.streak, 0), 0) + 1
          else least(coalesce(u2.streak, 0), 0) - 1
        end,
        updated_at = now()
      where uid = claim.player2_uid;
    end if;
    if inserted_id is not null then
      finalized := finalized + 1;
    end if;

    update public.gomoku_match_claims set status = 'final'
      where game_id = due.game_id and status = 'pending';
  end loop;

  return finalized;
end;
$$;

revoke all on function public.finalize_due_match_claims() from public;
grant execute on function public.finalize_due_match_claims() to anon, authenticated, service_role;
