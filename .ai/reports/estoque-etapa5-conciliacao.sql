-- Conciliação antes e depois da migração da etapa 5 do ADR-0045 (20261212100000), no banco de teste
-- sl_integ_estoque_test (dados sintéticos do E2E e dos testes). Tudo numa transação desfeita no fim (ROLLBACK): o banco
-- não muda. Confere que a migração não mexe em saldo, razão, bloqueio, equipamento nem pedido: ela só cria as três
-- tabelas da inteligência gerencial (regras dos alertas, execuções das rotinas e relatórios programados).
\set ON_ERROR_STOP 1
\pset footer off
BEGIN;
CREATE TEMP TABLE snap (
  fase text, tenant uuid, unit uuid, saldos bigint, fisico bigint, reservado bigint, bloqueado bigint,
  movimentos bigint, razao_fisico bigint, razao_reservado bigint, razao_bloqueado bigint,
  divergencias bigint, invalidos bigint, bloqueios bigint, bloqueios_abertos bigint, doses_em_bloqueio bigint,
  equipamentos bigint, leituras bigint, pedidos_de_perda bigint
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
           (SELECT count(*) FROM stock_blocks b WHERE b.unit_id = x.unit_id),
           (SELECT count(*) FROM stock_blocks b WHERE b.unit_id = x.unit_id AND b.ended_at IS NULL),
           (SELECT coalesce(sum(b.doses_remaining), 0) FROM stock_blocks b
             WHERE b.unit_id = x.unit_id AND b.ended_at IS NULL),
           (SELECT count(*) FROM cold_equipments e WHERE e.unit_id = x.unit_id),
           (SELECT count(*) FROM temperature_readings r JOIN cold_equipments e ON e.tenant_id = r.tenant_id
              AND e.id = r.equipment_id WHERE e.unit_id = x.unit_id),
           (SELECT count(*) FROM stock_requests q WHERE q.unit_id = x.unit_id AND q.kind = 'loss')
      FROM (SELECT u.id AS unit_id, coalesce(sb.saldos, 0) AS saldos, coalesce(sb.fisico, 0) AS fisico,
                   coalesce(sb.reservado, 0) AS reservado, coalesce(sb.bloqueado, 0) AS bloqueado,
                   coalesce(sb.invalidos, 0) AS invalidos
              FROM units u
              LEFT JOIN (SELECT unit_id, count(*) AS saldos, sum(on_hand) AS fisico, sum(reserved) AS reservado,
                                sum(blocked) AS bloqueado,
                                count(*) FILTER (WHERE on_hand < 0 OR reserved < 0 OR blocked < 0
                                                   OR reserved + blocked > on_hand) AS invalidos
                           FROM stock_balances GROUP BY unit_id) sb ON sb.unit_id = u.id) x
      LEFT JOIN (SELECT unit_id, count(*) AS movimentos, sum(on_hand_delta) AS lo, sum(reserved_delta) AS lr,
                        sum(blocked_delta) AS lb
                   FROM stock_movements GROUP BY unit_id) m USING (unit_id);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

-- As tabelas novas têm RLS forçada (também para o dono): a contagem passa rede por rede.
CREATE FUNCTION pg_temp.contar_etapa5() RETURNS TABLE (redes bigint, regras bigint, execucoes bigint,
  execucoes_com_falha bigint, relatorios bigint)
LANGUAGE plpgsql AS $$
DECLARE t uuid;
BEGIN
  redes := 0; regras := 0; execucoes := 0; execucoes_com_falha := 0; relatorios := 0;
  FOR t IN SELECT id FROM tenants ORDER BY id LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    redes := redes + 1;
    regras := regras + (SELECT count(*) FROM stock_alert_rules);
    execucoes := execucoes + (SELECT count(*) FROM stock_routine_runs);
    execucoes_com_falha := execucoes_com_falha + (SELECT count(*) FROM stock_routine_runs WHERE status = 'failed');
    relatorios := relatorios + (SELECT count(*) FROM stock_scheduled_reports);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
  RETURN NEXT;
END $$;

\echo '== O que a etapa 5 gravou no banco de teste (todas as redes)'
SELECT * FROM pg_temp.contar_etapa5();

-- 1. O banco como está (com a migração).
SELECT pg_temp.fotografar('com_migracao') \g /dev/null

-- 2. Desfaz a migração (só nesta transação).
DROP TABLE stock_scheduled_reports, stock_routine_runs, stock_alert_rules;
DROP FUNCTION stock_routine_runs_guard();
SELECT pg_temp.fotografar('antes') \g /dev/null

-- 3. Aplica a migração de novo, pelo arquivo.
\i apps/api/prisma/migrations/20261212100000_estoque_etapa5_inteligencia_gerencial/migration.sql
SELECT pg_temp.fotografar('depois') \g /dev/null

\echo '== Totais por fase (todas as redes e unidades)'
SELECT fase, count(DISTINCT tenant) AS redes, count(*) AS unidades, sum(saldos) AS saldos, sum(fisico) AS fisico,
       sum(reservado) AS reservado, sum(bloqueado) AS bloqueado, sum(movimentos) AS movimentos,
       sum(divergencias) AS divergencias, sum(invalidos) AS invalidos, sum(bloqueios) AS bloqueios,
       sum(bloqueios_abertos) AS bloqueios_abertos, sum(doses_em_bloqueio) AS doses_em_bloqueio,
       sum(equipamentos) AS equipamentos, sum(leituras) AS leituras, sum(pedidos_de_perda) AS pedidos_de_perda
  FROM snap GROUP BY fase ORDER BY CASE fase WHEN 'com_migracao' THEN 1 WHEN 'antes' THEN 2 ELSE 3 END;

\echo '== Saldo = razão (físico, reservado e bloqueado) e bloqueado = soma dos bloqueios abertos, por unidade, depois'
SELECT count(*) AS unidades,
       count(*) FILTER (WHERE fisico = razao_fisico AND reservado = razao_reservado AND bloqueado = razao_bloqueado)
         AS saldo_igual_razao,
       count(*) FILTER (WHERE bloqueado = doses_em_bloqueio) AS bloqueado_igual_bloqueios
  FROM snap WHERE fase = 'depois';

\echo '== Diferenças por unidade entre com a migração, antes e depois (vazio = nenhuma)'
(SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, bloqueios,
        bloqueios_abertos, doses_em_bloqueio, equipamentos, leituras, pedidos_de_perda FROM snap WHERE fase = 'antes'
 EXCEPT SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, bloqueios,
        bloqueios_abertos, doses_em_bloqueio, equipamentos, leituras, pedidos_de_perda FROM snap WHERE fase = 'depois')
UNION ALL
(SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, bloqueios,
        bloqueios_abertos, doses_em_bloqueio, equipamentos, leituras, pedidos_de_perda FROM snap WHERE fase = 'depois'
 EXCEPT SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, bloqueios,
        bloqueios_abertos, doses_em_bloqueio, equipamentos, leituras, pedidos_de_perda FROM snap WHERE fase = 'antes')
UNION ALL
(SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, bloqueios,
        bloqueios_abertos, doses_em_bloqueio, equipamentos, leituras, pedidos_de_perda FROM snap
  WHERE fase = 'com_migracao'
 EXCEPT SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, bloqueios,
        bloqueios_abertos, doses_em_bloqueio, equipamentos, leituras, pedidos_de_perda FROM snap WHERE fase = 'antes');

\echo '== As tabelas novas depois de reaplicar (vazias nesta transação) e com RLS forçada'
SELECT c.relname AS tabela, c.relrowsecurity AS rls, c.relforcerowsecurity AS forcada
  FROM pg_class c WHERE c.relname IN ('stock_alert_rules', 'stock_routine_runs', 'stock_scheduled_reports')
 ORDER BY c.relname;

ROLLBACK;
