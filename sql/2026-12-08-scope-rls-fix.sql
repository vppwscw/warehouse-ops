-- Restrict LV4/LV5 data access to explicit staff_scope rows and scope employee reads.
-- Choice: no LV4/LV5 home-scope fallback when staff_scope is empty. Existing docs
-- described level-based home/all-warehouse access plus staff_scope; they did not
-- document an empty-scope fallback. The approved target rule is explicit scope only.
-- This migration is not applied to production by this change.
BEGIN;

CREATE OR REPLACE FUNCTION public.can_see(_wh public.warehouse, _dept text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT public.is_admin()
      OR (
        public.is_active()
        AND (
          (
            public.my_lv() BETWEEN 1 AND 3
            AND _wh = public.my_home_wh()
            AND _dept = public.my_department()
          )
          OR (
            public.my_lv() BETWEEN 4 AND 5
            AND EXISTS (
              SELECT 1
              FROM public.staff_scope s
              WHERE s.profile_id = auth.uid()
                AND s.warehouse = _wh
                AND s.department = _dept
            )
          )
        )
      );
$function$;

CREATE OR REPLACE FUNCTION public.can_write(_wh public.warehouse, _dept text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT public.is_admin()
      OR (public.my_lv() >= 3 AND public.can_see(_wh, _dept));
$function$;

DROP POLICY IF EXISTS employees_select ON public.employees;
CREATE POLICY employees_select
ON public.employees
FOR SELECT
TO public
USING (
  public.can_see(warehouse, department)
  OR (
    public.is_active()
    AND public.my_lv() >= 3
    AND active
    AND public.can_see(warehouse, department)
  )
  OR profile_id = auth.uid()
);

COMMIT;
