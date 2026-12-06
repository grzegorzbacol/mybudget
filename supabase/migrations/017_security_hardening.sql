-- Security hardening (audyt 2026-12-06):
-- 1. family_members: "Users can join families" pozwalało KAŻDEMU zalogowanemu
--    dołączyć do dowolnej rodziny (znając jej UUID) jako owner — z pominięciem
--    kodu zaproszenia. Dołączanie idzie wyłącznie przez /api/family/join
--    (service role), więc polityka INSERT dla użytkowników jest zbędna.
-- 2. profiles: USING (true) ujawniało e-maile wszystkich użytkowników każdemu
--    z kluczem anon. Zakres: własny profil + współczłonkowie rodzin.
-- 3. storage receipts: polityki sprawdzały tylko zalogowanie — każdy user mógł
--    czytać/pisać paragony innych rodzin znając ścieżkę. Zakres: prefiks rodziny.

DROP POLICY IF EXISTS "Users can join families" ON family_members;

DROP POLICY IF EXISTS "Users can view profiles" ON profiles;
DO $$ BEGIN
  CREATE POLICY "Users can view family profiles" ON profiles
    FOR SELECT USING (
      id = auth.uid()
      OR id IN (
        SELECT fm.user_id FROM family_members fm
        WHERE fm.family_id IN (SELECT get_user_family_ids())
      )
    );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- storage.objects bywa własnością supabase_storage_admin — nie przerywaj
-- migracji, gdy brak uprawnień; wtedy trzeba to uruchomić w SQL Editorze.
DO $$ BEGIN
  DROP POLICY IF EXISTS "Family members can upload receipts" ON storage.objects;
  DROP POLICY IF EXISTS "Family members can view receipts" ON storage.objects;
  CREATE POLICY "Family members can upload receipts" ON storage.objects
    FOR INSERT WITH CHECK (
      bucket_id = 'receipts'
      AND auth.uid() IS NOT NULL
      AND (storage.foldername(name))[1] IN (SELECT get_user_family_ids()::text)
    );
  CREATE POLICY "Family members can view receipts" ON storage.objects
    FOR SELECT USING (
      bucket_id = 'receipts'
      AND auth.uid() IS NOT NULL
      AND (storage.foldername(name))[1] IN (SELECT get_user_family_ids()::text)
    );
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN insufficient_privilege THEN
    RAISE WARNING 'storage.objects: brak uprawnień — uruchom tę część 017 w Supabase SQL Editorze jako supabase_admin';
END $$;
