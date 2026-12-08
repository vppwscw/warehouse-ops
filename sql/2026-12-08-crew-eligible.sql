-- Return only employee IDs that the mobile crew picker may offer.
-- Eligibility follows lvOf(): profiles.position_id -> positions.lv.
-- This function deliberately does not widen profiles SELECT access.
create or replace function public.crew_eligible_employee_ids()
returns setof bigint
language sql
stable
security definer
set search_path = pg_catalog
as $$
  select e.id
    from public.employees as e
    left join public.profiles as p on p.id = e.profile_id
    left join public.positions as pos on pos.id = p.position_id
   where auth.uid() is not null
     and e.active
     and (
       e.profile_id is null
       or (
         p.id is not null
         and p.active
         and p.role is distinct from 'ADMIN'
         and (p.position_id is null or pos.lv between 1 and 3)
       )
     );
$$;

revoke all on function public.crew_eligible_employee_ids() from public;
revoke all on function public.crew_eligible_employee_ids() from anon;
grant execute on function public.crew_eligible_employee_ids() to authenticated;
