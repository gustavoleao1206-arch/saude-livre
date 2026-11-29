-- M12 Relatórios (ADR-0021, RL3): o limite de exportações de relatório por pessoa (30 por hora) usa os
-- contadores de uso do M02 (`usage_counters`). Só o domínio do contador muda; nenhuma tabela nova.
BEGIN;

ALTER TABLE public.usage_counters DROP CONSTRAINT usage_counters_bucket_check;
ALTER TABLE public.usage_counters
  ADD CONSTRAINT usage_counters_bucket_check
  CHECK (bucket IN ('patient_search', 'identifier_miss', 'identifier_reveal', 'cpf_lookup', 'report_export'));

COMMIT;
