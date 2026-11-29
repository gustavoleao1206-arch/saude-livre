-- ADR-0012 (21/11/2026): a consulta de CPF no cadastro de paciente ganha um contador próprio de uso
-- (`cpf_lookup`, 20 por hora e 100 por dia por pessoa), porque cada consulta real ao Serpro é paga.
BEGIN;

ALTER TABLE public.usage_counters DROP CONSTRAINT usage_counters_bucket_check;
ALTER TABLE public.usage_counters
  ADD CONSTRAINT usage_counters_bucket_check
  CHECK (bucket IN ('patient_search', 'identifier_miss', 'identifier_reveal', 'cpf_lookup'));

COMMIT;
