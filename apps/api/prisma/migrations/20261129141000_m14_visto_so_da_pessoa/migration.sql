-- M14a (ADR-0025, revisão da sessão principal em 29/11/2026): o "visto" é da pessoa também no banco. A política da rede
-- (tenant_isolation) filtra só pelo tenant; esta, restritiva, exige do sl_app que a marca seja de quem está na
-- transação (app.user_id, que a API define em toda transação). A pessoa B não lê nem grava as marcas da pessoa A.
CREATE POLICY "own_user_only" ON "notification_seen" AS RESTRICTIVE FOR ALL TO sl_app
  USING ("user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK ("user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid);
