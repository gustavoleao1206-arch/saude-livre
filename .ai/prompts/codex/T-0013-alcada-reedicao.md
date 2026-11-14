# T-0013 — Reedição do desconto, aviso da alçada e recontagem da abertura (Etapa 4a)

## Contexto

Na T-0012 você registrou duas lacunas de contrato (seção 5 do seu relatório `.ai/handoffs/T-0012-codex.md`) e uma terceira na rodada 2 (as duas contagens da abertura). O Claude fechou as três nos **contratos 0.5.2** (commit `85f82fe`; veja `.ai/contracts/CHANGELOG.md`):

| Campo novo | Onde | O que traz |
|---|---|---|
| `SaleItem.discount` | `GET/PATCH /sales/:id` | o desconto do próprio item como foi informado (`{ kind: "percent" \| "amount", value }`) ou `null`. O da venda continua em `Sale.saleDiscount`; `discountAmount` segue com o total (o do item mais o rateio). |
| `SaleCurrentPriceList.discountLimitPercent` | `sales.currentPrices({ unitId })` | a alçada de desconto de **quem está logado**, nesta unidade (a maior dos vínculos; sem linha, `"0.00"`). |
| `CashSession.openingReview` | `cash.session(id)`, `cash.sessions(...)` | `{ counted, note, reviewed: { at, userId, name } }` ou `null`: a recontagem de quem conferiu a abertura. A contagem do operador continua em `openingCounted`. |

A API real já devolve os três (`apps/api/src/modules/sales/sale-views.ts`, `sales-config.service.ts` e `apps/api/src/modules/cash/cash.service.ts`), e o Claude já pôs os mesmos campos na API fictícia em memória (`src/mocks/commerce/*`). **Nesta rodada os mocks são do Claude**: só leia.

- **Escopo:** `.ai/scope/T-0013.json`. Sem commits, sem rede e sem dependências novas.
- As fachadas (`features/{sales,cash,finance}/data.ts`), `src/lib/**`, `src/test/**`, `src/mocks/**` e `e2e/**` são do Claude: só importe. Em paralelo, o Claude está ligando as fachadas à API real (C-15a).
- No fim, escreva `.ai/handoffs/T-0013-codex.md`: o que mudou, arquivo por arquivo, e os comandos com a saída.

## 1. Reedição do desconto (`src/features/sales/form.tsx`)

Hoje `draftDefaults` consolida o desconto em reais por item (`discount: { kind: "amount", value: moneyInput(i.discountAmount) }`), zera o da venda e a tela explica isso ("Os descontos salvos estão consolidados por item…").

1. **Item:** `discount` vem de `i.discount`, no tipo e no valor originais. Percentual: o valor do campo é o percentual (`"10.00"` → `"10,00"`); reais: `moneyInput(value)`. Sem desconto (`null`): o padrão de item novo (`percent`, `"0,00"`).
2. **Venda:** `saleDiscount` vem de `sale.saleDiscount` do mesmo jeito; `null` → o padrão de hoje.
3. **Tire a frase** "Os descontos salvos estão consolidados por item…".
4. **Salvar sem mudar nada** reenvia exatamente o mesmo desconto. A prova: reabrir o rascunho e salvar mantém `discountTotal` e `total` iguais (teste).

## 2. Aviso da alçada antes de confirmar (`SalePreview` em `form.tsx`)

Hoje o resumo lista as alçadas padrão de cada papel (`DEFAULT_SALE_DISCOUNT_LIMITS`) porque a tela não sabia a da pessoa.

1. Use `prices.data.discountLimitPercent`. Passe-o ao `SalePreview`.
2. **Cortesia** (total zero com bruto maior que zero): como hoje, "Cortesia: sempre exige aprovação de outra pessoa."
3. **Percentual efetivo acima da alçada:** aviso visível (o `Notice` de atenção que a tela já usa): "Desconto de 12,00 % acima da sua alçada (5,00 %): ao confirmar, a venda vai para aprovação de outra pessoa." O botão continua "Confirmar venda" (a API decide).
4. **Dentro da alçada, com desconto:** texto neutro: "Dentro da sua alçada (5,00 %)."
5. **Sem desconto:** nenhum aviso de alçada.
6. Compare em pontos-base, como `exceedsLimit` do mock (`C.percentToBasisPoints(C.effectiveDiscountPercent(...)) > C.percentToBasisPoints(limit)`). Igual à alçada é **dentro**.
7. Tire a lista de alçadas padrão do formulário. Ela continua na aba de alçadas, para quem configura.
8. Formate os percentuais como no resto da tela (vírgula, duas casas, "%").
9. A mesma regra vale na **troca de itens** (decisão 1.2 da T-0012-r2: só o desconto dos itens novos sobre o bruto dos itens novos), se a tela de troca mostrar um resumo. Se não mostrar, não crie um resumo novo; registre no relatório.

## 3. Recontagem da abertura (`src/features/cash/review.tsx`)

1. Na sessão com `openingReview`, mostre as duas contagens, lado a lado ou em linhas seguidas:
   - "Contagem do operador" (`openingCounted`);
   - "Recontagem" (`openingReview.counted`), com quem recontou, quando (data e hora no fuso da unidade, como o resto da tela) e a observação (`note`), se houver.
2. A diferença da abertura continua `openingDifference` (a do operador contra o esperado).
3. Sem `openingReview`: a tela de hoje.
4. A recontagem só existe para quem confere. A tela do operador (`session.tsx`, `CashSessionMine`) não muda.

## 4. Testes (`tests/commerce/**`)

1. **Reedição com desconto em percentual no item e em reais na venda** volta com os mesmos tipos e valores nos campos.
2. **Salvar sem mudar** mantém o total (o mock recalcula do mesmo jeito que a API).
3. **Aviso da alçada:**
   - Recepção (5 %) com 10 % → aviso "acima da sua alçada";
   - Gerente (15 %) com 10 % → "dentro da sua alçada";
   - exatamente 5 % na Recepção → dentro;
   - cortesia → o aviso de cortesia.
   Use os vínculos sobrescrevíveis do mock (`commerceMockControls.memberships`), como nos testes de alçada que você já escreveu.
4. **Recontagem:** abrir com diferença, recontar com observação, e a conferência mostra as duas contagens e o nome de quem recontou.

## 5. Verificação

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

O E2E roda fora do sandbox; o Claude roda depois.
