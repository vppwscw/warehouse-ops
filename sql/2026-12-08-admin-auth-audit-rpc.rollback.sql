-- Rollback the proposed ADMIN Auth activity reader.
REVOKE ALL ON FUNCTION public.admin_auth_activity(timestamptz, timestamptz, timestamptz, uuid, integer) FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public.admin_auth_activity(timestamptz, timestamptz, timestamptz, uuid, integer);
