-- C-11 (M04 2.4.7): conferência DIÁRIA do saldo com o livro-razão e com os bloqueios.
--
-- O job da API roda `stock_ledger_divergences()` (SECURITY INVOKER) dentro de uma transação de cada
-- tenant, como sl_app e com o RLS de sempre. Para isso precisa só da lista de tenants, que o papel
-- da aplicação não vê. Esta função devolve SÓ os ids dos tenants ativos (nenhum outro dado).
-- SECURITY DEFINER, dona sl_owner (política owner_bootstrap_check), search_path fixo e EXECUTE só
-- para sl_app.
CREATE FUNCTION "job_tenant_ids"()
  RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT t.id FROM public.tenants t WHERE t.status = 'active' ORDER BY t.id
$$;
ALTER FUNCTION "job_tenant_ids"() OWNER TO sl_owner;
REVOKE ALL ON FUNCTION "job_tenant_ids"() FROM PUBLIC, sl_readonly;
GRANT EXECUTE ON FUNCTION "job_tenant_ids"() TO sl_app;
