-- Cartão de vacinas (22/11/2026, contratos 0.9.0): a vacina do catálogo guarda a linha do cartão
-- impresso da rede em que entra (`VACCINE_CARD_GROUPS`). Nulo = "Outras vacinas". A regra de encaixe
-- das doses está nos contratos (`placeOnVaccinationCard`).
BEGIN;

ALTER TABLE public.vaccines ADD COLUMN card_group text;
ALTER TABLE public.vaccines
  ADD CONSTRAINT vaccines_card_group_check
  CHECK (card_group IS NULL OR card_group IN (
    'bcg', 'hepatitis_b', 'hexa_penta', 'pneumococcal', 'rotavirus', 'yellow_fever', 'meningo_acwy',
    'meningo_b', 'hepatitis_a', 'mmr', 'varicella', 'dtpa_ipv', 'hpv', 'zoster', 'pneumo23', 'dengue', 'rsv',
    'influenza', 'covid', 'dtpa_adult', 'campaign'
  ));

COMMENT ON COLUMN public.vaccines.card_group IS 'Linha do cartão de vacinas impresso (VACCINE_CARD_GROUPS); nulo = Outras vacinas';

COMMIT;
