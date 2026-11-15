# T-0016 — Telas e mock das decisões 20 a 27 (Etapa 4a)

## Contexto

O proprietário aprovou as decisões 20 a 27 da revisão independente (tabela da seção 5 de `.ai/architecture/M05-M06-vendas-financeiro.md`; relatório `.ai/reports/etapa4a-revisao.md`, seção 4). O Claude já as implementou na API e no banco: **contratos 0.5.4**, commit `646f67c`. Veja o `.ai/contracts/CHANGELOG.md`.

- **API de referência (somente leitura):**
  - `apps/api/src/modules/cash/cash.service.ts`;
  - `apps/api/src/modules/sales/sale-adjustments.service.ts`, `sale-payments.service.ts` e `sales-reports.service.ts`;
  - `apps/api/src/modules/finance/finance-config.service.ts` e `business-days.ts`;
  - os testes `apps/api/test/commerce/cash.e2e.test.ts` e `review.e2e.test.ts` (bloco "decisões 20 a 27").
- **Escopo:** `.ai/scope/T-0016.json`. Sem commits, sem rede e sem dependências novas.
- **Arquivos do Claude** (só importe): fachadas, `src/lib/**`, `src/test/**`, `e2e/support/**` e `*-real.spec.ts`.
- **Relatório final:** `.ai/handoffs/T-0016-codex.md`, com o que mudou, arquivo por arquivo, e os comandos com a saída.

O Claude fez dois ajustes mínimos só para compilar. Revise ou substitua os dois:
- `features/cash/review.tsx` mostra "Em sigilo até a contagem" quando `closingExpected` é nulo;
- o mock grava `duplicateDocument: false`.

## 1. Fechamento forçado às cegas (decisão 20)

1. **O esperado do caixa em uso fica em sigilo para todos.** Enquanto a sessão está aberta ou em recontagem:
   - `CashSession.closingExpected` vem nulo;
   - `GET /cash/sessions/:id/report` responde `cash.session_active`;
   - a lista de contas do financeiro mostra o saldo desse caixa como nulo.

   Na conferência, nenhuma tela mostra esperado, diferença ou relatório de sessão em uso.
2. **Quando aparece "Fechar à força":** só para sessão de outro dia (`dayOver`, ou a data da sessão antes de hoje no fuso da unidade). No caixa de hoje, mostre o botão e trate a resposta `cash.session_active`, com a mensagem do catálogo, porque a regra das 2 horas sem movimento é da API.
3. **Diálogo:** pede o dinheiro contado e a justificativa **sem mostrar o esperado**. Depois de fechar, mostra o resultado: esperado, contado e diferença, que a resposta já traz porque a sessão fechou.

## 2. Suprimento confirmado por outra pessoa (decisão 21)

1. **Operador** (`features/cash/session.tsx`):
   - "Suprimento" vira um **pedido**. A mensagem de sucesso diz que o dinheiro chega quando outra pessoa entregar;
   - a lista mostra o suprimento pendente ("aguardando entrega"), entregue ou recusado (`receivedAmount` 0 com a nota);
   - o fechamento com suprimento pendente responde `cash.supply_pending`: mostre a mensagem do catálogo.
2. **Quem confere** (`features/cash/review.tsx` ou a fila de aprovações, onde hoje se recebe a sangria):
   - os suprimentos pendentes aparecem junto das sangrias a receber;
   - duas ações: **Entregar** (envia `receivedAmount` igual ao pedido) e **Recusar** (envia `0.00` e exige a nota);
   - quem pediu não confirma o próprio pedido (`cash.self_confirmation`);
   - o cofre sem dinheiro responde `finance.insufficient_balance`;
   - a sessão fechada ou de outro dia responde `cash.session_not_open` ou `cash.session_day_over`.
3. **Alertas:** trate o tipo novo `cash_supply_to_confirm` onde a tela lista os alertas.

## 3. Controle duplo (decisões 22 e 23)

- **Aprovar correção ou cancelamento de pagamento que a própria pessoa recebeu:** `sale.self_approval`, com `detail`. Mostre o `detail` e esconda **Aprovar** desse pedido quando a tela souber que quem aprova recebeu o pagamento (`payments[].receivedBy`, se o contrato trouxer; se não trouxer, trate só o erro).
- **Trocar a forma da devolução sendo quem aprovou o cancelamento:** `sale.self_approval`. A tela de troca de forma recusa também quem decidiu o pedido (`decided.userId`).

## 4. Despesas e configuração (decisões 24 e 25)

1. **Despesa:**
   - o teto por sessão é 3× o limite por lançamento, e a API responde `cash.expense_over_limit` com `detail`. Mostre o `detail`;
   - na conferência (relatório da sessão), a despesa com `duplicateDocument` mostra o aviso "Comprovante repetido na unidade" (texto, não só cor).
2. **Configuração da unidade** (`features/finance` está fora do escopo: só leia):
   - a recusa de tolerância acima de R$ 10,00 ou de limite acima de R$ 1.000,00 sem o Administrador da rede chega como `validation_failed` no campo, e a tela já mostra o erro do campo;
   - não edite `features/finance`. Se faltar algo, registre no relatório.

## 5. Recibo e calendário (decisões 26 e 27)

- **Recibo:** a API já devolve "Vacina" e o beneficiário nulo quando ele não é o pagador nem dependente dele. A tela mostra o que vier, sem "· ·" nem rótulo vazio. O mock faz igual: "dependente" é ter o pagador como responsável ativo no cadastro do mock de pacientes.
- **Mock do cartão:** 24/12 e 31/12 sem expediente bancário, como em `business-days.ts`.

## 6. Mock igual à API (`src/mocks/commerce/**`)

Todas as regras acima:
- sigilo do esperado em uso e relatório recusado;
- elegibilidade do fechamento forçado: 2 horas sem movimento, pelo relógio do mock;
- suprimento pendente, entregue e recusado; fechamento bloqueado com suprimento pendente;
- decisões 22 e 23;
- teto de despesas e comprovante repetido;
- tetos da configuração;
- recibo;
- feriados.

## 7. Testes

- **Componentes:** cada decisão, com o erro no campo ou a mensagem certa.
- **E2E com mocks** (`e2e/commerce.spec.ts`): os cenários de caixa seguem o fluxo novo:
  - suprimento pedido e entregue por outro perfil;
  - fechamento forçado só de sessão de outro dia (use o relógio do mock, sem `waitForTimeout`).

## 8. Verificação

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}" "apps/web/e2e/**/*.ts"
pnpm --filter @sl/web exec playwright test e2e/commerce.spec.ts --list
```

O E2E de verdade roda fora do sandbox; o Claude roda depois.
