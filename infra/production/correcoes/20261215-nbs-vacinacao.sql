-- Correção da NBS de vacinação (pedido do proprietário de 15/12/2026; ADR-0049).
--
-- Para serviços de vacinação a NBS é 1.2301.99.00 (123019900), conforme o Anexo III, item 20, da LC 214/2025. A
-- 1.2301.19.00 (123011900) é de serviços hospitalares e não serve de padrão para vacinação. Este script troca a
-- 123011900 pela 123019900 na configuração fiscal dos CNPJs com perfil de vacinação, e só neles.
--
-- Perfil de vacinação: CNAE 8630-5/06 ("serviços de vacinação e imunização humana") ou a descrição do serviço com
-- "vacin" ou "imuniz". Um CNPJ com a 123011900 e outro perfil fica como está (o aviso aparece na saída).
--
-- O que NÃO muda: notas autorizadas ou canceladas (o XML delas é selado e a nota não é tocada), o retrato das notas,
-- a numeração da DPS, o certificado, o ambiente (homologação ou produção) e a emissão automática. As classificações do
-- IBS/CBS (uma regra só se revoga, por quem está na sessão) só são contadas: as que ainda listarem a 123011900 se
-- refazem pela tela (revogar e cadastrar de novo com a 123019900).
--
-- Um CNPJ com nota em envio (status "processing") fica para depois: rode de novo quando o envio terminar.
--
-- Pode rodar mais de uma vez: só muda quem ainda tem a 123011900, então a segunda vez não grava nada nem audita de novo.
--
-- Quem roda: só com o OK do proprietário e depois do backup. Com o papel sl_owner (a DATABASE_MIGRATION_URL).
--   Simulação (não grava; mostra o que mudaria):
--     psql "$DATABASE_MIGRATION_URL" -v ON_ERROR_STOP=1 -f 20261215-nbs-vacinacao.sql
--   Gravar:
--     PGOPTIONS='-c sl.nbs_vacinacao=gravar' psql "$DATABASE_MIGRATION_URL" -v ON_ERROR_STOP=1 -f 20261215-nbs-vacinacao.sql
-- A saída cita o id interno do CNPJ (nunca o número nem o nome) e termina com o resumo.
DO $$
DECLARE
  v_old CONSTANT text := '123011900';
  v_new CONSTANT text := '123019900';
  v_reason CONSTANT text := 'NBS de vacinação 1.2301.99.00 (LC 214/2025, Anexo III, item 20)';
  v_write CONSTANT boolean := coalesce(current_setting('sl.nbs_vacinacao', true), '') = 'gravar';
  v_mode CONSTANT text := CASE WHEN coalesce(current_setting('sl.nbs_vacinacao', true), '') = 'gravar'
    THEN 'gravado' ELSE 'simulação, nada gravado' END;
  t uuid;
  r record;
  v_count bigint;
  n_fixed int := 0;
  n_waiting int := 0;
  n_other int := 0;
  n_class bigint := 0;
BEGIN
  FOR t IN SELECT x.id FROM job_tenant_ids() AS x(id) LOOP
    PERFORM set_config('app.tenant_id', t::text, true);

    FOR r IN
      SELECT s.legal_entity_id, l.corporate_name, (to_jsonb(s) ->> 'cnae') AS cnae, s.service_description
      FROM fiscal_settings s
      JOIN legal_entities l ON l.tenant_id = s.tenant_id AND l.id = s.legal_entity_id
      WHERE s.tenant_id = t AND s.nbs_code = v_old
      ORDER BY s.legal_entity_id
      FOR UPDATE OF s
    LOOP
      IF NOT (coalesce(r.cnae, '') = '8630506' OR coalesce(r.service_description, '') ~* '(vacin|imuniz)') THEN
        n_other := n_other + 1;
        RAISE NOTICE 'CNPJ %: a NBS 123011900 fica (o perfil não é de vacinação).', r.legal_entity_id;
        CONTINUE;
      END IF;
      IF EXISTS (SELECT 1 FROM fiscal_documents d
                 WHERE d.tenant_id = t AND d.legal_entity_id = r.legal_entity_id AND d.status = 'processing') THEN
        n_waiting := n_waiting + 1;
        RAISE NOTICE 'CNPJ %: fica para depois (há nota em envio). Rode de novo quando terminar.', r.legal_entity_id;
        CONTINUE;
      END IF;
      IF v_write THEN
        UPDATE fiscal_settings SET nbs_code = v_new, version = version + 1, updated_at = now()
        WHERE tenant_id = t AND legal_entity_id = r.legal_entity_id AND nbs_code = v_old;
        INSERT INTO audit_events (tenant_id, action, entity_type, entity_id, entity_label, outcome, changes)
        VALUES (t, 'fiscal.settings_updated', 'fiscal_settings', r.legal_entity_id::text, r.corporate_name, 'success',
          jsonb_build_object('nbsCode', v_new, 'previousNbsCode', v_old, 'reason', v_reason,
            'source', 'correcao_nbs_vacinacao_20261215'));
      END IF;
      n_fixed := n_fixed + 1;
      RAISE NOTICE 'CNPJ %: NBS 123011900 → 123019900 (%).', r.legal_entity_id, v_mode;
    END LOOP;

    IF to_regclass('public.fiscal_tax_classifications') IS NOT NULL THEN
      EXECUTE 'SELECT count(*) FROM fiscal_tax_classifications
               WHERE tenant_id = $1 AND revoked_at IS NULL AND $2 = ANY (nbs_codes)'
        INTO v_count USING t, v_old;
      n_class := n_class + v_count;
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);

  RAISE NOTICE 'Resumo (%): % CNPJ corrigido(s), % para depois (nota em envio), % com outro perfil (mantidos); % classificação(ões) do IBS/CBS ainda com a 123011900 (refazer pela tela).',
    v_mode, n_fixed, n_waiting, n_other, n_class;
END
$$;
