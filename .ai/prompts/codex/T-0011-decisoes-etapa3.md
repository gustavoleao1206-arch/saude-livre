# T-0011 — Telas e mock das decisões 16 a 20 do proprietário (Etapa 3)

## Contexto

O proprietário aprovou as decisões 16 a 20, em 13/11/2026:
- documento: `.ai/architecture/M03-M04-suprimentos-estoque.md`, seção "Decisões da revisão final";
- contratos 0.4.5: `.ai/contracts/CHANGELOG.md`.

O Claude já fez:
- a API (commit `3eed3c4`);
- a fachada `features/stock/cold-chain-data.ts`, com `confirmCorrection(equipmentId, readingId)`;
- o campo de justificativa na bonificação, no formulário de recebimento;
- um ponto de partida de `confirmCorrection` no mock `mocks/supplies/cold-chain.ts`.

**Escopo:** `.ai/scope/T-0011.json` (o mesmo da T-0010). Sem commits, sem rede e sem dependências novas. As fachadas, `src/lib/**` e `e2e/support/**` são do Claude: só importe.

**Leia antes:**
- `packages/contracts/src/stock.ts`: `TemperatureReading.awaitingConfirmation` e `.confirmed`, e o problema `stock.opening_closed` em `problems.ts`;
- a API de referência:
  - `apps/api/src/modules/stock/cold-chain.service.ts` (`confirmCorrection`, `readingViews`);
  - `stock-alerts.service.ts` (alerta de temperatura com a correção pendente);
  - `stock-ops.service.ts` (`assertOpeningAllowed`).

## 1. Telas

1. **Decisão 18, cadeia de frio** (`features/stock/cold-chain.tsx`, histórico do equipamento):
   - **Correção pendente** (`awaitingConfirmation`): mostra o selo "Aguardando confirmação de outra pessoa".
   - **Botão "Confirmar correção":**
     - aparece para quem tem `stock.quality.release` na unidade e não registrou a correção;
     - usa a confirmação padrão e chama `cold.confirmCorrection`;
     - o resultado é anunciado ("Correção confirmada"), e o histórico recarrega.
   - **Confirmada:** mostra quem confirmou e quando (`confirmed`).
   - **Quem registrou a correção:** vê a explicação "A confirmação é de outra pessoa com permissão de liberar a qualidade".
2. **Decisão 17, saldo inicial** (`OpeningPage` em `features/stock/operations.tsx`):
   - aviso fixo: "O saldo inicial só vale na implantação da unidade, antes do primeiro movimento. Depois, corrija as diferenças pelo inventário.";
   - o erro `stock.opening_closed` aparece pelo caminho de erro de sempre.
3. **Decisão 16, bonificação:** o campo de justificativa já aparece quando um item é bonificação ("Justificativa da bonificação ou doação").
   - Confirme a tela e escreva o teste: o envio sem justificativa mostra o erro no campo.

## 2. Mock igual à API

Em `src/mocks/supplies/{stock,stock-state,cold-chain}.ts`:

1. **Decisão 18:**
   - a correção de uma leitura fora da faixa nasce com `awaitingConfirmation: true`;
   - `confirmCorrection` exige `stock.quality.release` na unidade e recusa quem registrou a correção (`stock.self_approval`);
   - confirmar de novo, ou algo que não é correção pendente, dá `stock.request_decided`.
   - **Alerta:** `temperature_out_of_range` continua enquanto o equipamento tiver correção pendente, com a mensagem "<equipamento>: correção de leitura fora da faixa aguardando a confirmação de outra pessoa". Depois da confirmação, some.
   - **Ponto de partida:** o Claude deixou um no mock; complete e revise.
2. **Decisão 17:**
   - `requestOpening` e a aprovação do saldo inicial recusam com `stock.opening_closed` quando a unidade já tem movimento que não seja `opening`;
   - a semente de demonstração deve deixar uma unidade sem movimentos, para a tela de saldo inicial ainda poder ser exercitada.
3. **Decisão 16:** o esquema do contrato já recusa a bonificação sem `withoutOrderReason`. Confira que as sementes e os testes que recebem bonificação mandam a justificativa.

## 3. Testes e relatório

- **Vitest:** cada item das seções 1 e 2, inclusive saldo = razão nos casos de estoque.
- **E2E** (`e2e/stock.spec.ts`): a correção de leitura fora da faixa e a confirmação por outro perfil (Aplicador corrige, Gerente confirma), com axe.
- **Comandos:**

  ```bash
  pnpm --filter @sl/web lint
  pnpm --filter @sl/web typecheck
  pnpm --filter @sl/web test
  pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"
  WEB_PORT=3211 pnpm --filter @sl/web test:e2e   # se o sandbox bloquear, registre
  ```

- **Relatório:** `.ai/handoffs/T-0011-codex.md`, no formato da T-0010.
