-- Decisão 18 (continuação de 20261113210000): a guarda genérica "só inserção" das leituras de
-- temperatura recusava a confirmação da correção. `temperature_readings_confirmation_guard` assume o
-- papel dela: recusa DELETE e qualquer mudança na leitura, exceto a confirmação, uma vez e por outra
-- pessoa.
DROP TRIGGER "temperature_readings_append_only" ON "temperature_readings";
