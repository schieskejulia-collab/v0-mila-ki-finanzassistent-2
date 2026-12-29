-- REVIEW ONLY: not applied, not verified against the live Mila database.
-- Verify project ref fivygrmtgenoiafvfmzk, RLS/grants, existing triggers, backup,
-- and schedule a maintenance window before an operator runs a reviewed migration.
BEGIN;
DO $$
BEGIN
 IF to_regclass('public.documents') IS NULL OR to_regclass('public.mila_intake_cases') IS NULL
 OR to_regclass('public.clients') IS NULL THEN RAISE EXCEPTION 'expected Mila tables missing'; END IF;
 IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='documents' AND column_name='assignment_revision')
 THEN RAISE EXCEPTION 'assignment revision already exists; inspect existing implementation first'; END IF;
 IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id='client-uploads' AND NOT public AND allowed_mime_types IS NOT NULL AND file_size_limit >= 8388608)
 THEN RAISE EXCEPTION 'expected private bounded intake bucket missing'; END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS mila_private;
REVOKE ALL ON SCHEMA mila_private FROM PUBLIC, anon, authenticated;
CREATE SEQUENCE mila_private.mila_assignment_revision_seq AS bigint NO CYCLE;
REVOKE ALL ON SEQUENCE mila_private.mila_assignment_revision_seq FROM PUBLIC, anon, authenticated;
ALTER TABLE public.documents ADD COLUMN assignment_revision text;
UPDATE public.documents SET assignment_revision = nextval('mila_private.mila_assignment_revision_seq')::text;
ALTER TABLE public.documents ALTER COLUMN assignment_revision SET NOT NULL;
ALTER TABLE public.documents ADD CONSTRAINT mila_assignment_revision_format CHECK (assignment_revision ~ '^[1-9][0-9]{0,18}$');
-- Elevated privilege only to allocate the next internal revision; no dynamic SQL
-- or row access and no exposed RPC. Every update invalidates an older proof.
CREATE FUNCTION mila_private.mila_set_assignment_revision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
 NEW.assignment_revision := nextval('mila_private.mila_assignment_revision_seq'::regclass)::text;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION mila_private.mila_set_assignment_revision() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER mila_assignment_revision BEFORE INSERT OR UPDATE ON public.documents
 FOR EACH ROW EXECUTE FUNCTION mila_private.mila_set_assignment_revision();
UPDATE storage.buckets
 SET allowed_mime_types = array_append(allowed_mime_types,'application/xml')
 WHERE id='client-uploads' AND NOT public AND NOT ('application/xml'=ANY(allowed_mime_types));
COMMIT;
-- Post-check: verify bucket is private; all document rows have a monotonic revision
-- on INSERT/UPDATE; compare RLS and policies and exercise owner/cross-tenant checks.
-- Do not remove revisions / rewind sequence while proof archives exist.
