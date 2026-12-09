-- Conciliação antes e depois da migração da etapa 4 do ADR-0045 (20261209180000), no banco de teste
-- sl_integ_estoque_test (dados sintéticos do E2E de ponta a ponta). Tudo numa transação desfeita no fim (ROLLBACK):
-- o banco não muda. Confere que a migração não mexe em saldo, razão, bloqueio nem equipamento, e mostra o que a
-- primeira passada da rotina do vencido vai bloquear (só o bloqueado muda; o físico continua até o descarte).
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

-- As tabelas têm RLS forçada (também para o dono): a contagem passa rede por rede.
CREATE FUNCTION pg_temp.contar_etapa4() RETURNS TABLE (redes bigint, avaliacoes bigint, itens_afetados bigint,
  ocorrencias bigint, lotes_em_equipamento bigint, descartes bigint, itens_de_descarte bigint, arquivos bigint,
  quarentenas bigint)
LANGUAGE plpgsql AS $$
DECLARE t uuid;
BEGIN
  redes := 0; avaliacoes := 0; itens_afetados := 0; ocorrencias := 0; lotes_em_equipamento := 0; descartes := 0;
  itens_de_descarte := 0; arquivos := 0; quarentenas := 0;
  FOR t IN SELECT id FROM tenants ORDER BY id LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    redes := redes + 1;
    avaliacoes := avaliacoes + (SELECT count(*) FROM stock_block_evaluations);
    itens_afetados := itens_afetados + (SELECT count(*) FROM stock_block_appointment_items);
    ocorrencias := ocorrencias + (SELECT count(*) FROM cold_equipment_events);
    lotes_em_equipamento := lotes_em_equipamento + (SELECT count(*) FROM stock_lot_locations);
    descartes := descartes + (SELECT count(*) FROM stock_disposals);
    itens_de_descarte := itens_de_descarte + (SELECT count(*) FROM stock_disposal_items);
    arquivos := arquivos + (SELECT count(*) FROM stock_attachments);
    quarentenas := quarentenas + (SELECT count(*) FROM stock_blocks WHERE quarantine_reason IS NOT NULL);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
  RETURN NEXT;
END $$;

-- O que a primeira passada da rotina do vencido vai bloquear: doses livres ou reservadas de lote vencido no dia da
-- unidade (a mesma regra do `stock_post`). Só o bloqueado muda; o físico e o razão do físico ficam iguais.
CREATE FUNCTION pg_temp.vencido_a_bloquear() RETURNS TABLE (redes bigint, unidades bigint, lotes bigint,
  doses_livres bigint, doses_reservadas bigint)
LANGUAGE plpgsql AS $$
DECLARE t uuid;
BEGIN
  redes := 0; unidades := 0; lotes := 0; doses_livres := 0; doses_reservadas := 0;
  FOR t IN SELECT id FROM tenants ORDER BY id LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    SELECT redes + CASE WHEN count(*) > 0 THEN 1 ELSE 0 END, unidades + count(DISTINCT b.unit_id),
           lotes + count(*), doses_livres + coalesce(sum(b.on_hand - b.reserved - b.blocked), 0),
           doses_reservadas + coalesce(sum(b.reserved), 0)
      INTO redes, unidades, lotes, doses_livres, doses_reservadas
      FROM stock_balances b
      JOIN stock_lots l ON l.tenant_id = b.tenant_id AND l.id = b.lot_id
      JOIN units u ON u.tenant_id = b.tenant_id AND u.id = b.unit_id
     WHERE b.on_hand > b.blocked AND l.expires_on < (now() AT TIME ZONE u.timezone)::date;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
  RETURN NEXT;
END $$;

\echo '== O que a etapa 4 gravou no banco do E2E (todas as redes)'
SELECT * FROM pg_temp.contar_etapa4();

-- 1. O banco como está (com a migração).
SELECT pg_temp.fotografar('com_migracao') \g /dev/null

-- 2. Desfaz a migração (só nesta transação). Antes, as linhas novas que apontam bloqueios e leituras: a quarentena e a
--    excursão com equipamento continuam como bloqueios (as colunas novas saem).
DROP TABLE stock_attachments, stock_disposal_items, stock_disposals, stock_lot_locations, cold_equipment_events,
  stock_block_appointment_items, stock_block_evaluations;
DROP FUNCTION stock_disposal_items_guard();
DROP FUNCTION stock_disposals_guard();
ALTER TABLE stock_blocks DROP COLUMN quarantine_reason, DROP COLUMN equipment_id, DROP COLUMN reading_id;
ALTER TABLE cold_equipments DROP COLUMN manufacturer, DROP COLUMN model, DROP COLUMN serial_number,
  DROP COLUMN capacity_liters, DROP COLUMN location, DROP COLUMN installed_on, DROP COLUMN technical_responsible,
  DROP COLUMN backup_power, DROP COLUMN contingency_plan;
-- O CHECK antigo dos motivos só cabe sem os motivos novos: com eles, o desfazer pararia aqui (e diria quantos).
\echo '== Pedidos de perda com os motivos novos (precisam ser 0 para o CHECK antigo)'
SELECT count(*) AS pedidos_com_motivo_novo FROM stock_requests
 WHERE loss_reason IN ('damage', 'conservation_failure', 'transport_failure', 'missing', 'technical_loss',
                       'authorized_disposal');
ALTER TABLE stock_requests DROP CONSTRAINT stock_requests_loss_reason_check;
ALTER TABLE stock_requests ADD CONSTRAINT stock_requests_loss_reason_check CHECK ("loss_reason" IS NULL OR
  "loss_reason" IN ('expired', 'broken', 'temperature_excursion', 'opened_vial_expired', 'quality_deviation', 'other'))
  NOT VALID;
SELECT pg_temp.fotografar('antes') \g /dev/null

-- 3. Aplica a migração de novo, pelo arquivo.
\i apps/api/prisma/migrations/20261209180000_estoque_etapa4_gestao_sanitaria/migration.sql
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

\echo '== A primeira passada da rotina do vencido vai bloquear (o físico não muda)'
SELECT * FROM pg_temp.vencido_a_bloquear();

ROLLBACK;
