\set ON_ERROR_STOP on
-- Run ONLY against a fresh synthetic PostgreSQL 17 CI database.
-- None of these objects or identities represent production data.
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE SCHEMA storage;
CREATE TABLE storage.buckets(id text PRIMARY KEY, public boolean NOT NULL, file_size_limit bigint, allowed_mime_types text[]);
INSERT INTO storage.buckets VALUES ('client-uploads',false,10485760,ARRAY['application/pdf','image/jpeg','image/png','image/webp']);
CREATE TABLE public.clients(id text PRIMARY KEY);
CREATE TABLE public.mila_intake_cases(id int PRIMARY KEY,status text NOT NULL);
CREATE TABLE public.documents(id int PRIMARY KEY, owner_id text NOT NULL, case_id int REFERENCES public.mila_intake_cases, file_name text NOT NULL);
INSERT INTO public.mila_intake_cases VALUES (1,'done'),(2,'new');
INSERT INTO public.documents VALUES (1,'owner-one',1,'completed.pdf'),(2,'owner-one',2,'open.pdf'),(3,'owner-two',2,'other.pdf');
CREATE TABLE public.legacy_changes(document_id int NOT NULL);
CREATE FUNCTION public.synthetic_freeze() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS (SELECT 1 FROM public.mila_intake_cases WHERE id=NEW.case_id AND status='done') THEN
   RAISE EXCEPTION 'SYNTHETIC_COMPLETED_CASE_FROZEN';
 END IF;
 RETURN NEW;
END $$;
CREATE FUNCTION public.synthetic_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO public.legacy_changes VALUES(NEW.id); RETURN NEW;
END $$;
CREATE TRIGGER mila_documents_freeze_after_completion BEFORE INSERT OR UPDATE ON public.documents FOR EACH ROW EXECUTE FUNCTION public.synthetic_freeze();
CREATE TRIGGER synthetic_history AFTER UPDATE ON public.documents FOR EACH ROW EXECUTE FUNCTION public.synthetic_history();
ALTER TABLE public.documents ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_documents ON public.documents TO authenticated USING(owner_id=current_setting('pilot.owner',true)) WITH CHECK(owner_id=current_setting('pilot.owner',true));
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.documents TO authenticated;
GRANT SELECT ON public.mila_intake_cases TO authenticated;
GRANT INSERT ON public.legacy_changes TO authenticated;
\ir ../../docs/petraplan/mila_schema_migration_REVIEW_ONLY.sql
DO $$
BEGIN
 IF (SELECT count(*) FROM public.documents WHERE assignment_revision='1')<>3 THEN RAISE EXCEPTION 'baseline revision wrong'; END IF;
 IF EXISTS(SELECT 1 FROM public.legacy_changes) THEN RAISE EXCEPTION 'migration fired legacy history'; END IF;
 IF NOT EXISTS(SELECT 1 FROM storage.buckets WHERE id='client-uploads' AND NOT public AND allowed_mime_types=ARRAY['application/pdf','image/jpeg','image/png','image/webp','application/xml']) THEN RAISE EXCEPTION 'bucket changed unexpectedly'; END IF;
 IF has_schema_privilege('authenticated','mila_private','USAGE') OR has_sequence_privilege('authenticated','mila_private.mila_assignment_revision_seq','USAGE') THEN RAISE EXCEPTION 'private revision allocator exposed'; END IF;
END $$;
SET ROLE authenticated;
SET pilot.owner = 'owner-one';
DO $$
DECLARE first_revision bigint; second_revision bigint; third_revision bigint;
BEGIN
 IF EXISTS(SELECT 1 FROM public.documents WHERE id=3) THEN RAISE EXCEPTION 'cross-owner read'; END IF;
 BEGIN
   UPDATE public.documents SET file_name='forbidden.pdf' WHERE id=1;
   RAISE EXCEPTION 'completed case was writable';
 EXCEPTION WHEN raise_exception THEN
   IF SQLERRM<>'SYNTHETIC_COMPLETED_CASE_FROZEN' THEN RAISE; END IF;
 END;
 UPDATE public.documents SET assignment_revision='99999' WHERE id=2 RETURNING assignment_revision::bigint INTO first_revision;
 UPDATE public.documents SET file_name='changed.pdf' WHERE id=2 RETURNING assignment_revision::bigint INTO second_revision;
 INSERT INTO public.documents(id,owner_id,case_id,file_name,assignment_revision) VALUES (4,'owner-one',2,'new.xml','1') RETURNING assignment_revision::bigint INTO third_revision;
 IF first_revision<=1 OR first_revision=99999 OR second_revision<=first_revision OR third_revision<=second_revision THEN RAISE EXCEPTION 'revision monotonicity failed'; END IF;
 IF NOT EXISTS (SELECT 1 FROM public.documents WHERE id=1 AND file_name='completed.pdf' AND assignment_revision='1') THEN RAISE EXCEPTION 'historical document changed'; END IF;
END $$;
RESET ROLE;
SELECT 'PASS: existing completed document untouched, private revision allocator, RLS, XML bucket and monotonic revisions' AS result;
