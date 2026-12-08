-- DRAFT ONLY: safe, ADMIN-readable view of Supabase Auth login/logout events.
-- Does not copy events or modify Supabase-managed auth.audit_log_entries.
CREATE OR REPLACE FUNCTION public.admin_auth_activity(
  p_from timestamptz,
  p_to timestamptz,
  p_before_created_at timestamptz DEFAULT NULL,
  p_before_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 50
)
RETURNS TABLE (
  event_id uuid,
  user_id uuid,
  email text,
  action text,
  ip_address inet,
  created_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT a.id AS event_id,
         NULLIF(a.payload->>'actor_id', '')::uuid AS user_id,
         a.payload->>'actor_username' AS email,
         CASE a.payload->>'action'
           WHEN 'login' THEN 'login'
           WHEN 'logout' THEN 'logout'
           ELSE a.payload->>'action'
         END AS action,
         CASE
           WHEN a.ip_address ~ '^[0-9A-Fa-f:.]+$' THEN a.ip_address::inet
           ELSE NULL
         END AS ip_address,
         a.created_at
  FROM auth.audit_log_entries AS a
  WHERE public.is_admin()
    AND a.created_at >= GREATEST(p_from, now() - interval '180 days')
    AND a.created_at < p_to
    AND a.payload->>'action' IN ('login', 'logout')
    AND (
      p_before_created_at IS NULL
      OR (a.created_at, a.id) < (p_before_created_at, p_before_id)
    )
  ORDER BY a.created_at DESC, a.id DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
$$;

REVOKE ALL ON FUNCTION public.admin_auth_activity(timestamptz, timestamptz, timestamptz, uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_auth_activity(timestamptz, timestamptz, timestamptz, uuid, integer) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_auth_activity(timestamptz, timestamptz, timestamptz, uuid, integer) TO authenticated;

COMMENT ON FUNCTION public.admin_auth_activity(timestamptz, timestamptz, timestamptz, uuid, integer) IS
  'Draft: returns only login/logout Auth audit fields to ADMIN; max 180-day window and 100 rows per call.';
