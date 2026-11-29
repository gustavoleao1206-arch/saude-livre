# T-0023 — Cartão de vacinas: doses de outro local e situação vacinal

## Contexto

O proprietário definiu (22/11): "O cartão será usado como registro das vacinas que o cliente já tomou e o que poderemos oferecer no chatbot". Por isso o cartão de vacinas (T-0022) passa a mostrar também:
- as doses tomadas **fora da rede**, lançadas do cartão antigo, do SUS ou da declaração da pessoa;
- a **situação vacinal**: o que a pessoa pode tomar agora e as próximas doses, pelo calendário SBIm.

A API está pronta (ADR-0014, contratos 0.10.0). A regra da situação vacinal é do Claude, nos contratos: **não refaça regra nenhuma na tela.**

**Fachada `features/applications/data.ts`** (do Claude; importe, não edite):
- `record(patientId)` → `VaccinationRecord` `{ applications, externalDoses, status }`. É **uma** leitura auditada do cartão inteiro e substitui `history()` na aba.
- `recordExternalDose(patientId, input)` → `ExternalDose` (`applications.write`).
- `voidExternalDose(id, { reason })` → `ExternalDose` (`applications.write`).
- O catálogo segue na fachada `features/catalog/data.ts` (`listVaccines`, com `stock.read`; o papel Aplicador tem).

**Contratos** (importe de `@sl/contracts`):
- `ExternalDose` e `ExternalDoseCreateRequest`;
- `EXTERNAL_DOSE_PLACE_LABELS` e `EXTERNAL_DOSE_SOURCE_LABELS`;
- `externalDoseCardEntry(dose)`: põe a dose de outro local no formato do `placeOnVaccinationCard`, com a dose original em `source`;
- `VaccinationStatus`, `VACCINATION_STATUS_KIND_LABELS`, `VACCINATION_STATUS_DISCLAIMER` e `VACCINATION_SCHEDULE_VERSION`;
- `Vaccine.alsoCovers` e `VaccineAlsoCoversSchema`.

**Regras gerais:**
- escopo `.ai/scope/T-0023.json`;
- sem commits, sem rede e sem dependências novas;
- textos em português claro;
- acessibilidade como nas telas anteriores;
- tablet de 768 px sem rolagem horizontal da página.

**LGPD:**
- o cartão, as doses e os motivos ficam só no estado do componente;
- nada em URL, console ou storage;
- o CPF continua mascarado.

**Relatório:** `.ai/handoffs/T-0023-codex.md`.

## 1. A aba Cartão de vacinas lê `record()`

- A primeira abertura da aba carrega `record(patientId)` **uma vez**, como hoje com o histórico.
- **Atualizar** lê de novo.
- Depois de registrar ou anular uma dose de outro local, ou de estornar uma aplicação, leia `record()` de novo: a situação vacinal muda e quem calcula é a API.

## 2. Doses de outro local no cartão

- **Encaixe:** `C.placeOnVaccinationCard([...record.applications, ...record.externalDoses.map(C.externalDoseCardEntry)], patient.birthDate)`.
- **No espaço do cartão:**
  - Lab.: o fabricante, se houver;
  - Lote: o lote, se houver;
  - Dose: o rótulo;
  - Data: `appliedOn` como dd/mm/aaaa. É uma data sem hora: **não** converta com fuso;
  - Ass.: "Outro local · " e o nome do local, ou o rótulo do local quando não há nome.
- **A marca:** um selo **Outro local** no espaço, na tela e na impressão. Anuladas não entram no cartão.
- **Outras vacinas:** também recebem as doses de outro local que não têm espaço.

## 3. Registrar dose de outro local

O botão **Registrar dose de outro local** aparece só para quem tem `applications.write` na unidade ativa (`session.permissions`). Ele abre um diálogo com:

- **Vacina:** escolhida do catálogo (`listVaccines`, com busca), ou a opção **Vacina fora do catálogo**.
  - Fora do catálogo: o nome é obrigatório, e um select **Linha no cartão** usa `VACCINE_CARD_GROUP_LABELS`, mais "Outras vacinas", que vale `null`. É o caso de BCG, covid-19 e vacinas da rede pública.
- **Dose:** `APPLICATION_DOSE_LABELS`.
- **Data da aplicação:** um campo de data, até hoje.
- **Onde foi aplicada:** `EXTERNAL_DOSE_PLACE_LABELS`, mais o nome do local, opcional.
- **Lote e fabricante:** opcionais.
- **De onde veio a informação:** `EXTERNAL_DOSE_SOURCE_LABELS`.
- **Erros da API:** cada `detail` no campo certo (`appliedOn`, `vaccineName`, `vaccineId`) ou no topo.

## 4. Lista "Doses de outro local"

- Uma seção abaixo do cartão, junto do Histórico de aplicações. Mostra vacina, dose, data, local, origem e quem registrou e quando.
- **Anuladas:** riscadas, com quem anulou, quando e o motivo.
- **Anular:** quem tem `applications.write` vê o botão, que abre um diálogo com **Motivo da anulação** (obrigatório) e o botão **Confirmar anulação**.
- Sem nenhuma dose, mostre "Nenhuma dose de outro local registrada".

## 5. Situação vacinal

Uma seção **Situação vacinal** na aba, acima do cartão, com duas listas:

| Lista | Itens | Cada item mostra |
|---|---|---|
| **Pode tomar agora** | `status === "due"` | a linha (`VACCINE_CARD_GROUP_LABELS`), a dose (`APPLICATION_DOSE_LABELS`), "desde dd/mm/aaaa" e a nota, quando houver |
| **Próximas doses** | `status === "upcoming"` | o mesmo, com "a partir de dd/mm/aaaa" |

- **Abaixo das listas:** `VACCINATION_STATUS_DISCLAIMER` e, em letra menor, `VACCINATION_SCHEDULE_VERSION`.
- **Sem data de nascimento** (`status.unavailable === "no_birth_date"`): "Cadastre a data de nascimento para ver a situação vacinal."
- **Sem itens:** "Nenhuma dose sugerida pelo calendário agora."
- **Impressão:** a situação vacinal **não** entra no cartão impresso. O impresso continua com a capa, as duas grades e outras vacinas.

## 6. Catálogo: "Também conta para" (`features/catalog/catalog.tsx`)

- No cadastro e na edição da vacina, um grupo de caixas **Também conta para**, com as linhas de `VACCINE_CARD_GROUP_LABELS` menos a linha escolhida em "Linha no cartão de vacinas".
- **Ajuda:** "Para vacinas combinadas: a dose conta também para estas linhas na situação vacinal (por exemplo, a tetraviral conta para a varicela)."
- **Envio:** na edição, mande `alsoCovers` só quando mudar.
- **Exibição:** mostre as linhas no detalhe da vacina.

## 7. Auditoria e mocks

- **`features/admin/audit-changes.ts`:** o campo `alsoCovers`, com o rótulo "Também conta para" e os valores por `VACCINE_CARD_GROUP_LABELS`. Os rótulos das ações `external_dose.*` e do tipo `external_dose` já vêm dos contratos.
- **`mocks/applications`:** `record`, `recordExternalDose` e `voidExternalDose` com as regras da API:
  - data futura ou anterior ao nascimento → erro no campo `appliedOn`;
  - sem vacina → erro em `vaccineName`;
  - anular duas vezes → `external_dose.already_voided`;
  - a situação vacinal pela função dos contratos `C.vaccinationStatus`, com as doses do mock.
- **`mocks/supplies`:** as vacinas com `alsoCovers` (a tetraviral com `["varicella"]`, a hexavalente com `["hepatitis_b"]`); cadastro e edição aceitam o campo.

## 8. Testes

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

**Testes de componente:**
- a aba carrega `record()` uma vez e de novo depois de registrar ou anular;
- uma dose de outro local aparece no espaço com o selo "Outro local" e a data sem mudar de dia;
- o registro tem erro no campo da data;
- vacina fora do catálogo com a linha escolhida;
- a anulação com motivo tira a dose do cartão;
- a situação vacinal mostra "Pode tomar agora" e "Próximas doses", o aviso e o caso sem data de nascimento;
- sem `applications.write`, nada de registrar nem anular;
- o catálogo salva "Também conta para".

Os E2E e a API fictícia (`e2e/**`) são do Claude: não crie E2E nesta tarefa.

## 9. Critérios de aceite

- O cartão mostra as doses da rede e as de outro local, marcadas.
- A situação vacinal vem da API, com o aviso.
- Registrar e anular seguem as regras da API.
- O catálogo edita "Também conta para".
- Nenhum dado de saúde em URL, console ou storage.
- Tela utilizável em 768 px, acessível e em português.
- Lint, tipos, testes e prettier verdes, e nenhum arquivo fora do escopo.
