-- 2026-12-11 step 14 (Database): per-tab sync status, resume point, stock history, stall check.
-- DRAFT: NOT applied to prod. Release applies after Audit + Tester. Idempotent (create if not exists / create or replace / drop policy if exists).
begin;

-- 1) Per-tab status: 1 row per tab, upserted on every run (incl. failures).
create table if not exists public.prod_sync_status (
  tab text primary key check (tab in ('overview','actual_receive','receive_location','top10_daily','stock_remaining')),
  expected_interval_min integer not null default 5,
  last_run_at timestamptz,
  last_ok_at timestamptz,
  status text not null default 'never' check (status in ('ok','unchanged','partial','missing_tab','skipped_health','busy','error','stalled','never')),
  stage text check (stage in ('L1','L2','L3','L4','L5')),
  sheet_rows integer,            -- non-blank key rows counted in the sheet (L1)
  sent_rows integer,             -- rows sent to prod_stage (L3)
  db_rows integer,               -- rows in prod_raw_<tab> after commit (L4)
  match_pct numeric(6,2),        -- db_rows / sheet_rows * 100 (null if sheet_rows unknown)
  error_code text,
  error_message text,
  retry_count integer not null default 0,
  consecutive_errors integer not null default 0,
  sync_id uuid,
  next_seq integer not null default 0,   -- resume point for chunked send
  updated_at timestamptz not null default now()
);
insert into public.prod_sync_status(tab, expected_interval_min)
values ('overview',5),('actual_receive',10),('receive_location',10),('top10_daily',10),('stock_remaining',60)
on conflict (tab) do nothing;

alter table public.prod_sync_status enable row level security;
revoke all on public.prod_sync_status from public, anon, authenticated;
grant select on public.prod_sync_status to authenticated;  -- read only for page; RLS below
drop policy if exists prod_sync_status_read on public.prod_sync_status;
create policy prod_sync_status_read on public.prod_sync_status for select to authenticated using (public.can_see_productivity());

-- 2) Status upsert (service_role only). Never deletes.
create or replace function public.prod_status_upsert(p_tab text, p_fields jsonb)
returns jsonb language plpgsql security definer set search_path = public
as $$
begin
  if auth.role() is distinct from 'service_role' then raise exception 'service_role_required'; end if;
  if p_tab not in ('overview','actual_receive','receive_location','top10_daily','stock_remaining') then raise exception 'invalid_tab'; end if;
  insert into public.prod_sync_status(tab) values (p_tab) on conflict (tab) do nothing;
  update public.prod_sync_status s set
    last_run_at = now(),
    last_ok_at = case when p_fields->>'status' in ('ok','unchanged') then now() else s.last_ok_at end,
    status = coalesce(p_fields->>'status', s.status),
    stage = coalesce(p_fields->>'stage', s.stage),
    sheet_rows = coalesce(nullif(p_fields->>'sheet_rows','')::integer, s.sheet_rows),
    sent_rows = coalesce(nullif(p_fields->>'sent_rows','')::integer, s.sent_rows),
    db_rows = coalesce(nullif(p_fields->>'db_rows','')::integer, s.db_rows),
    match_pct = case when coalesce(nullif(p_fields->>'sheet_rows','')::integer, s.sheet_rows) > 0
                     then round(100.0 * coalesce(nullif(p_fields->>'db_rows','')::integer, s.db_rows) / coalesce(nullif(p_fields->>'sheet_rows','')::integer, s.sheet_rows), 2)
                     else null end,
    error_code = p_fields->>'error_code',
    error_message = left(p_fields->>'error_message', 500),
    retry_count = coalesce(nullif(p_fields->>'retry_count','')::integer, s.retry_count),
    consecutive_errors = case when p_fields->>'status' = 'error' then s.consecutive_errors + 1
                              when p_fields->>'status' in ('ok','unchanged') then 0 else s.consecutive_errors end,
    sync_id = coalesce(nullif(p_fields->>'sync_id','')::uuid, s.sync_id),
    next_seq = coalesce(nullif(p_fields->>'next_seq','')::integer, s.next_seq),
    updated_at = now()
  where s.tab = p_tab;
  return (select to_jsonb(s) from public.prod_sync_status s where s.tab = p_tab);
end;
$$;

-- 3) Resume point for chunked send: next seq to send for an in-progress sync (0 if none).
create or replace function public.prod_stage_resume_point(p_sync_id uuid, p_tab text)
returns integer language sql security definer set search_path = public stable
as $$
  select coalesce(max(seq) + 1, 0) from public.prod_stage
  where p_sync_id is not null and sync_id = p_sync_id and tab = p_tab
    and auth.role() = 'service_role';
$$;

-- 4) Stall check (run every 15 min by pg_cron if available, else by Apps Script / page load).
create or replace function public.prod_check_stalls()
returns table(tab text, status text, reason text)
language plpgsql security definer set search_path = public
as $$
begin
  if auth.role() is distinct from 'service_role' then raise exception 'service_role_required'; end if;
  update public.prod_sync_status s set status = 'stalled', updated_at = now()
  where s.status not in ('stalled')
    and (
      s.last_run_at is null
      or now() - s.last_run_at > 3 * make_interval(mins => s.expected_interval_min)   -- trigger dead
      or (s.last_ok_at is null or now() - s.last_ok_at > interval '2 hours')          -- runs but never succeeds
    );
  return query
    select s.tab, s.status,
      case when s.last_run_at is null then 'no_run_ever'
           when now() - s.last_run_at > 3 * make_interval(mins => s.expected_interval_min) then 'trigger_dead'
           else 'no_ok_2h' end
    from public.prod_sync_status s where s.status = 'stalled';
end;
$$;

-- 5) Stock: keep history. Replace only rows of the snapshot dates being sent; never wipe other dates.
-- r1 (Programer, after Audit A/B): chunk completeness + row_count check, per-date shrink guard, returns db_rows.
drop function if exists public.prod_commit_stock_history(uuid);
create or replace function public.prod_commit_stock_history(p_sync_id uuid, p_chunk_count integer default null, p_row_count integer default null)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare v_rows integer; v_dates date[]; v_ins integer; v_del integer; d_from date; d_to date;
        v_min_seq integer; v_max_seq integer; v_seq_count integer; v_existing integer; v_new integer; v_db integer;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'service_role_required'; end if;
  select count(*), min(seq), max(seq), count(distinct seq) into v_rows, v_min_seq, v_max_seq, v_seq_count
    from public.prod_stage where sync_id = p_sync_id and tab = 'stock_remaining';
  if v_rows = 0 then return jsonb_build_object('ok', false, 'skipped_reason', 'no_stage'); end if;
  if v_min_seq <> 0 or v_seq_count <> v_max_seq + 1 or (p_chunk_count is not null and v_seq_count <> p_chunk_count) then raise exception 'incomplete_chunks'; end if;
  if p_row_count is not null and v_rows <> p_row_count then raise exception 'row_count_mismatch'; end if;

  create temporary table _stock_new on commit drop as
    select distinct on (nullif(row_data->>'snapshot_date','')::date, coalesce(row_data->>'item_code',''))
      nullif(row_data->>'snapshot_date','')::date snap, coalesce(row_data->>'item_code','') k, row_data, md5(row_data::text) h
    from public.prod_stage where sync_id = p_sync_id and tab = 'stock_remaining' and nullif(row_data->>'snapshot_date','') is not null
    order by 1, 2, seq desc, row_no desc;

  select array_agg(distinct snap) into v_dates from _stock_new;
  if coalesce(cardinality(v_dates), 0) = 0 then return jsonb_build_object('ok', false, 'skipped_reason', 'no_snapshot_date'); end if;

  -- Shrink guard (same rule as prod_commit_tab): new rows for the sent dates < half of what is stored for them.
  select count(*) into v_existing from public.prod_raw_stock_remaining r where r.snapshot_date = any(v_dates);
  select count(*) into v_new from _stock_new;
  if v_existing > 0 and v_new * 2 < v_existing then
    insert into public.prod_sync_log(sync_id, tab, status, row_count, detail_code, finished_at) values (p_sync_id, 'stock_remaining', 'skipped', v_rows, 'suspect_shrink', now());
    delete from public.prod_stage where sync_id = p_sync_id and tab = 'stock_remaining';  -- WHERE present
    return jsonb_build_object('ok', false, 'skipped_reason', 'suspect_shrink');
  end if;

  delete from public.prod_raw_stock_remaining r where r.snapshot_date = any(v_dates);  -- only the sent dates
  get diagnostics v_del = row_count;
  insert into public.prod_raw_stock_remaining(row_key, row_hash, snapshot_date, item_code, unit_stock, brand, deduct_order, model, has_error, raw_data)
    select snap::text || '|' || k, h, snap, nullif(row_data->>'item_code',''), nullif(row_data->>'unit_stock','')::numeric,
      nullif(row_data->>'brand',''), nullif(row_data->>'deduct_order','')::numeric, nullif(row_data->>'model',''),
      coalesce((row_data->>'has_error')::boolean, false), row_data
    from _stock_new;
  get diagnostics v_ins = row_count;

  select min(snap), max(snap) into d_from, d_to from _stock_new;
  perform public.prod_rebuild_summaries(d_from, d_to);   -- daily rows for these dates only

  delete from public.prod_stage where sync_id = p_sync_id and tab = 'stock_remaining';  -- WHERE present
  select count(*) into v_db from public.prod_raw_stock_remaining r where r.snapshot_date = any(v_dates);  -- real DB count for 100% check
  insert into public.prod_sync_log(sync_id, tab, status, inserted_count, deleted_count, row_count, finished_at)
    values (p_sync_id, 'stock_remaining', 'ok', v_ins, v_del, v_rows, now());
  return jsonb_build_object('ok', true, 'inserted', v_ins, 'replaced', v_del, 'dates', cardinality(v_dates), 'db_rows', v_db);
end;
$$;

-- 5b) r1: real row count in prod_raw_<tab> after commit (full-replace tabs), for match_pct = db_rows / sheet_rows.
create or replace function public.prod_raw_count(p_tab text)
returns integer language plpgsql security definer set search_path = public stable
as $$
declare v integer;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'service_role_required'; end if;
  case p_tab
    when 'overview' then select count(*) into v from public.prod_raw_overview;
    when 'actual_receive' then select count(*) into v from public.prod_raw_actual_receive;
    when 'receive_location' then select count(*) into v from public.prod_raw_receive_location;
    when 'top10_daily' then select count(*) into v from public.prod_raw_top10_daily;
    else raise exception 'invalid_tab';
  end case;
  return v;
end;
$$;

-- 6) Grants: internal RPCs for service_role only.
revoke all on function public.prod_status_upsert(text,jsonb), public.prod_stage_resume_point(uuid,text),
  public.prod_check_stalls(), public.prod_commit_stock_history(uuid,integer,integer), public.prod_raw_count(text) from public, anon, authenticated;
grant execute on function public.prod_status_upsert(text,jsonb), public.prod_stage_resume_point(uuid,text),
  public.prod_check_stalls(), public.prod_commit_stock_history(uuid,integer,integer), public.prod_raw_count(text) to service_role;

-- 7) Optional scheduler (only if pg_cron is installed; no-op otherwise).
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'prod-check-stalls';
    perform cron.schedule('prod-check-stalls', '*/15 * * * *', 'select public.prod_check_stalls()');
  end if;
end $$;

commit;
