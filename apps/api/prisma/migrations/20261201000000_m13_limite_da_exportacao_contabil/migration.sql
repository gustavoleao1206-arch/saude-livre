-- M13 Exportação contábil (ADR-0032, F6): o limite de exportações do pacote do contador por pessoa (10 por hora)
-- usa os contadores de uso do M02 (`usage_counters`), num contador próprio, separado do dos relatórios. Só o domínio
-- do contador muda; nenhuma tabela nova.
BEGIN;

ALTER TABLE public.usage_counters DROP CONSTRAINT usage_counters_bucket_check;
ALTER TABLE public.usage_counters
  ADD CONSTRAINT usage_counters_bucket_check
  CHECK (bucket IN ('patient_search', 'identifier_miss', 'identifier_reveal', 'cpf_lookup', 'report_export',
                    'fiscal_export'));

COMMIT;
