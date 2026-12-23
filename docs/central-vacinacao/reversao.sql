-- Desfaz a migração 20261224100000_m08_central_de_vacinacao (ADR-0068). NÃO é o caminho normal de volta.
--
-- Para voltar à tela anterior, esvazie VACCINATION_CENTER_UNITS e reinicie: nada no banco muda. A versão anterior do sistema
-- também funciona com a migração aplicada. Este arquivo existe para o caso de se precisar do esquema antigo, e só roda
-- enquanto a Central não gravou nada: reação, retorno e correção são registros de saúde e não se apagam.
--
-- Rode como sl_owner, com backup conferido e a API parada. Refazer: aplicar a migração de novo (ela volta a aparecer como
-- pendente).
BEGIN;
SET LOCAL lock_timeout = '5s';

-- O dono do banco também obedece ao RLS forçado: a conferência e a retirada das tabelas valem para todas as redes.
DO $$
DECLARE
  t text;
  n bigint := 0;
  parte bigint;
BEGIN
  -- Só para ensaio numa cópia de teste, nunca com dado real.
  IF current_setting('central.descartar_dados_de_teste', true) = 'sim' AND current_database() LIKE '%\_test' THEN
    RETURN;
  END IF;
  FOREACH t IN ARRAY ARRAY['adverse_events', 'dose_forecasts', 'vaccination_schedule_approvals'] LOOP
    EXECUTE format('ALTER TABLE public.%I NO FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('SELECT count(*) FROM public.%I', t) INTO parte;
    n := n + parte;
  END LOOP;
  ALTER TABLE public.vaccine_applications NO FORCE ROW LEVEL SECURITY;
  SELECT count(*) INTO parte FROM public.vaccine_applications
   WHERE rectifies_id IS NOT NULL OR backdate_reason IS NOT NULL OR notes IS NOT NULL OR guidance IS NOT NULL;
  ALTER TABLE public.vaccine_applications FORCE ROW LEVEL SECURITY;
  n := n + parte;
  IF n > 0 THEN
    RAISE EXCEPTION 'A Central já gravou % registro(s): desligue a tela em vez de desfazer a migração', n;
  END IF;
END
$$;

DROP TRIGGER "vaccine_applications_close_forecast" ON "vaccine_applications";
DROP TRIGGER "dose_entitlements_close_forecast" ON "dose_entitlements";
DROP TABLE "adverse_event_entries";
DROP TABLE "adverse_events";
DROP TABLE "dose_forecasts";
DROP TABLE "vaccination_schedule_approvals";
DROP FUNCTION "adverse_events_guard"();
DROP FUNCTION "dose_forecasts_close"();
DROP FUNCTION "dose_forecasts_guard"();

-- As definições de antes, sem mudança: a guarda da aplicação (20261208130000), a baixa e o custo do estoque (20261218190000),
-- a receita por dose e a conferência das datas dela (20261219230000) e os fatos contábeis do estoque (20261220110000).
CREATE OR REPLACE FUNCTION "vaccine_applications_guard"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
  v_ok boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'vaccine_applications não é excluída' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Linha de outro tenant: o RLS recusa (WITH CHECK) sem a guarda se adiantar, como nas guardas do M06.
  IF current_user <> 'sl_app' OR NEW.tenant_id IS DISTINCT FROM NULLIF(current_setting('app.tenant_id', true), '')::uuid THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- Quem aplica é quem está na sessão, com o registro profissional em vigor.
    SELECT EXISTS (
      SELECT 1 FROM public.professional_registries r
       WHERE r.tenant_id = NEW.tenant_id AND r.user_id = NEW.applied_by
         AND (r.council, r.number, r.uf) = (NEW.vaccinator_council, NEW.vaccinator_number, NEW.vaccinator_uf)
         AND r.cns_ciphertext IS NOT DISTINCT FROM NEW.vaccinator_cns_ciphertext)
      INTO v_ok;
    IF NEW.applied_by IS DISTINCT FROM v_user OR NOT v_ok THEN
      RAISE EXCEPTION 'application_context: vacinador sem registro profissional ou fora da sessão'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'application_context';
    END IF;
    -- O direito de dose: pendente, agendado (a reserva caiu) ou reservado, da mesma pessoa e da mesma vacina.
    SELECT EXISTS (
      SELECT 1 FROM public.dose_entitlements e
       WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.entitlement_id AND e.status IN ('pending', 'scheduled', 'reserved')
         AND e.beneficiary_person_id = NEW.patient_person_id AND e.vaccine_id = NEW.vaccine_id)
      INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'application_context: direito de dose indisponível para esta pessoa e vacina'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'application_context';
    END IF;
    -- O lote é da apresentação, que é da vacina; o movimento é o consumo de uma dose desse lote na unidade.
    SELECT EXISTS (
      SELECT 1 FROM public.stock_lots l
        JOIN public.vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
        JOIN public.stock_movements m ON m.tenant_id = l.tenant_id AND m.id = NEW.stock_movement_id
       WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.lot_id AND l.product_id = NEW.product_id
         AND p.vaccine_id = NEW.vaccine_id AND m.kind = 'consume' AND m.lot_id = NEW.lot_id
         AND m.unit_id = NEW.unit_id AND m.on_hand_delta = -1 AND m.recorded_by = NEW.applied_by)
      INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'application_context: lote, apresentação ou consumo não conferem com a aplicação'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'application_context';
    END IF;
    IF NEW.reversed_at IS NOT NULL OR NEW.reversal_loss_movement_id IS NOT NULL THEN
      RAISE EXCEPTION 'application_context: a aplicação nasce sem estorno'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'application_context';
    END IF;
    RETURN NEW;
  END IF;
  -- UPDATE: só o estorno, uma vez, por quem está na sessão, com a devolução da dose ao mesmo lote.
  IF (NEW.tenant_id, NEW.id, NEW.unit_id, NEW.patient_person_id, NEW.guardian_person_id, NEW.entitlement_id,
      NEW.vaccine_id, NEW.product_id, NEW.lot_id, NEW.dose, NEW.route, NEW.site, NEW.applied_at, NEW.applied_by,
      NEW.vaccinator_council, NEW.vaccinator_number, NEW.vaccinator_uf, NEW.screening_version, NEW.alerts,
      NEW.risk_confirmation, NEW.lot_reason, NEW.stock_movement_id, NEW.created_at, NEW.vaccinator_cns_ciphertext)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.unit_id, OLD.patient_person_id, OLD.guardian_person_id, OLD.entitlement_id,
      OLD.vaccine_id, OLD.product_id, OLD.lot_id, OLD.dose, OLD.route, OLD.site, OLD.applied_at, OLD.applied_by,
      OLD.vaccinator_council, OLD.vaccinator_number, OLD.vaccinator_uf, OLD.screening_version, OLD.alerts,
      OLD.risk_confirmation, OLD.lot_reason, OLD.stock_movement_id, OLD.created_at, OLD.vaccinator_cns_ciphertext)
     OR OLD.reversed_at IS NOT NULL OR NEW.reversed_at IS NULL OR NEW.reversed_by IS DISTINCT FROM v_user THEN
    RAISE EXCEPTION 'application_immutable: a aplicação só recebe o estorno, uma vez, por outra pessoa'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'application_immutable';
  END IF;
  SELECT EXISTS (
    SELECT 1 FROM public.stock_movements m
     WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.reversal_movement_id AND m.kind = 'application_reversal'
       AND m.reverses_id = NEW.stock_movement_id AND m.lot_id = NEW.lot_id AND m.unit_id = NEW.unit_id)
    INTO v_ok;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'application_immutable: o estorno precisa devolver a dose ao mesmo lote e unidade'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'application_immutable';
  END IF;
  -- M09 (C-26): produto descartado — a perda física de uma dose do mesmo lote e unidade, por quem estorna.
  IF NEW.reversal_loss_movement_id IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM public.stock_movements m
       WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.reversal_loss_movement_id AND m.kind = 'loss'
         AND m.lot_id = NEW.lot_id AND m.unit_id = NEW.unit_id AND m.on_hand_delta = -1 AND m.recorded_by = v_user)
      INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'application_immutable: o descarte é a perda de uma dose do mesmo lote e unidade, por quem estorna'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'application_immutable';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION "stock_post"(
  p_unit_id uuid,
  p_lot_id uuid,
  p_kind text,
  p_on_hand_delta integer,
  p_reserved_delta integer,
  p_blocked_delta integer,
  p_block_id uuid,
  p_reason text,
  p_note text,
  p_receipt_id uuid,
  p_receipt_item_lot_id uuid,
  p_inventory_id uuid,
  p_request_id uuid,
  p_reverses_id uuid,
  p_recorded_by uuid,
  -- O custo por dose do saldo inicial (os outros tipos têm o custo no próprio documento ou na média).
  p_unit_cost numeric DEFAULT NULL,
  -- A saída de onde estas doses vieram (a chegada ou a devolução de uma transferência).
  p_cost_source_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_source uuid := coalesce(p_cost_source_id, CASE WHEN p_kind = 'application_reversal' THEN p_reverses_id END);
  v_entity uuid;
  v_product uuid;
  v_expires date;
  v_today date;
  v_bal public.stock_balances%ROWTYPE;
  v_block public.stock_blocks%ROWTYPE;
  v_unit_cost numeric;
  v_total_cost numeric;
  v_uncosted integer;
  v_seq bigint;
  v_id uuid;
BEGIN
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'stock_post exige app.tenant_id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- ADR-0034: só nas redes que operam; a rede em encerramento está congelada (como a stock_block_move).
  IF NOT EXISTS (SELECT 1 FROM public.job_tenant_ids() AS t(id) WHERE t.id = v_tenant) THEN
    RAISE EXCEPTION 'stock_post: a rede não está operando' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_unit_cost IS NOT NULL AND (p_kind <> 'opening' OR p_unit_cost < 0) THEN
    RAISE EXCEPTION 'stock_cost_source_mismatch: só o saldo inicial informa o custo'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_cost_source_mismatch';
  END IF;
  -- A trava do custo do CNPJ é a primeira (ADR-0053).
  IF p_on_hand_delta <> 0 THEN
    PERFORM stock_cost_lock(ARRAY[p_unit_id]);
  END IF;

  SELECT l.expires_on, l.product_id INTO v_expires, v_product FROM public.stock_lots l
   WHERE l.tenant_id = v_tenant AND l.id = p_lot_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'stock_post_not_found: lote inexistente' USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'stock_post_not_found';
  END IF;
  SELECT (now() AT TIME ZONE u.timezone)::date, u.legal_entity_id INTO v_today, v_entity FROM public.units u
   WHERE u.tenant_id = v_tenant AND u.id = p_unit_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'stock_post_not_found: unidade inexistente' USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'stock_post_not_found';
  END IF;

  -- Vencido nunca sai para uso nem volta ao disponível (2.4.11 e 2.4.12, no fuso da unidade).
  IF p_kind IN ('reserve', 'consume', 'transfer_out', 'transfer_in', 'unblock') AND v_expires < v_today THEN
    RAISE EXCEPTION 'stock_lot_expired: lote vencido' USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_lot_expired';
  END IF;

  -- O primeiro lançamento de custo do produto neste CNPJ abre a posição com o físico de antes dele.
  IF p_on_hand_delta <> 0 AND NOT EXISTS (
    SELECT 1 FROM public.stock_cost_positions c
     WHERE c.tenant_id = v_tenant AND c.legal_entity_id = v_entity AND c.product_id = v_product) THEN
    PERFORM stock_cost_open(v_tenant, v_entity, v_product);
  END IF;

  INSERT INTO public.stock_balances (tenant_id, unit_id, lot_id) VALUES (v_tenant, p_unit_id, p_lot_id)
    ON CONFLICT DO NOTHING;
  SELECT * INTO v_bal FROM public.stock_balances
   WHERE tenant_id = v_tenant AND unit_id = p_unit_id AND lot_id = p_lot_id FOR UPDATE;

  -- Um só invariante cobre tudo: nenhuma coluna negativa e reservado + bloqueado ≤ físico. Uma saída
  -- do físico sem mexer no bloqueado só cabe no disponível.
  IF v_bal.on_hand + p_on_hand_delta < 0 OR v_bal.reserved + p_reserved_delta < 0 OR v_bal.blocked + p_blocked_delta < 0
     OR (v_bal.reserved + p_reserved_delta) + (v_bal.blocked + p_blocked_delta) > v_bal.on_hand + p_on_hand_delta THEN
    RAISE EXCEPTION 'stock_insufficient_available: doses insuficientes no lote'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_insufficient_available';
  END IF;

  -- Cada dose bloqueada pertence a um bloqueio: a entrada no bloqueado enche o bloqueio até as doses
  -- iniciais; a saída esvazia, e o bloqueio termina ao chegar a zero.
  IF p_blocked_delta <> 0 THEN
    SELECT * INTO v_block FROM public.stock_blocks
     WHERE tenant_id = v_tenant AND id = p_block_id FOR UPDATE;
    IF NOT FOUND OR v_block.unit_id <> p_unit_id OR v_block.lot_id <> p_lot_id OR v_block.ended_at IS NOT NULL
       OR (p_blocked_delta > 0 AND v_block.doses_remaining + p_blocked_delta > v_block.doses_initial)
       OR (p_blocked_delta < 0 AND -p_blocked_delta > v_block.doses_remaining) THEN
      RAISE EXCEPTION 'stock_block_mismatch: bloqueio não confere com o lançamento'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_block_mismatch';
    END IF;
    UPDATE public.stock_blocks
       SET doses_remaining = doses_remaining + p_blocked_delta,
           ended_at = CASE WHEN p_blocked_delta < 0 AND doses_remaining + p_blocked_delta = 0 THEN now() END,
           ended_by = CASE WHEN p_blocked_delta < 0 AND doses_remaining + p_blocked_delta = 0 THEN p_recorded_by END
     WHERE tenant_id = v_tenant AND id = p_block_id;
  ELSIF p_block_id IS NOT NULL THEN
    RAISE EXCEPTION 'stock_block_mismatch: bloqueio informado sem doses bloqueadas'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_block_mismatch';
  END IF;

  IF p_on_hand_delta <> 0 THEN
    SELECT c.o_unit_cost, c.o_total_cost, c.o_uncosted, c.o_seq INTO v_unit_cost, v_total_cost, v_uncosted, v_seq
      FROM stock_cost_apply(v_tenant, v_entity, v_product, p_lot_id, p_kind, p_on_hand_delta, v_bal.on_hand,
                            v_bal.uncosted, p_receipt_item_lot_id, p_reverses_id, p_unit_cost, v_source) c;
  END IF;

  UPDATE public.stock_balances
     SET on_hand = on_hand + p_on_hand_delta,
         reserved = reserved + p_reserved_delta,
         blocked = blocked + p_blocked_delta,
         uncosted = uncosted + sign(p_on_hand_delta)::integer * coalesce(v_uncosted, 0),
         updated_at = now()
   WHERE tenant_id = v_tenant AND unit_id = p_unit_id AND lot_id = p_lot_id;

  INSERT INTO public.stock_movements (
    tenant_id, unit_id, lot_id, kind, on_hand_delta, reserved_delta, blocked_delta, reason, note,
    receipt_id, receipt_item_lot_id, block_id, inventory_id, request_id, reverses_id, recorded_by,
    unit_cost, total_cost, uncosted_doses, cost_seq, cost_source_id)
  VALUES (
    v_tenant, p_unit_id, p_lot_id, p_kind, p_on_hand_delta, p_reserved_delta, p_blocked_delta, p_reason, p_note,
    p_receipt_id, p_receipt_item_lot_id, p_block_id, p_inventory_id, p_request_id, p_reverses_id, p_recorded_by,
    v_unit_cost, v_total_cost, v_uncosted, v_seq, v_source)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;

CREATE OR REPLACE FUNCTION "stock_cost_apply"(
  p_tenant uuid, p_entity uuid, p_product uuid, p_lot_id uuid, p_kind text, p_delta integer,
  p_on_hand integer, p_uncosted integer, p_receipt_item_lot_id uuid, p_reverses_id uuid, p_unit_cost numeric,
  p_source_id uuid,
  OUT o_unit_cost numeric, OUT o_total_cost numeric, OUT o_uncosted integer, OUT o_seq bigint
)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_pos public.stock_cost_positions%ROWTYPE;
  v_source public.stock_movements%ROWTYPE;
  v_n integer := abs(p_delta);
  v_costed integer := 0;
  v_total numeric := 0;
  v_left_doses integer;
  v_left_value numeric;
  v_without numeric;
  v_cost numeric;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.job_tenant_ids() AS t(id) WHERE t.id = p_tenant) THEN
    RAISE EXCEPTION 'stock_post: a rede não está operando' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO STRICT v_pos FROM public.stock_cost_positions
   WHERE tenant_id = p_tenant AND legal_entity_id = p_entity AND product_id = p_product FOR UPDATE;

  IF p_source_id IS NOT NULL THEN
    SELECT * INTO v_source FROM public.stock_movements WHERE tenant_id = p_tenant AND id = p_source_id;
    IF NOT FOUND OR v_source.lot_id <> p_lot_id OR v_source.on_hand_delta >= 0 OR p_delta <= 0 THEN
      RAISE EXCEPTION 'stock_cost_source_mismatch: a origem do custo não é uma saída deste lote'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_cost_source_mismatch';
    END IF;
  END IF;

  IF p_delta > 0 THEN
    IF p_kind = 'entry' THEN
      -- O valor da nota para estas doses (a bonificação vale zero, e é um custo conhecido).
      SELECT v_n, round(ri.acquisition_cost * v_n / ri.doses, 4) INTO v_costed, v_total
        FROM public.stock_receipt_item_lots il
        JOIN public.stock_receipt_items ri ON ri.tenant_id = il.tenant_id AND ri.id = il.receipt_item_id
       WHERE il.tenant_id = p_tenant AND il.id = p_receipt_item_lot_id;
    ELSIF v_source.uncosted_doses IS NOT NULL THEN
      -- O que volta de uma saída (estorno da aplicação, chegada ou devolução da transferência) leva o custo que saiu. Numa
      -- volta em partes, a última leva o que sobrou: a soma das partes é o valor da saída.
      SELECT (abs(v_source.on_hand_delta) - v_source.uncosted_doses)
               - coalesce(sum(m.on_hand_delta - m.uncosted_doses), 0),
             v_source.total_cost - coalesce(sum(m.total_cost), 0)
        INTO v_left_doses, v_left_value
        FROM public.stock_movements m
       WHERE m.tenant_id = p_tenant AND m.cost_source_id = p_source_id AND m.uncosted_doses IS NOT NULL;
      v_costed := least(v_n, greatest(v_left_doses, 0));
      v_total := CASE
        WHEN v_costed = 0 THEN 0
        WHEN v_costed = v_left_doses THEN v_left_value
        ELSE round(v_left_value * v_costed / v_left_doses, 4) END;
    ELSIF p_kind = 'adjust_in' AND v_pos.doses > 0 THEN
      -- Sobra do inventário: pela média, que não muda.
      v_costed := v_n;
      v_total := round(v_pos.value * v_n / v_pos.doses, 4);
    ELSE
      -- O saldo inicial leva o custo documentado. Sem ele, e na volta de uma saída anterior à etapa, vale o custo
      -- conhecido do lote; sem nenhum, as doses entram sem custo.
      v_cost := coalesce(p_unit_cost, stock_cost_of_lot(p_tenant, p_lot_id));
      IF v_cost IS NOT NULL THEN
        v_costed := v_n;
        v_total := round(v_cost * v_n, 4);
      END IF;
    END IF;
    v_costed := coalesce(v_costed, 0);
    v_total := coalesce(v_total, 0);
    v_pos.doses := v_pos.doses + v_costed;
    v_pos.value := v_pos.value + v_total;
  ELSE
    -- No lote com doses com e sem custo, saem primeiro as que têm custo.
    v_costed := least(v_n, p_on_hand - p_uncosted, v_pos.doses);
    IF v_costed = v_pos.doses THEN
      v_total := v_pos.value;
    ELSE
      IF p_kind = 'reversal' AND v_costed = v_n THEN
        v_without := stock_cost_without(p_tenant, p_entity, p_product, p_reverses_id, v_n, v_pos.doses - v_n);
      END IF;
      v_total := CASE
        WHEN v_without IS NOT NULL THEN greatest(v_pos.value - v_without, 0)
        ELSE round(v_pos.value * v_costed / v_pos.doses, 4) END;
    END IF;
    v_pos.doses := v_pos.doses - v_costed;
    v_pos.value := v_pos.value - v_total;
  END IF;

  UPDATE public.stock_cost_positions
     SET doses = v_pos.doses, value = v_pos.value, last_seq = v_pos.last_seq + 1, updated_at = now()
   WHERE tenant_id = p_tenant AND legal_entity_id = p_entity AND product_id = p_product;
  o_uncosted := v_n - v_costed;
  o_total_cost := v_total;
  o_unit_cost := CASE WHEN v_costed > 0 THEN round(v_total / v_costed, 4) END;
  o_seq := v_pos.last_seq + 1;
END
$$;

CREATE OR REPLACE FUNCTION "stock_cost_without"(
  p_tenant uuid, p_entity uuid, p_product uuid, p_entry_id uuid, p_doses integer, p_expected_doses integer
) RETURNS numeric
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_entry public.stock_movements%ROWTYPE;
  v_from bigint;
  v_skip_doses integer := 0;
  v_skip_value numeric := 0;
  v_doses numeric;
  v_value numeric;
  r record;
BEGIN
  SELECT * INTO v_entry FROM public.stock_movements WHERE tenant_id = p_tenant AND id = p_entry_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  v_from := v_entry.cost_seq;
  IF v_from IS NULL THEN
    -- Recebimento anterior à etapa: sai o valor com que aquelas doses entraram no ponto de partida.
    SELECT a.cost_seq, p_doses, round(a.total_cost * p_doses / a.doses, 4) INTO v_from, v_skip_doses, v_skip_value
      FROM public.stock_cost_adjustments a
     WHERE a.tenant_id = p_tenant AND a.legal_entity_id = p_entity AND a.product_id = p_product
       AND a.unit_id = v_entry.unit_id AND a.lot_id = v_entry.lot_id AND a.kind = 'opening' AND a.doses >= p_doses;
    IF v_from IS NULL THEN
      RETURN NULL;
    END IF;
  END IF;

  v_doses := -v_skip_doses;
  v_value := -v_skip_value;
  FOR r IN
    SELECT * FROM (
      SELECT m.cost_seq AS seq, m.id, m.kind,
             sign(m.on_hand_delta)::integer * (abs(m.on_hand_delta) - m.uncosted_doses) AS doses,
             sign(m.on_hand_delta)::integer * m.total_cost AS value,
             -- O que volta de uma saída posterior à entrada volta pela média refeita, e não pelo custo que ela levou.
             (m.kind = 'adjust_in' OR (m.on_hand_delta < 0 AND m.kind <> 'reversal')
               OR coalesce(src.cost_seq >= v_from AND su.legal_entity_id = p_entity, false)) AS at_average
        FROM public.stock_movements m
        JOIN public.units u ON u.tenant_id = m.tenant_id AND u.id = m.unit_id
        JOIN public.stock_lots l ON l.tenant_id = m.tenant_id AND l.id = m.lot_id
        LEFT JOIN public.stock_movements src ON src.tenant_id = m.tenant_id AND src.id = m.cost_source_id
        LEFT JOIN public.units su ON su.tenant_id = src.tenant_id AND su.id = src.unit_id
       WHERE m.tenant_id = p_tenant AND m.cost_seq IS NOT NULL AND u.legal_entity_id = p_entity
         AND l.product_id = p_product
      UNION ALL
      SELECT a.cost_seq, a.id, a.kind, a.doses, a.total_cost, false
        FROM public.stock_cost_adjustments a
       WHERE a.tenant_id = p_tenant AND a.legal_entity_id = p_entity AND a.product_id = p_product
    ) e ORDER BY e.seq
  LOOP
    CONTINUE WHEN r.id = p_entry_id OR r.doses = 0;
    IF r.seq > v_from AND r.at_average AND v_doses > 0 THEN
      v_value := v_value + round(v_value * r.doses / v_doses, 4);
    ELSE
      v_value := v_value + r.value;
    END IF;
    v_doses := v_doses + r.doses;
    IF r.seq > v_from AND v_doses <= 0 THEN
      IF v_doses < 0 THEN
        RETURN NULL;
      END IF;
      v_value := 0;
    END IF;
  END LOOP;
  IF v_doses <> p_expected_doses THEN
    RETURN NULL;
  END IF;
  RETURN greatest(v_value, 0);
END
$$;

-- O fechamento do frasco multidose, como em 20261204100000.
REVOKE UPDATE ("opened_at", "expires_at") ON "stock_open_vials" FROM sl_app;
ALTER TABLE "stock_open_vials"
  DROP CONSTRAINT "stock_open_vials_closed_check",
  ADD CONSTRAINT "stock_open_vials_closed_check" CHECK (
    ("status" = 'discarded') = ("closed_at" IS NOT NULL)
    AND ("closed_at" IS NULL) = ("close_reason" IS NULL)
    AND ("closed_at" IS NULL) = ("closed_by" IS NULL)
    AND ("close_reason" IS NULL OR "close_reason" IN ('loss', 'inventory'))
    AND ("close_reason" IS DISTINCT FROM 'loss' OR num_nonnulls("loss_movement_id", "loss_request_id") = 1)
    AND ("close_reason" IS DISTINCT FROM 'inventory' OR "inventory_id" IS NOT NULL)
    AND ("close_reason" = 'loss' OR ("loss_movement_id" IS NULL AND "loss_request_id" IS NULL))
    AND ("close_reason" = 'inventory' OR "inventory_id" IS NULL));

ALTER TABLE "sale_revenue_entries"
  DROP CONSTRAINT "sale_revenue_entries_origin_check",
  ADD CONSTRAINT "sale_revenue_entries_origin_check" CHECK (
    "origin_on" <= "recognized_on" AND ("kind" IN ('dose_reversed', 'adjustment') OR "origin_on" = "recognized_on"));

CREATE OR REPLACE FUNCTION "sale_revenue_sync"(p_tenant uuid, p_sale uuid, p_opening boolean DEFAULT false) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  s record;
  v_tz text;
  v_today date;
  v_n integer;
  v_rows integer := 0;
BEGIN
  -- A rede suspensa ou em encerramento não ganha lançamento (ADR-0034).
  IF NOT EXISTS (SELECT 1 FROM public.job_tenant_ids() AS t(id) WHERE t.id = p_tenant) THEN
    RETURN 0;
  END IF;
  -- A venda é a trava: dois lançamentos da mesma venda vão um depois do outro.
  SELECT x.unit_id, x.legal_entity_id, x.status, x.confirmed_at, x.cancelled_at INTO s
    FROM public.sales x WHERE x.tenant_id = p_tenant AND x.id = p_sale FOR UPDATE;
  IF NOT FOUND OR s.status NOT IN ('confirmed', 'cancelled') THEN
    RETURN 0;
  END IF;
  SELECT u.timezone INTO v_tz FROM public.units u WHERE u.tenant_id = p_tenant AND u.id = s.unit_id;
  v_today := (now() AT TIME ZONE v_tz)::date;

  -- A dose aplicada, no dia da aplicação.
  INSERT INTO public.sale_revenue_entries (tenant_id, sale_id, sale_item_id, entitlement_id, application_id, unit_id,
    legal_entity_id, applied_unit_id, kind, doses, amount, recognized_on, origin_on, opening)
  SELECT p_tenant, p_sale, d.sale_item_id, d.entitlement_id, a.id, s.unit_id, s.legal_entity_id, a.unit_id,
         'dose_applied', 1, d.amount, (a.applied_at AT TIME ZONE v_tz)::date, (a.applied_at AT TIME ZONE v_tz)::date,
         p_opening
    FROM public.sale_dose_amounts(p_tenant, p_sale) d
    JOIN public.vaccine_applications a ON a.tenant_id = p_tenant AND a.entitlement_id = d.entitlement_id
   WHERE NOT EXISTS (SELECT 1 FROM public.sale_revenue_entries e
                      WHERE e.tenant_id = p_tenant AND e.application_id = a.id AND e.kind = 'dose_applied');
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_rows := v_rows + v_n;

  -- A dose estornada: a linha contrária, no dia do estorno.
  INSERT INTO public.sale_revenue_entries (tenant_id, sale_id, sale_item_id, entitlement_id, application_id, unit_id,
    legal_entity_id, applied_unit_id, kind, doses, amount, recognized_on, origin_on, opening)
  SELECT p_tenant, p_sale, e.sale_item_id, e.entitlement_id, a.id, s.unit_id, s.legal_entity_id, a.unit_id,
         'dose_reversed', -1, -sum(e.amount),
         greatest((a.reversed_at AT TIME ZONE v_tz)::date, max(e.recognized_on)), min(e.origin_on), p_opening
    FROM public.sale_revenue_entries e
    JOIN public.vaccine_applications a ON a.tenant_id = p_tenant AND a.id = e.application_id
   WHERE e.tenant_id = p_tenant AND e.sale_id = p_sale AND a.reversed_at IS NOT NULL
   GROUP BY e.sale_item_id, e.entitlement_id, a.id, a.unit_id, a.reversed_at
  HAVING bool_and(e.kind <> 'dose_reversed');
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_rows := v_rows + v_n;

  -- O cancelamento de outras doses mudou o valor de uma já aplicada: o ajuste, no dia do cancelamento.
  INSERT INTO public.sale_revenue_entries (tenant_id, sale_id, sale_item_id, entitlement_id, application_id, unit_id,
    legal_entity_id, applied_unit_id, kind, doses, amount, recognized_on, origin_on, opening)
  SELECT p_tenant, p_sale, p.sale_item_id, p.entitlement_id, p.application_id, s.unit_id, s.legal_entity_id,
         p.applied_unit_id, 'adjustment', 0, d.amount - p.posted,
         greatest(coalesce((SELECT (max(c.cancelled_at) AT TIME ZONE v_tz)::date FROM public.dose_entitlements c
                             WHERE c.tenant_id = p_tenant AND c.sale_item_id = p.sale_item_id), v_today), p.last_on),
         p.origin_on, p_opening
    FROM (SELECT e.sale_item_id, e.entitlement_id, e.application_id, e.applied_unit_id, sum(e.amount) AS posted,
                 max(e.recognized_on) AS last_on, min(e.origin_on) AS origin_on
            FROM public.sale_revenue_entries e
           WHERE e.tenant_id = p_tenant AND e.sale_id = p_sale AND e.application_id IS NOT NULL
           GROUP BY e.sale_item_id, e.entitlement_id, e.application_id, e.applied_unit_id
          HAVING bool_and(e.kind <> 'dose_reversed')) p
    JOIN public.sale_dose_amounts(p_tenant, p_sale) d ON d.entitlement_id = p.entitlement_id
   WHERE d.amount <> p.posted;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_rows := v_rows + v_n;

  -- O serviço, no dia da confirmação (ou no da troca que o incluiu).
  INSERT INTO public.sale_revenue_entries (tenant_id, sale_id, sale_item_id, unit_id, legal_entity_id, kind, doses, amount,
    recognized_on, origin_on, opening)
  SELECT p_tenant, p_sale, i.id, s.unit_id, s.legal_entity_id, 'service_sold', 0, i.total,
         (greatest(s.confirmed_at, i.created_at) AT TIME ZONE v_tz)::date,
         (greatest(s.confirmed_at, i.created_at) AT TIME ZONE v_tz)::date, p_opening
    FROM public.sale_items i
   WHERE i.tenant_id = p_tenant AND i.sale_id = p_sale AND i.item_kind = 'service'
     AND NOT EXISTS (SELECT 1 FROM public.sale_revenue_entries e
                      WHERE e.tenant_id = p_tenant AND e.sale_item_id = i.id AND e.kind = 'service_sold');
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_rows := v_rows + v_n;

  -- O serviço cancelado ou com outro valor.
  INSERT INTO public.sale_revenue_entries (tenant_id, sale_id, sale_item_id, unit_id, legal_entity_id, kind, doses, amount,
    recognized_on, origin_on, opening)
  SELECT p_tenant, p_sale, i.id, s.unit_id, s.legal_entity_id, 'adjustment', 0, i.total - p.posted,
         greatest(coalesce((s.cancelled_at AT TIME ZONE v_tz)::date, v_today), p.last_on), p.origin_on, p_opening
    FROM public.sale_items i
    JOIN (SELECT e.sale_item_id, sum(e.amount) AS posted, max(e.recognized_on) AS last_on, min(e.origin_on) AS origin_on
            FROM public.sale_revenue_entries e
           WHERE e.tenant_id = p_tenant AND e.sale_id = p_sale AND e.application_id IS NULL
           GROUP BY e.sale_item_id) p ON p.sale_item_id = i.id
   WHERE i.tenant_id = p_tenant AND i.sale_id = p_sale AND i.item_kind = 'service' AND i.total <> p.posted;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_rows + v_n;
END
$$;

CREATE OR REPLACE VIEW "accounting_stock_facts" WITH (security_invoker = true) AS
  WITH v AS MATERIALIZED (SELECT * FROM "accounting_stock_values"),
  movement AS (
    SELECT v.*, p."trade_name",
           (coalesce(ap."applied_at", rv."reversed_at", v."recorded_at") AT TIME ZONE v."timezone")::date AS occurred_on,
           r."invoice_key"::text AS invoice_key, t."nfe_key"::text AS nfe_key,
           'Transferência' || coalesce(' nº ' || t."number", '') AS transfer_label,
           -- O que a entrada estornada tinha lançado.
           round(coalesce(o."total_cost", round(ri."acquisition_cost" * o."on_hand_delta" / ri."doses", 4)), 2) AS entry_amount
      FROM v
      JOIN "vaccine_products" p ON p."tenant_id" = v."tenant_id" AND p."id" = v."product_id"
      LEFT JOIN "vaccine_applications" ap ON ap."tenant_id" = v."tenant_id" AND ap."stock_movement_id" = v."id"
       AND v."kind" = 'consume'
      LEFT JOIN "vaccine_applications" rv ON rv."tenant_id" = v."tenant_id" AND rv."reversal_movement_id" = v."id"
       AND v."kind" = 'application_reversal'
      LEFT JOIN "stock_receipts" r ON r."tenant_id" = v."tenant_id" AND r."id" = v."receipt_id"
      LEFT JOIN "stock_transfer_movements" tm ON tm."tenant_id" = v."tenant_id" AND tm."movement_id" = v."id"
       AND v."kind" IN ('transfer_out', 'transfer_in')
      LEFT JOIN "stock_transfer_lines" tl ON tl."tenant_id" = tm."tenant_id" AND tl."id" = tm."line_id"
      LEFT JOIN "stock_transfers" t ON t."tenant_id" = tl."tenant_id" AND t."id" = tl."transfer_id"
      LEFT JOIN "stock_movements" o ON o."tenant_id" = v."tenant_id" AND o."id" = v."reverses_id" AND v."kind" = 'reversal'
      LEFT JOIN "stock_receipt_item_lots" il ON il."tenant_id" = o."tenant_id" AND il."id" = o."receipt_item_lot_id"
      LEFT JOIN "stock_receipt_items" ri ON ri."tenant_id" = il."tenant_id" AND ri."id" = il."receipt_item_id"
  ), review AS (
    SELECT DISTINCT ON (w."tenant_id", w."disposal_id") w."tenant_id", w."disposal_id", w."decision", w."reviewed_at",
           w."report_number"
      FROM "accounting_loss_reviews" w
     ORDER BY w."tenant_id", w."disposal_id", w."reviewed_at" DESC, w."id" DESC
  )
  SELECT m."tenant_id", CASE WHEN m."kind" LIKE 'cost\_%' THEN 'stock_cost_adjustment' ELSE 'stock_movement' END AS kind,
         m."id" AS source_id, m.occurred_on, m."legal_entity_id", m."unit_id", l.rule, l.amount::numeric(14, 2) AS amount,
         CASE m."kind"
           WHEN 'entry' THEN 'Entrada de vacina: '
           WHEN 'reversal' THEN 'Recebimento estornado: '
           WHEN 'return_to_supplier' THEN 'Devolução ao fornecedor: '
           WHEN 'consume' THEN 'Custo da dose aplicada: '
           WHEN 'application_reversal' THEN 'Custo da aplicação estornada: '
           WHEN 'loss' THEN 'Perda de vacina: '
           WHEN 'adjust_in' THEN 'Sobra no inventário: '
           WHEN 'adjust_out' THEN 'Falta no inventário: '
           WHEN 'transfer_out' THEN m.transfer_label || ', saída: '
           WHEN 'transfer_in' THEN m.transfer_label || ', entrada: '
           WHEN 'cost_informed' THEN 'Custo informado do estoque: '
           ELSE 'Saldo inicial do estoque: ' END || m."trade_name" AS description,
         coalesce(m.invoice_key, m.nfe_key) AS document
    FROM movement m
   CROSS JOIN LATERAL (VALUES
     ('stock_vaccines', m."amount"),
     (CASE
        WHEN m."kind" = 'entry' THEN 'goods_received'
        WHEN m."kind" IN ('consume', 'application_reversal') THEN 'cost_vaccines'
        WHEN m."kind" IN ('adjust_in', 'adjust_out') THEN 'inventory_difference'
        WHEN m."kind" = 'loss' THEN 'loss_nondeductible'
        WHEN m."kind" IN ('transfer_out', 'transfer_in') THEN 'internal_transfers'
        WHEN m."kind" = 'return_to_supplier' THEN 'supplier_returns'
        -- O estorno do recebimento tira da conciliação o valor da nota; o que as doses já usadas levaram a mais ou a menos
        -- vira ajuste de custo (ADR-0053 §2.6).
        WHEN m."kind" = 'reversal' THEN 'cost_adjustment'
        ELSE 'opening_equity' END,
      -m."amount" - CASE WHEN m."kind" = 'reversal' THEN coalesce(m.entry_amount, 0) ELSE 0 END),
     ('goods_received', CASE WHEN m."kind" = 'reversal' THEN coalesce(m.entry_amount, 0) ELSE 0 END)) AS l(rule, amount)
   WHERE l.amount <> 0
  UNION ALL
  -- O recebimento de antes do custo gravado (ADR-0053): o estoque dele já está no ponto de partida; falta fechar a compra.
  SELECT m."tenant_id", 'stock_movement', m."id", (m."recorded_at" AT TIME ZONE u."timezone")::date, u."legal_entity_id",
         m."unit_id", l.rule, l.amount::numeric(14, 2), 'Entrada de vacina: ' || p."trade_name", r."invoice_key"::text
    FROM "stock_movements" m
    JOIN "units" u ON u."tenant_id" = m."tenant_id" AND u."id" = m."unit_id"
    JOIN "stock_receipts" r ON r."tenant_id" = m."tenant_id" AND r."id" = m."receipt_id"
    JOIN "stock_receipt_item_lots" il ON il."tenant_id" = m."tenant_id" AND il."id" = m."receipt_item_lot_id"
    JOIN "stock_receipt_items" ri ON ri."tenant_id" = il."tenant_id" AND ri."id" = il."receipt_item_id"
    JOIN "vaccine_products" p ON p."tenant_id" = ri."tenant_id" AND p."id" = ri."product_id"
   CROSS JOIN LATERAL (VALUES
     ('opening_equity', round(round(ri."acquisition_cost" * m."on_hand_delta" / ri."doses", 4), 2)),
     ('goods_received', -round(round(ri."acquisition_cost" * m."on_hand_delta" / ri."doses", 4), 2))) AS l(rule, amount)
   WHERE m."kind" = 'entry' AND m."cost_seq" IS NULL AND l.amount <> 0
  UNION ALL
  -- A falta da transferência dada como perdida: é perda de quem enviou.
  SELECT t."tenant_id", 'stock_transfer_lost', w."id", (t."resolved_at" AT TIME ZONE u."timezone")::date,
         t."from_legal_entity_id", t."from_unit_id", l.rule, l.amount::numeric(14, 2),
         'Transferência nº ' || t."number" || ': vacina perdida no caminho', t."nfe_key"::text
    FROM (SELECT tl."tenant_id", tl."id", tl."transfer_id", -sum(v."amount") AS lost
            FROM "stock_transfer_lines" tl
            JOIN "stock_transfer_movements" tm ON tm."tenant_id" = tl."tenant_id" AND tm."line_id" = tl."id"
            JOIN v ON v."tenant_id" = tm."tenant_id" AND v."id" = tm."movement_id"
           WHERE tl."resolution" = 'lost'
           GROUP BY tl."tenant_id", tl."id", tl."transfer_id") w
    JOIN "stock_transfers" t ON t."tenant_id" = w."tenant_id" AND t."id" = w."transfer_id" AND t."resolved_at" IS NOT NULL
    JOIN "units" u ON u."tenant_id" = t."tenant_id" AND u."id" = t."from_unit_id"
   CROSS JOIN LATERAL (VALUES ('loss_nondeductible', w.lost), ('internal_transfers', -w.lost)) AS l(rule, amount)
   WHERE l.amount <> 0
  UNION ALL
  -- A perda do descarte com laudo e prova da inutilização conferidos pelo Contábil.
  SELECT v."tenant_id", 'stock_loss_deductible', v."id",
         greatest((w."reviewed_at" AT TIME ZONE v."timezone")::date, (v."recorded_at" AT TIME ZONE v."timezone")::date),
         v."legal_entity_id", v."unit_id", l.rule, l.amount::numeric(14, 2),
         'Perda comprovada, laudo ' || w."report_number" || ': ' || p."trade_name", d."manifest_number"
    FROM v
    JOIN "stock_disposal_items" i ON i."tenant_id" = v."tenant_id" AND i."movement_id" = v."id" AND i."active"
    JOIN "stock_disposals" d ON d."tenant_id" = i."tenant_id" AND d."id" = i."disposal_id" AND d."cancelled_at" IS NULL
    JOIN review w ON w."tenant_id" = d."tenant_id" AND w."disposal_id" = d."id" AND w."decision" = 'deductible'
    JOIN "vaccine_products" p ON p."tenant_id" = v."tenant_id" AND p."id" = v."product_id"
   CROSS JOIN LATERAL (VALUES ('loss_deductible', -v."amount"), ('loss_nondeductible', v."amount")) AS l(rule, amount)
   WHERE v."kind" = 'loss' AND l.amount <> 0;

ALTER TABLE "vaccine_applications"
  DROP CONSTRAINT "vaccine_applications_rectifies_self_check",
  DROP CONSTRAINT "vaccine_applications_applied_at_check",
  DROP CONSTRAINT "vaccine_applications_rectifies_fkey",
  DROP COLUMN "rectifies_id",
  DROP COLUMN "guidance",
  DROP COLUMN "notes",
  DROP COLUMN "backdate_reason";

DO $$
BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    DELETE FROM public._prisma_migrations WHERE migration_name = '20261224100000_m08_central_de_vacinacao';
  END IF;
END
$$;
COMMIT;
