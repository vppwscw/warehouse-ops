-- DRAFT rollback: restore authenticated EXECUTE for the verified trigger routines.
-- PUBLIC and anon stay revoked. Prior live ACLs were owner-only.
BEGIN;
GRANT EXECUTE ON FUNCTION public.check_job_time() TO authenticated;
GRANT EXECUTE ON FUNCTION public.guard_job_approval() TO authenticated;
GRANT EXECUTE ON FUNCTION public.log_job_activity() TO authenticated;
GRANT EXECUTE ON FUNCTION public.prevent_profile_privilege_change() TO authenticated;
GRANT EXECUTE ON FUNCTION public.resync_roles_for_position() TO authenticated;
GRANT EXECUTE ON FUNCTION public.sync_employee_from_profile() TO authenticated;
GRANT EXECUTE ON FUNCTION public.sync_role_from_position() TO authenticated;
COMMIT;
