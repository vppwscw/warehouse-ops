-- Restore the exact pre-fix production definitions captured read-only on 2026-12-08.
-- Run only if the forward migration has been applied and a rollback is approved.
BEGIN;

CREATE OR REPLACE FUNCTION public.can_see(_wh public.warehouse, _dept text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT public.is_admin()
      OR ( public.is_active() AND (
             public.my_lv() >= 5
          OR ( public.my_lv() = 4 AND _wh = public.my_home_wh() )
          OR ( public.my_lv() BETWEEN 1 AND 3
               AND _wh = public.my_home_wh() AND _dept = public.my_department() )
          OR EXISTS (
               SELECT 1 FROM public.staff_scope s
               WHERE s.profile_id = auth.uid()
                 AND s.warehouse = _wh
                 AND s.department = _dept )
         ) );
$function$;

CREATE OR REPLACE FUNCTION public.can_write(_wh public.warehouse, _dept text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT public.is_admin()
      OR ( public.my_lv() >= 3 AND public.can_see(_wh, _dept) );
$function$;

DROP POLICY IF EXISTS employees_select ON public.employees;
CREATE POLICY employees_select
ON public.employees
FOR SELECT
TO public
USING (
  can_see(warehouse, department)
  OR (is_active() AND my_lv() >= 3 AND active)
  OR (profile_id = auth.uid())
);

COMMIT;
