-- Conciliação dos saldos antes e depois da migração da etapa 2 do ADR-0045 (20261208160000), no banco de teste
-- sl_integ_estoque_test (dados sintéticos do E2E de ponta a ponta). Tudo numa transação desfeita no fim (ROLLBACK):
-- o banco não muda.
\set ON_ERROR_STOP 1
\pset footer off
BEGIN;
CREATE TEMP TABLE snap (
  fase text, tenant uuid, unit uuid, saldos bigint, fisico bigint, reservado bigint, bloqueado bigint,
  movimentos bigint, razao_fisico bigint, razao_reservado bigint, razao_bloqueado bigint,
  divergencias bigint, invalidos bigint, bloqueios_abertos bigint, doses_em_bloqueio bigint
) ON COMMIT DROP;

CREATE FUNCTION pg_temp.fotografar(p text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE t uuid;
BEGIN
  FOR t IN SELECT id FROM tenants ORDER BY id LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    INSERT INTO snap
    SELECT p, t, x.unit_id, x.saldos, x.fisico, x.reservado, x.bloqueado,
           coalesce(m.movimentos, 0), coalesce(m.lo, 0), coalesce(m.lr, 0), coalesce(m.lb, 0),
           (SELECT count(*) FROM stock_ledger_divergences() d WHERE d.unit_id = x.unit_id),
           x.invalidos,
           (SELECT count(*) FROM stock_blocks b WHERE b.unit_id = x.unit_id AND b.ended_at IS NULL),
           (SELECT coalesce(sum(b.doses_remaining), 0) FROM stock_blocks b
             WHERE b.unit_id = x.unit_id AND b.ended_at IS NULL)
      FROM (SELECT unit_id, count(*) AS saldos, sum(on_hand) AS fisico, sum(reserved) AS reservado,
                   sum(blocked) AS bloqueado,
                   count(*) FILTER (WHERE on_hand < 0 OR reserved < 0 OR blocked < 0 OR reserved + blocked > on_hand)
                     AS invalidos
              FROM stock_balances GROUP BY unit_id) x
      LEFT JOIN (SELECT unit_id, count(*) AS movimentos, sum(on_hand_delta) AS lo, sum(reserved_delta) AS lr,
                        sum(blocked_delta) AS lb
                   FROM stock_movements GROUP BY unit_id) m USING (unit_id);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

-- As tabelas têm RLS forçada (também para o dono): a contagem passa rede por rede.
CREATE FUNCTION pg_temp.contar_etapa2() RETURNS TABLE (redes bigint, codigos_do_fornecedor bigint,
  itens_com_codigo bigint, itens_com_gtin bigint, itens_com_ncm bigint, bloqueios_vencido bigint)
LANGUAGE plpgsql AS $$
DECLARE t uuid;
BEGIN
  redes := 0; codigos_do_fornecedor := 0; itens_com_codigo := 0; itens_com_gtin := 0; itens_com_ncm := 0;
  bloqueios_vencido := 0;
  FOR t IN SELECT id FROM tenants ORDER BY id LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    redes := redes + 1;
    codigos_do_fornecedor := codigos_do_fornecedor + (SELECT count(*) FROM stock_supplier_codes);
    itens_com_codigo := itens_com_codigo + (SELECT count(*) FROM stock_receipt_items WHERE supplier_code IS NOT NULL);
    itens_com_gtin := itens_com_gtin + (SELECT count(*) FROM stock_receipt_items WHERE gtin IS NOT NULL);
    itens_com_ncm := itens_com_ncm + (SELECT count(*) FROM stock_receipt_items WHERE ncm IS NOT NULL);
    bloqueios_vencido := bloqueios_vencido + (SELECT count(*) FROM stock_blocks WHERE origin = 'expired');
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
  RETURN NEXT;
END $$;

\echo '== O que a etapa 2 gravou no banco do E2E (todas as redes)'
SELECT * FROM pg_temp.contar_etapa2();

-- 1. O banco como está (com a migração).
SELECT pg_temp.fotografar('com_migracao') \g /dev/null

-- 2. Desfaz a migração (só nesta transação). A regra antiga das origens volta NOT VALID, para aceitar um bloqueio
--    "expired" que o E2E tenha criado.
DROP FUNCTION stock_block_move(uuid, uuid, integer, text, uuid);
DROP TABLE stock_supplier_codes;
ALTER TABLE stock_receipt_items DROP CONSTRAINT stock_receipt_items_nfe_codes_check,
  DROP COLUMN supplier_code, DROP COLUMN gtin, DROP COLUMN ncm, DROP COLUMN cfop;
ALTER TABLE stock_blocks DROP CONSTRAINT stock_blocks_origin_check;
ALTER TABLE stock_blocks ADD CONSTRAINT stock_blocks_origin_check CHECK (origin IN (
  'manual', 'arrival_temperature', 'quarantine', 'temperature_excursion', 'recall', 'pending_loss')) NOT VALID;
SELECT pg_temp.fotografar('antes') \g /dev/null

-- 3. Aplica a migração de novo, pelo arquivo.
\i apps/api/prisma/migrations/20261208160000_estoque_etapa2_automacao/migration.sql
SELECT pg_temp.fotografar('depois') \g /dev/null

\echo '== Totais por fase (todas as redes e unidades)'
SELECT fase, count(DISTINCT tenant) AS redes, count(*) AS unidades, sum(saldos) AS saldos, sum(fisico) AS fisico,
       sum(reservado) AS reservado, sum(bloqueado) AS bloqueado, sum(movimentos) AS movimentos,
       sum(divergencias) AS divergencias, sum(invalidos) AS invalidos, sum(bloqueios_abertos) AS bloqueios_abertos,
       sum(doses_em_bloqueio) AS doses_em_bloqueio
  FROM snap GROUP BY fase ORDER BY CASE fase WHEN 'com_migracao' THEN 1 WHEN 'antes' THEN 2 ELSE 3 END;

\echo '== Saldo = razão (físico, reservado e bloqueado) e bloqueado = soma dos bloqueios abertos, por unidade, depois'
SELECT count(*) AS unidades,
       count(*) FILTER (WHERE fisico = razao_fisico AND reservado = razao_reservado AND bloqueado = razao_bloqueado)
         AS saldo_igual_razao,
       count(*) FILTER (WHERE bloqueado = doses_em_bloqueio) AS bloqueado_igual_bloqueios
  FROM snap WHERE fase = 'depois';

\echo '== Diferenças por unidade entre antes e depois (vazio = nenhuma)'
(SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, bloqueios_abertos,
        doses_em_bloqueio
   FROM snap WHERE fase = 'antes'
 EXCEPT
 SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, bloqueios_abertos,
        doses_em_bloqueio
   FROM snap WHERE fase = 'depois')
UNION ALL
(SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, bloqueios_abertos,
        doses_em_bloqueio
   FROM snap WHERE fase = 'depois'
 EXCEPT
 SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, bloqueios_abertos,
        doses_em_bloqueio
   FROM snap WHERE fase = 'antes');

ROLLBACK;
