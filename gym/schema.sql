-- Workout Tracker schema (Supabase project: dpsikmvqgxmdkkiyowgs)
-- No sign-in by design: the page is unlisted and the publishable key has
-- full read/write on these four tables only.

create table if not exists public.workouts (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  day text,
  note text,
  position int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.exercises (
  id uuid primary key default gen_random_uuid(),
  workout_id uuid not null references public.workouts(id) on delete cascade,
  name text not null,
  sets int not null default 3,
  rep_min int,
  rep_max int,
  rest_seconds int not null default 120,
  position int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.sessions (
  id uuid primary key default gen_random_uuid(),
  workout_id uuid references public.workouts(id) on delete set null,
  workout_name text not null,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);

create table if not exists public.session_sets (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions(id) on delete cascade,
  exercise_id uuid references public.exercises(id) on delete set null,
  exercise_name text not null,
  set_number int not null,
  weight numeric(7,2),
  reps int,
  completed_at timestamptz not null default now()
);

create index if not exists exercises_workout_idx on public.exercises (workout_id, position);
create index if not exists sessions_started_idx on public.sessions (started_at desc);
create index if not exists session_sets_session_idx on public.session_sets (session_id);
create index if not exists session_sets_completed_idx on public.session_sets (completed_at desc);

-- Guard rails: the API is open, so keep rows inside what the page can draw.
alter table public.exercises drop constraint if exists exercises_sets_range;
alter table public.exercises add constraint exercises_sets_range check (sets between 1 and 30);
alter table public.exercises drop constraint if exists exercises_rest_range;
alter table public.exercises add constraint exercises_rest_range check (rest_seconds between 0 and 3600);
alter table public.session_sets drop constraint if exists session_sets_number_range;
alter table public.session_sets add constraint session_sets_number_range check (set_number between 1 and 60);
alter table public.session_sets drop constraint if exists session_sets_reps_range;
alter table public.session_sets add constraint session_sets_reps_range check (reps is null or reps between 0 and 9999);

alter table public.workouts enable row level security;
alter table public.exercises enable row level security;
alter table public.sessions enable row level security;
alter table public.session_sets enable row level security;

grant select, insert, update, delete on public.workouts, public.exercises, public.sessions, public.session_sets to anon, authenticated;

drop policy if exists "open access" on public.workouts;
drop policy if exists "open access" on public.exercises;
drop policy if exists "open access" on public.sessions;
drop policy if exists "open access" on public.session_sets;
create policy "open access" on public.workouts for all to anon, authenticated using (true) with check (true);
create policy "open access" on public.exercises for all to anon, authenticated using (true) with check (true);
create policy "open access" on public.sessions for all to anon, authenticated using (true) with check (true);
create policy "open access" on public.session_sets for all to anon, authenticated using (true) with check (true);

-- Starting routine (only seeds an empty database)
do $$
declare w uuid;
begin
  if exists (select 1 from public.workouts) then return; end if;

  insert into public.workouts (name, day, note, position) values ('Push', 'Mon', 'SoulCycle after', 0) returning id into w;
  insert into public.exercises (workout_id, name, sets, rep_min, rep_max, rest_seconds, position) values
    (w, 'Incline DB press', 3, 6, 10, 150, 0),
    (w, 'Machine or flat press', 3, 6, 10, 150, 1),
    (w, 'Cable fly', 2, 10, 15, 75, 2),
    (w, 'Overhead press', 2, 6, 10, 150, 3),
    (w, 'Lateral raise', 4, 10, 15, 75, 4),
    (w, 'Triceps pushdown', 3, 10, 15, 75, 5);

  insert into public.workouts (name, day, note, position) values ('Pull', 'Wed', null, 1) returning id into w;
  insert into public.exercises (workout_id, name, sets, rep_min, rep_max, rest_seconds, position) values
    (w, 'Lat pulldown or pull-up', 3, 6, 10, 150, 0),
    (w, 'Chest-supported row', 3, 6, 10, 150, 1),
    (w, 'Cable row', 3, 6, 10, 150, 2),
    (w, 'Straight-arm pulldown', 2, 10, 15, 75, 3),
    (w, 'Rear delt fly', 3, 10, 15, 75, 4),
    (w, 'Incline DB curl', 3, 10, 15, 75, 5);

  insert into public.workouts (name, day, note, position) values ('Legs', 'Fri', null, 2) returning id into w;
  insert into public.exercises (workout_id, name, sets, rep_min, rep_max, rest_seconds, position) values
    (w, 'Hack squat or squat', 3, 6, 10, 150, 0),
    (w, 'Leg press', 3, 6, 10, 150, 1),
    (w, 'Leg extension', 2, 10, 15, 75, 2),
    (w, 'RDL', 3, 6, 10, 150, 3),
    (w, 'Leg curl', 3, 10, 15, 75, 4),
    (w, 'Calf raise', 4, 10, 15, 75, 5);

  insert into public.workouts (name, day, note, position) values ('Arms', 'Sat', null, 3) returning id into w;
  insert into public.exercises (workout_id, name, sets, rep_min, rep_max, rest_seconds, position) values
    (w, 'Cable curl', 3, 10, 15, 75, 0),
    (w, 'Preacher curl', 3, 10, 15, 75, 1),
    (w, 'Hammer curl', 3, 10, 15, 75, 2),
    (w, 'Overhead cable extension', 3, 10, 15, 75, 3),
    (w, 'Skullcrusher', 3, 8, 12, 90, 4),
    (w, 'Pushdown', 3, 10, 15, 75, 5),
    (w, 'Lateral raise', 4, 10, 15, 75, 6),
    (w, 'Rear delt fly', 2, 10, 15, 75, 7);
end $$;
