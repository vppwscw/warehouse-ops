-- DRAFT ONLY: block direct API EXECUTE on verified trigger-only routines.
-- Trigger calls continue to fire without callers having EXECUTE permission.
BEGIN;
REVOKE EXECUTE ON FUNCTION public.check_job_time() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.guard_job_approval() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.log_job_activity() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.prevent_profile_privilege_change() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.resync_roles_for_position() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.sync_employee_from_profile() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.sync_role_from_position() FROM PUBLIC, anon, authenticated;
COMMIT;
