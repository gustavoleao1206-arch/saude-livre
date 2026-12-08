-- Conciliação dos saldos antes e depois das migrações do ADR-0045, no banco de teste sl_integ_estoque_test (dados
-- sintéticos do E2E de ponta a ponta). Tudo numa transação desfeita no fim (ROLLBACK): o banco não muda.
\set ON_ERROR_STOP 1
\pset footer off
BEGIN;
CREATE TEMP TABLE snap (
  fase text, tenant uuid, unit uuid, saldos bigint, fisico bigint, reservado bigint, bloqueado bigint,
  movimentos bigint, razao_fisico bigint, razao_reservado bigint, razao_bloqueado bigint,
  divergencias bigint, invalidos bigint, minimos bigint, soma_minimos bigint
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
           (SELECT count(*) FROM stock_minimums sm WHERE sm.unit_id = x.unit_id),
           (SELECT coalesce(sum(sm.min_doses), 0) FROM stock_minimums sm WHERE sm.unit_id = x.unit_id)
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

-- 1. O banco como está (com as duas migrações).
SELECT pg_temp.fotografar('com_migracoes');

-- 2. Desfaz as duas migrações (só nesta transação).
ALTER TABLE stock_minimums DROP CONSTRAINT stock_minimums_max_check, DROP CONSTRAINT stock_minimums_ideal_check,
  DROP COLUMN max_doses, DROP COLUMN ideal_doses;
DO $$
DECLARE def text := pg_get_functiondef('vaccine_applications_guard'::regproc);
BEGIN
  IF position('''pending'', ''scheduled'', ''reserved''' IN def) = 0 THEN RAISE EXCEPTION 'guarda inesperada'; END IF;
  EXECUTE replace(def, '''pending'', ''scheduled'', ''reserved''', '''pending'', ''reserved''');
END $$;
SELECT pg_temp.fotografar('antes');

-- 3. Aplica as duas migrações de novo, pelos arquivos.
\i apps/api/prisma/migrations/20261208120000_estoque_central_etapa1/migration.sql
\i apps/api/prisma/migrations/20261208130000_estoque_aplicacao_com_direito_agendado/migration.sql
SELECT pg_temp.fotografar('depois');

\echo '== Totais por fase (todas as redes e unidades)'
SELECT fase, count(DISTINCT tenant) AS redes, count(*) AS unidades, sum(saldos) AS saldos, sum(fisico) AS fisico,
       sum(reservado) AS reservado, sum(bloqueado) AS bloqueado, sum(movimentos) AS movimentos,
       sum(divergencias) AS divergencias, sum(invalidos) AS invalidos, sum(minimos) AS minimos,
       sum(soma_minimos) AS soma_minimos
  FROM snap GROUP BY fase ORDER BY CASE fase WHEN 'com_migracoes' THEN 1 WHEN 'antes' THEN 2 ELSE 3 END;

\echo '== Saldo = razão (físico, reservado e bloqueado), por unidade, depois'
SELECT count(*) AS unidades,
       count(*) FILTER (WHERE fisico = razao_fisico AND reservado = razao_reservado AND bloqueado = razao_bloqueado)
         AS iguais
  FROM snap WHERE fase = 'depois';

\echo '== Diferenças por unidade entre antes e depois (vazio = nenhuma)'
(SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, minimos, soma_minimos
   FROM snap WHERE fase = 'antes'
 EXCEPT
 SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, minimos, soma_minimos
   FROM snap WHERE fase = 'depois')
UNION ALL
(SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, minimos, soma_minimos
   FROM snap WHERE fase = 'depois'
 EXCEPT
 SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, minimos, soma_minimos
   FROM snap WHERE fase = 'antes');

ROLLBACK;
