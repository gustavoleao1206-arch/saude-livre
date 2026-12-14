-- Conciliação antes e depois da migração do cadastro pendente do saldo inicial (20261214100000, contratos 0.57.0,
-- ADR-0045), no banco de teste sl_integ_estoque_test (dados sintéticos do E2E e dos testes). Tudo numa transação
-- desfeita no fim (ROLLBACK): o banco não muda. Confere que a migração não mexe em saldo, razão, bloqueio nem pedido:
-- ela só cria as três tabelas do cadastro pendente (registro, razão dele e contagem no inventário), as duas colunas
-- novas dos pedidos (vazias nos pedidos que já existem) e troca as duas restrições do tipo do pedido (aditivas).
\set ON_ERROR_STOP 1
\pset footer off
BEGIN;
CREATE TEMP TABLE snap (
  fase text, tenant uuid, unit uuid, saldos bigint, fisico bigint, reservado bigint, bloqueado bigint,
  movimentos bigint, razao_fisico bigint, razao_reservado bigint, razao_bloqueado bigint,
  divergencias bigint, invalidos bigint, bloqueios bigint, bloqueios_abertos bigint, doses_em_bloqueio bigint,
  pedidos bigint, pedidos_pendentes bigint, inventarios bigint, contagens bigint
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
           (SELECT count(*) FROM stock_requests q WHERE q.unit_id = x.unit_id),
           (SELECT count(*) FROM stock_requests q WHERE q.unit_id = x.unit_id AND q.status = 'pending'),
           (SELECT count(*) FROM stock_inventories i WHERE i.unit_id = x.unit_id),
           (SELECT count(*) FROM stock_inventory_counts c JOIN stock_inventories i ON i.tenant_id = c.tenant_id
              AND i.id = c.inventory_id WHERE i.unit_id = x.unit_id)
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
CREATE FUNCTION pg_temp.contar_pendente() RETURNS TABLE (redes bigint, registros bigint, abertos bigint,
  doses_pendentes bigint, lancamentos bigint, razao_diferente bigint, contagens bigint, pedidos_de_completar bigint,
  saldos_iniciais_com_pendentes bigint)
LANGUAGE plpgsql AS $$
DECLARE t uuid;
BEGIN
  redes := 0; registros := 0; abertos := 0; doses_pendentes := 0; lancamentos := 0; razao_diferente := 0;
  contagens := 0; pedidos_de_completar := 0; saldos_iniciais_com_pendentes := 0;
  FOR t IN SELECT id FROM tenants ORDER BY id LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    redes := redes + 1;
    registros := registros + (SELECT count(*) FROM stock_pending_items);
    abertos := abertos + (SELECT count(*) FROM stock_pending_items WHERE doses_remaining > 0);
    doses_pendentes := doses_pendentes + (SELECT coalesce(sum(doses_remaining), 0) FROM stock_pending_items);
    lancamentos := lancamentos + (SELECT count(*) FROM stock_pending_movements);
    razao_diferente := razao_diferente + (
      SELECT count(*) FROM stock_pending_items i
       WHERE i.doses_remaining <> coalesce((SELECT sum(m.doses_delta) FROM stock_pending_movements m
                                             WHERE m.tenant_id = i.tenant_id AND m.pending_item_id = i.id), 0));
    contagens := contagens + (SELECT count(*) FROM stock_inventory_pending_counts);
    pedidos_de_completar := pedidos_de_completar + (SELECT count(*) FROM stock_requests WHERE kind = 'pending_completion');
    saldos_iniciais_com_pendentes := saldos_iniciais_com_pendentes + (
      SELECT count(*) FROM stock_requests WHERE kind = 'opening' AND pending_lines <> '[]'::jsonb);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
  RETURN NEXT;
END $$;

\echo '== O que o cadastro pendente gravou no banco de teste (todas as redes)'
SELECT * FROM pg_temp.contar_pendente();

-- 1. O banco como está (com a migração).
SELECT pg_temp.fotografar('com_migracao') \g /dev/null

-- 2. Desfaz a migração (só nesta transação). Sem pedido de completar no banco de teste, as restrições antigas voltam
--    validadas.
DROP TABLE stock_inventory_pending_counts, stock_pending_movements, stock_pending_items;
DROP FUNCTION stock_pending_movements_post();
DROP FUNCTION stock_pending_items_insert_guard();
DROP INDEX stock_requests_pending_completion_key, stock_requests_pending_item_idx;
ALTER TABLE stock_requests DROP CONSTRAINT stock_requests_kind_fields_check;
ALTER TABLE stock_requests DROP CONSTRAINT stock_requests_kind_check;
ALTER TABLE stock_requests ADD CONSTRAINT stock_requests_kind_check CHECK ("kind" IN (
  'receipt_reversal', 'supplier_return', 'loss', 'opening', 'lot_expiry_correction'));
ALTER TABLE stock_requests ADD CONSTRAINT stock_requests_kind_fields_check CHECK (
  ("kind" <> 'loss' OR "loss_reason" IS NOT NULL)
  AND ("kind" <> 'receipt_reversal' OR "receipt_id" IS NOT NULL)
  AND ("kind" <> 'supplier_return' OR ("supplier_id" IS NOT NULL AND "return_invoice_key" IS NOT NULL))
  AND ("kind" <> 'lot_expiry_correction' OR ("lot_id" IS NOT NULL AND "new_expires_on" IS NOT NULL)));
ALTER TABLE stock_requests DROP COLUMN pending_lines, DROP COLUMN pending_item_id;
SELECT pg_temp.fotografar('antes') \g /dev/null

-- 3. Aplica a migração de novo, pelo arquivo.
\i apps/api/prisma/migrations/20261214100000_estoque_cadastro_pendente/migration.sql
SELECT pg_temp.fotografar('depois') \g /dev/null

\echo '== Totais por fase (todas as redes e unidades)'
SELECT fase, count(DISTINCT tenant) AS redes, count(*) AS unidades, sum(saldos) AS saldos, sum(fisico) AS fisico,
       sum(reservado) AS reservado, sum(bloqueado) AS bloqueado, sum(movimentos) AS movimentos,
       sum(divergencias) AS divergencias, sum(invalidos) AS invalidos, sum(bloqueios) AS bloqueios,
       sum(bloqueios_abertos) AS bloqueios_abertos, sum(doses_em_bloqueio) AS doses_em_bloqueio,
       sum(pedidos) AS pedidos, sum(pedidos_pendentes) AS pedidos_pendentes, sum(inventarios) AS inventarios,
       sum(contagens) AS contagens
  FROM snap GROUP BY fase ORDER BY CASE fase WHEN 'com_migracao' THEN 1 WHEN 'antes' THEN 2 ELSE 3 END;

\echo '== Saldo = razão (físico, reservado e bloqueado) e bloqueado = soma dos bloqueios abertos, por unidade, depois'
SELECT count(*) AS unidades,
       count(*) FILTER (WHERE fisico = razao_fisico AND reservado = razao_reservado AND bloqueado = razao_bloqueado)
         AS saldo_igual_razao,
       count(*) FILTER (WHERE bloqueado = doses_em_bloqueio) AS bloqueado_igual_bloqueios
  FROM snap WHERE fase = 'depois';

\echo '== Diferenças por unidade entre com a migração, antes e depois (vazio = nenhuma)'
(SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, bloqueios,
        bloqueios_abertos, doses_em_bloqueio, pedidos, pedidos_pendentes, inventarios, contagens
   FROM snap WHERE fase = 'antes'
 EXCEPT SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, bloqueios,
        bloqueios_abertos, doses_em_bloqueio, pedidos, pedidos_pendentes, inventarios, contagens
   FROM snap WHERE fase = 'depois')
UNION ALL
(SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, bloqueios,
        bloqueios_abertos, doses_em_bloqueio, pedidos, pedidos_pendentes, inventarios, contagens
   FROM snap WHERE fase = 'depois'
 EXCEPT SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, bloqueios,
        bloqueios_abertos, doses_em_bloqueio, pedidos, pedidos_pendentes, inventarios, contagens
   FROM snap WHERE fase = 'antes')
UNION ALL
(SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, bloqueios,
        bloqueios_abertos, doses_em_bloqueio, pedidos, pedidos_pendentes, inventarios, contagens
   FROM snap WHERE fase = 'com_migracao'
 EXCEPT SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, bloqueios,
        bloqueios_abertos, doses_em_bloqueio, pedidos, pedidos_pendentes, inventarios, contagens
   FROM snap WHERE fase = 'antes');

\echo '== Os pedidos que já existiam ficam com as colunas novas vazias (depois)'
CREATE FUNCTION pg_temp.pedidos_depois() RETURNS TABLE (pedidos bigint, com_coluna_nova_preenchida bigint)
LANGUAGE plpgsql AS $$
DECLARE t uuid;
BEGIN
  pedidos := 0; com_coluna_nova_preenchida := 0;
  FOR t IN SELECT id FROM tenants ORDER BY id LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    pedidos := pedidos + (SELECT count(*) FROM stock_requests);
    com_coluna_nova_preenchida := com_coluna_nova_preenchida + (
      SELECT count(*) FROM stock_requests WHERE pending_lines <> '[]'::jsonb OR pending_item_id IS NOT NULL);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
  RETURN NEXT;
END $$;
SELECT * FROM pg_temp.pedidos_depois();

\echo '== As tabelas novas depois de reaplicar (vazias nesta transação), com RLS forçada, e os gatilhos'
SELECT c.relname AS tabela, c.relrowsecurity AS rls, c.relforcerowsecurity AS forcada
  FROM pg_class c
 WHERE c.relname IN ('stock_pending_items', 'stock_pending_movements', 'stock_inventory_pending_counts')
 ORDER BY c.relname;
SELECT tgrelid::regclass AS tabela, tgname AS gatilho
  FROM pg_trigger
 WHERE NOT tgisinternal AND tgrelid::regclass::text IN ('stock_pending_items', 'stock_pending_movements')
 ORDER BY 1, 2;
SELECT * FROM pg_temp.contar_pendente();

ROLLBACK;
