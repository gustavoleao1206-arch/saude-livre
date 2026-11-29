# T-0018 — Aviso do teto somado no título, com o desconto a pagar

## Contexto

A revisão final da Etapa 4b (`.ai/reports/etapa4b-revisao-final.md`) mudou o teto da decisão 29 na API e no banco. O Claude publicou os **contratos 0.6.5** (`.ai/contracts/CHANGELOG.md`, seção 0.6.5):

- **F6, teto somado no título:** o teto conta as linhas **não estornadas** das baixas anteriores do título, mais a linha nova. Antes, uma autorização "até R$ 5,00" deixava passar R$ 5,00 em cada baixa parcial.
- **F7, desconto a pagar** (aprovado pelo proprietário em 20/11):
  - na conta a pagar, o desconto até 5 % do principal continua livre;
  - acima disso, o desconto **inteiro** entra no teto, somado com os juros e a multa, e só passa com a autorização de outra pessoa;
  - juros e multa a pagar continuam sem livre.
- **`settlementTitleChargesCents(direction, lines)`:** faz a conta do título inteiro e devolve `{ used, free }`. Passa do teto quando `used > free`. O livre do desconto + retenções é 5 % do principal de cada linha, somado.
- **`settlementLineChargesCents`:** continua, como o caso de uma linha só.

As telas e o mock ainda calculam linha a linha, com `settlementLineChargesCents`. A API já recusa certo, mas o aviso da tela erra:
- não aparece na segunda baixa parcial;
- na conta a pagar, fala só de "Juros e multa".

**API de referência (só leitura):**
- `apps/api/src/modules/finance/finance-settlements.service.ts`, perto da linha 325: a conta, o campo do erro e as mensagens;
- `apps/api/prisma/migrations/20261120010000_m06_desconto_a_pagar/migration.sql`: a mesma regra no banco;
- `apps/api/test/commerce/settlements.e2e.test.ts`, teste "decisões 29 e 31": os casos de referência.

**Regras:**
- escopo `.ai/scope/T-0018.json`;
- sem commits, sem rede e sem dependências novas;
- arquivos do Claude só para importar (`features/finance/data.ts`, `src/lib/**`, `src/test/**`).

**Relatório:** `.ai/handoffs/T-0018-codex.md`, com o que mudou e os comandos com a saída.

## 1. Aviso do teto no formulário da baixa (`features/finance/settlements.tsx`, `ChargesLimit`)

1. **Dados do título.** `SelectedSettlement` já carrega o detalhe dos títulos selecionados (`invoices`, com `finance.title(id)`). O detalhe traz:
   - `settlements`, as linhas anteriores, com `reversed`;
   - `chargesAuthorization`.

   Use esse detalhe no `ChargesLimit`, sem nova chamada à API. Os títulos de origem `acquirer_debit`, `refund` e `sale_credit` continuam fora do teto.
2. **Conta do título.** Use `C.settlementTitleChargesCents(title.direction, [...anteriores não estornadas, linha atual])`, com a mesma condição de hoje para "passou":
   - `used > free`;
   - e sem autorização, ou `used` acima do autorizado, ou quem autorizou é quem registra.
3. **Texto do resumo:**
   - **A pagar:** juros e multa precisam de autorização; o desconto é livre até o valor de 5 % (o `free` do desconto, que você calcula com as linhas).
   - **A receber:** desconto + retenções livres até o valor de 5 %.
   - Quando o título já tem baixas, mostre também quanto já foi usado nelas.
   - Mantenha "autorizado R$ X" ou "sem autorização".
   - O texto é seu; a regra é a desta seção.
4. **Avisos que não mudam** (um E2E do Claude depende deles):
   - "Este valor passa do limite livre ou autorizado. Solicite autorização no detalhe do título antes de confirmar a baixa.";
   - "Quem autorizou não registra esta baixa acima do livre."

## 2. Mock alinhado à API (`mocks/commerce/settlements.ts`)

1. **A mesma conta.** Some as linhas não estornadas que o título já tem no banco do mock à linha nova, e use `C.settlementTitleChargesCents`.
2. **Campo do erro `finance.charges_not_authorized`:**
   - a pagar, `lines.N.interest` quando a linha tem juros ou multa acima de zero, e `lines.N.discount` quando não tem;
   - a receber, `lines.N.discount`.
3. **Mensagens:** iguais às da API ("Quem autorizou não registra esta baixa" e "Passa do que foi autorizado para este título").

## 3. Aviso "Você alterou o valor deste título" (`features/finance/titles.tsx`, perto da linha 396)

A revisão da T-0017 viu o aviso depois da aprovação. Mostre-o só enquanto o título espera a aprovação: `approvalRequired` verdadeiro e situação "em aberto" (`open`). Ele não aparece depois de aprovado, nem em "a conferir".

## 4. Testes

Rode e cole o resumo no relatório:

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"
```

**Mock** (como `tests/commerce/review-063.test.ts`):
- a receber: R$ 100,00 com R$ 5,00 de desconto passa; depois, R$ 50,00 com R$ 2,51 é recusado em `lines.0.discount`;
- a pagar:
  - R$ 100,00 com R$ 5,00 de desconto passa;
  - R$ 50,00 com R$ 2,51 é recusado em `lines.0.discount`;
  - R$ 100,00 com R$ 99,99 também é recusado;
  - depois de outra pessoa autorizar R$ 10,00, os R$ 2,51 passam;
- juros a pagar: autorização de R$ 5,00, R$ 2,00 numa baixa e R$ 3,01 na seguinte: recusado em `lines.0.interest`;
- uma linha estornada não conta no teto.

**Tela:**
- o aviso aparece na segunda baixa parcial, com as baixas anteriores do detalhe;
- uma baixa anterior estornada não conta no aviso;
- o resumo a pagar menciona o desconto;
- "Você alterou o valor" aparece em "em aberto" e some depois da aprovação.

Atualize os testes existentes cujo texto mudou (por exemplo, `tests/commerce/review-063-screens.test.tsx`, perto da linha 64). Os E2E rodam com o Claude, fora do sandbox.

## 5. Critérios de aceite

- O aviso do teto soma as baixas não estornadas do título e conta o desconto a pagar acima de 5 %.
- O mock recusa e aceita como a API, no mesmo campo e com a mesma mensagem.
- "Você alterou o valor" só aparece enquanto o título espera a aprovação.
- Os dois avisos da seção 1.4 seguem com o mesmo texto.
- Lint, tipos, testes e prettier verdes.
- Nenhum arquivo fora do escopo.
