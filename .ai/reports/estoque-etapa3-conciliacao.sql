-- Conciliação antes e depois da migração da etapa 3 do ADR-0045 (20261209100000), no banco de teste
-- sl_integ_estoque_test (dados sintéticos do E2E de ponta a ponta). Tudo numa transação desfeita no fim (ROLLBACK):
-- o banco não muda. Além dos saldos e do razão (como na etapa 2), confere o que a etapa 3 promete não mexer: os
-- preços de venda, os pedidos de compra (e os itens) e os mínimos.
\set ON_ERROR_STOP 1
\pset footer off
BEGIN;
CREATE TEMP TABLE snap (
  fase text, tenant uuid, unit uuid, saldos bigint, fisico bigint, reservado bigint, bloqueado bigint,
  movimentos bigint, razao_fisico bigint, razao_reservado bigint, razao_bloqueado bigint,
  divergencias bigint, invalidos bigint, bloqueios_abertos bigint, doses_em_bloqueio bigint,
  pedidos bigint, pedidos_total numeric, itens_de_pedido bigint, doses_pedidas bigint,
  minimos bigint, minimo_soma bigint, ideal_soma bigint, maximo_soma bigint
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
             WHERE b.unit_id = x.unit_id AND b.ended_at IS NULL),
           (SELECT count(*) FROM purchase_orders o WHERE o.unit_id = x.unit_id),
           (SELECT coalesce(sum(o.total), 0) FROM purchase_orders o WHERE o.unit_id = x.unit_id),
           (SELECT count(*) FROM purchase_order_items i JOIN purchase_orders o ON o.tenant_id = i.tenant_id
              AND o.id = i.order_id WHERE o.unit_id = x.unit_id),
           (SELECT coalesce(sum(i.doses), 0) FROM purchase_order_items i JOIN purchase_orders o
              ON o.tenant_id = i.tenant_id AND o.id = i.order_id WHERE o.unit_id = x.unit_id),
           (SELECT count(*) FROM stock_minimums s WHERE s.unit_id = x.unit_id),
           (SELECT coalesce(sum(s.min_doses), 0) FROM stock_minimums s WHERE s.unit_id = x.unit_id),
           (SELECT coalesce(sum(s.ideal_doses), 0) FROM stock_minimums s WHERE s.unit_id = x.unit_id),
           (SELECT coalesce(sum(s.max_doses), 0) FROM stock_minimums s WHERE s.unit_id = x.unit_id)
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

-- As tabelas têm RLS forçada (também para o dono): a contagem passa rede por rede.
CREATE FUNCTION pg_temp.contar_etapa3() RETURNS TABLE (redes bigint, cotacoes bigint, cotacoes_com_pedidos bigint,
  propostas bigint, precos_cotados bigint, pedidos_de_cotacao bigint, parametros_de_margem bigint, precos_de_venda bigint,
  soma_precos_de_venda numeric)
LANGUAGE plpgsql AS $$
DECLARE t uuid;
BEGIN
  redes := 0; cotacoes := 0; cotacoes_com_pedidos := 0; propostas := 0; precos_cotados := 0; pedidos_de_cotacao := 0;
  parametros_de_margem := 0; precos_de_venda := 0; soma_precos_de_venda := 0;
  FOR t IN SELECT id FROM tenants ORDER BY id LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    redes := redes + 1;
    cotacoes := cotacoes + (SELECT count(*) FROM purchase_quotes);
    cotacoes_com_pedidos := cotacoes_com_pedidos + (SELECT count(*) FROM purchase_quotes WHERE status = 'ordered');
    propostas := propostas + (SELECT count(*) FROM purchase_quote_suppliers WHERE status <> 'waiting');
    precos_cotados := precos_cotados + (SELECT count(*) FROM purchase_quote_prices);
    pedidos_de_cotacao := pedidos_de_cotacao + (SELECT count(*) FROM purchase_orders WHERE quote_id IS NOT NULL);
    parametros_de_margem := parametros_de_margem + (SELECT count(*) FROM stock_margin_settings);
    precos_de_venda := precos_de_venda + (SELECT count(*) FROM sale_prices);
    soma_precos_de_venda := soma_precos_de_venda + (SELECT coalesce(sum(price), 0) FROM sale_prices);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
  RETURN NEXT;
END $$;

\echo '== O que a etapa 3 gravou no banco do E2E (todas as redes)'
SELECT * FROM pg_temp.contar_etapa3();

-- 1. O banco como está (com a migração).
SELECT pg_temp.fotografar('com_migracao') \g /dev/null
CREATE TEMP TABLE precos_com AS SELECT * FROM pg_temp.contar_etapa3();

-- 2. Desfaz a migração (só nesta transação): a coluna e o gatilho do pedido, as quatro tabelas da cotação, os
--    parâmetros de margem e as funções.
DROP TRIGGER purchase_orders_quote_guard ON purchase_orders;
DROP FUNCTION purchase_orders_quote_guard();
ALTER TABLE purchase_orders DROP COLUMN quote_id;
DROP TABLE purchase_quote_prices, purchase_quote_suppliers, purchase_quote_items, purchase_quotes,
  stock_margin_settings;
DROP FUNCTION purchase_quote_children_guard();
DROP FUNCTION purchase_quotes_guard();
SELECT pg_temp.fotografar('antes') \g /dev/null

-- 3. Aplica a migração de novo, pelo arquivo.
\i apps/api/prisma/migrations/20261209100000_estoque_etapa3_compras_e_margens/migration.sql
SELECT pg_temp.fotografar('depois') \g /dev/null

\echo '== Totais por fase (todas as redes e unidades)'
SELECT fase, count(DISTINCT tenant) AS redes, count(*) AS unidades, sum(saldos) AS saldos, sum(fisico) AS fisico,
       sum(reservado) AS reservado, sum(bloqueado) AS bloqueado, sum(movimentos) AS movimentos,
       sum(divergencias) AS divergencias, sum(invalidos) AS invalidos, sum(pedidos) AS pedidos,
       sum(pedidos_total) AS pedidos_total, sum(doses_pedidas) AS doses_pedidas, sum(minimos) AS minimos,
       sum(minimo_soma) AS minimo_soma, sum(ideal_soma) AS ideal_soma, sum(maximo_soma) AS maximo_soma
  FROM snap GROUP BY fase ORDER BY CASE fase WHEN 'com_migracao' THEN 1 WHEN 'antes' THEN 2 ELSE 3 END;

\echo '== Preços de venda (todas as redes): com a migração e depois de refazê-la'
SELECT 'com_migracao' AS fase, precos_de_venda, soma_precos_de_venda FROM precos_com
UNION ALL
SELECT 'depois', precos_de_venda, soma_precos_de_venda FROM pg_temp.contar_etapa3();

\echo '== Saldo = razão (físico, reservado e bloqueado) e bloqueado = soma dos bloqueios abertos, por unidade, depois'
SELECT count(*) AS unidades,
       count(*) FILTER (WHERE fisico = razao_fisico AND reservado = razao_reservado AND bloqueado = razao_bloqueado)
         AS saldo_igual_razao,
       count(*) FILTER (WHERE bloqueado = doses_em_bloqueio) AS bloqueado_igual_bloqueios
  FROM snap WHERE fase = 'depois';

\echo '== Diferenças por unidade entre com a migração, antes e depois (vazio = nenhuma)'
(SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, bloqueios_abertos,
        doses_em_bloqueio, pedidos, pedidos_total, itens_de_pedido, doses_pedidas, minimos, minimo_soma,
        ideal_soma, maximo_soma FROM snap WHERE fase = 'antes'
 EXCEPT SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, bloqueios_abertos,
        doses_em_bloqueio, pedidos, pedidos_total, itens_de_pedido, doses_pedidas, minimos, minimo_soma,
        ideal_soma, maximo_soma FROM snap WHERE fase = 'depois')
UNION ALL
(SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, bloqueios_abertos,
        doses_em_bloqueio, pedidos, pedidos_total, itens_de_pedido, doses_pedidas, minimos, minimo_soma,
        ideal_soma, maximo_soma FROM snap WHERE fase = 'depois'
 EXCEPT SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, bloqueios_abertos,
        doses_em_bloqueio, pedidos, pedidos_total, itens_de_pedido, doses_pedidas, minimos, minimo_soma,
        ideal_soma, maximo_soma FROM snap WHERE fase = 'antes')
UNION ALL
(SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, bloqueios_abertos,
        doses_em_bloqueio, pedidos, pedidos_total, itens_de_pedido, doses_pedidas, minimos, minimo_soma,
        ideal_soma, maximo_soma FROM snap WHERE fase = 'com_migracao'
 EXCEPT SELECT tenant, unit, saldos, fisico, reservado, bloqueado, movimentos, divergencias, invalidos, bloqueios_abertos,
        doses_em_bloqueio, pedidos, pedidos_total, itens_de_pedido, doses_pedidas, minimos, minimo_soma,
        ideal_soma, maximo_soma FROM snap WHERE fase = 'antes');

ROLLBACK;
