-- Run only to roll back the additive crew-picker RPC.
BEGIN;

REVOKE ALL ON FUNCTION public.crew_eligible_employees() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.crew_eligible_employees() FROM anon;
REVOKE ALL ON FUNCTION public.crew_eligible_employees() FROM authenticated;
DROP FUNCTION public.crew_eligible_employees();

COMMIT;
