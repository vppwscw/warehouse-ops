-- Add a narrowly scoped crew-picker RPC. Existing eligibility and write policies remain unchanged.
BEGIN;

CREATE OR REPLACE FUNCTION public.crew_eligible_employees()
RETURNS TABLE (
  id bigint,
  name text,
  warehouse public.warehouse,
  department text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT e.id, e.name, e.warehouse, e.department
  FROM public.employees AS e
  LEFT JOIN public.profiles AS p ON p.id = e.profile_id
  LEFT JOIN public.positions AS pos ON pos.id = p.position_id
  WHERE auth.uid() IS NOT NULL
    AND e.active
    AND (
      e.profile_id IS NULL
      OR (
        p.id IS NOT NULL
        AND p.active
        AND p.role IS DISTINCT FROM 'ADMIN'
        AND (p.position_id IS NULL OR pos.lv BETWEEN 1 AND 3)
      )
    );
$$;

REVOKE ALL ON FUNCTION public.crew_eligible_employees() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.crew_eligible_employees() FROM anon;
GRANT EXECUTE ON FUNCTION public.crew_eligible_employees() TO authenticated;

COMMIT;
