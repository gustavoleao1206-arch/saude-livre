# T-0015 — Telas e mock da revisão independente da Etapa 4a

## Contexto

Três revisores independentes leram a Etapa 4a. O relatório está em `.ai/reports/etapa4a-revisao.md` e lista 50 achados. O Claude já corrigiu o banco, a API e os contratos (**0.5.3**, commit `b131020`; veja `.ai/contracts/CHANGELOG.md`). Também mudou o cliente do navegador: a `Idempotency-Key` agora vale pela intenção (`src/lib/api/middleware.ts`).

Esta tarefa leva as correções às telas e deixa o mock igual à API.

- **Escopo:** `.ai/scope/T-0015.json`. Sem commits, sem rede e sem dependências novas.
- **Arquivos do Claude** (só importe): as fachadas (`features/*/data.ts`), `src/lib/**`, `src/test/**`, `e2e/support/**` e `e2e/*-real.spec.ts`.
- **API de referência (somente leitura):**
  - `apps/api/src/modules/sales/` (`sales.service.ts`, `sale-payments.service.ts`, `sale-adjustments.service.ts`, `sales-reports.service.ts`);
  - `apps/api/src/modules/cash/cash.service.ts`;
  - `apps/api/src/modules/finance/finance-config.service.ts`;
  - o teste `apps/api/test/commerce/review.e2e.test.ts`, que mostra cada resposta nova.
- **Relatório final:** `.ai/handoffs/T-0015-codex.md`, com o que mudou, arquivo por arquivo, e os comandos com a saída.

## 1. Resumo de vendas (tela nova; achados N7, N14 e R1)

O contrato `SalesSummary` existe desde a 0.5.0, mas nenhuma tela o usa. Crie **`/vendas/relatorios`**.

1. **Página e navegação:**
   - a página segue o padrão das outras de `app/(app)/vendas`: `requireSession()` e `SessionSync`;
   - acrescente "Relatórios" na subnavegação de Vendas e caixa, para quem tem `sales.read`.
2. **Filtros:**
   - período: de e até, com o padrão "hoje" no fuso da unidade e no máximo 366 dias (a API recusa mais);
   - agrupamento: `SALES_SUMMARY_GROUP_LABELS`. "Recebido por operador", "Recebido por forma", "Cancelamentos" e "Diferenças de caixa" só aparecem para quem tem `sales.approve` na unidade (a API responde 403 aos outros).
3. **Tabela:** rótulo, quantidade e total.
   - **Recebido por operador e por forma:** mais duas colunas, "Devolvido" (`refunded`) e "Líquido" (total − devolvido).
   - **Diferenças de caixa:** o total tem sinal. Falta é negativa ("−R$ 5,00"), com a cor de alerta do design system e o texto "falta" ou "sobra", nunca só a cor.
   - **Rodapé:** com o total geral.
4. **Explicação curta na tela:**
   - o vendido conta pela data da confirmação, e o cancelado aparece em "Cancelamentos";
   - o recebido conta pela data do dinheiro;
   - a sessão de caixa ainda aberta de quem consulta não entra (contagem cega).
5. **Estados:** carregando, vazio, erro e sem permissão. A tabela tem caption e região rolável focável, como as outras.
6. **Mock:** reescreva `summary` em `src/mocks/commerce/sales.ts` para seguir `sales-reports.service.ts`:
   - os seis agrupamentos;
   - `refunded` por operador e por forma (o estorno no cartão volta para a forma do cartão), nulo nos outros;
   - cancelamentos: os aprovados, mais as vendas canceladas sem pagamento, por quem pediu;
   - diferenças: sessões fechadas com diferença, por operador;
   - a sessão não fechada de quem consulta fica fora do recebido e do devolvido. Não recuse com erro, como o mock faz hoje.

## 2. Recibos (N3, N4 e N5)

1. O botão **Recibo** só aparece para quem tem `sales.write`, porque a impressão conta a 2ª via. O **Comprovante da devolução** segue a mesma regra.
2. **Pagamento corrigido:** no lugar do botão, o texto "Recibo anulado pela correção". A API recusa a impressão com `sale.invalid_transition`.
3. **Comprovante da devolução:** lista os itens do pedido de cancelamento, com a quantidade e o valor de cada um. A API já faz isso; o mock tem de fazer igual.

## 3. Caixa (N11, S1, N12 e D9)

1. **Sangria e suprimento:** a nota é obrigatória (contrato: `note` com 3 a 200 caracteres). Tire o "opcional" do rótulo e mostre o erro do contrato no campo.
2. **Receber a sangria no cofre:** o valor recebido vai até o enviado. Na tela, ajuda e erro no campo `receivedAmount`; no mock, `validation_failed` em `receivedAmount`.
3. **Recontagem:** quando o operador já abriu outro caixa, a API responde `cash.session_already_open` com uma explicação (`detail`). Mostre a mensagem e deixe só "Conferir fechamento".
4. **Mock:**
   - desativar uma conta com sangria a receber (de ou para ela) responde `finance.account_has_balance`;
   - recontar a sessão de quem tem outra em `opening_review`, `open` ou `recount` responde `cash.session_already_open`.

## 4. Chave PIX (S17)

- **Formatos:** o contrato só aceita os do DICT (CPF, CNPJ, telefone com +55 e DDD, e-mail ou chave aleatória) e normaliza a chave (`normalizePixKey`, `isPixKey`).
- **Campo:** ajuda curta com os formatos, por exemplo "CPF, CNPJ, telefone com +55, e-mail ou chave aleatória", e o erro do contrato no campo.
- **Mock:** usa o contrato. A máscara (`pixKeyMasked`) sai da chave já normalizada.

## 5. Aprovação do desconto (N1 e N10)

1. **A API agora confere a tabela e as pessoas de novo na aprovação.** Se mudaram, `sale.price_changed` (o mesmo código da confirmação). Na aprovação, mostre "A tabela de preços mudou desde o pedido. Rejeite; quem pediu salva o rascunho de novo." e deixe só **Rejeitar**.
2. **A alçada compara em centavos:** desconto × 10.000 ≤ bruto × alçada em pontos-base, sem arredondar o percentual. Ajuste `exceedsLimit` do mock e o aviso de `SalePreview`. Teste: R$ 15,01 de desconto sobre R$ 300,00 passa da alçada de 5 % (dá 5,0033 %).

## 6. Mock igual à API (o resto)

1. **Situação do pagamento** (N6/D15), com `líquido = pago − devolvido − devolução pendente`:
   - **venda cancelada:**
     - nada pago → `unpaid`;
     - líquido zero e sem pendente → `refunded`;
     - senão → `partially_refunded`;
   - **demais vendas:**
     - líquido < total → `partial` se líquido > 0, senão `unpaid`;
     - devolvido > 0 e líquido zero → `refunded`;
     - devolvido > 0 → `partially_refunded`;
     - senão → `paid`.

   Teste: venda de R$ 300 paga, cancela uma dose com devolução feita (`partially_refunded`), depois a troca sobe o total para R$ 200 → `partial`, com R$ 50 em aberto.
2. **Cartão parcelado:** cada parcela tem ao menos R$ 0,01 (`validation_failed` em `installments`).
3. **Impressão** exige `sales.write`; o recibo de pagamento corrigido é recusado.
4. **Chave do pedido:** depois da decisão (aprovado, rejeitado ou retirado), o pedido não guarda mais a chave (`hasPixKey` falso). A devolução trocada perde a máscara.

## 7. Testes

- **Componentes** (`tests/commerce/**`): cada ponto das seções 1 a 6. Nos erros, o teste confere o campo certo.
- **E2E com mocks** (`e2e/commerce.spec.ts`):
  - `/vendas/relatorios` entra na lista de axe claro/escuro e responsividade;
  - um cenário novo: o Gerente vê "Cancelamentos" e "Diferenças de caixa" depois de um cancelamento e de um fechamento com diferença;
  - os cenários de sangria preenchem a nota.

## 8. Verificação

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}" "apps/web/e2e/**/*.ts"
pnpm --filter @sl/web exec playwright test e2e/commerce.spec.ts --list
```

O E2E de verdade roda fora do sandbox; o Claude roda depois.
