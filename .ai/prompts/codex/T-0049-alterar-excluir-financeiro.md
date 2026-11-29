# T-0049 — "Alterar" e "Excluir", parte 2: o financeiro

Você é o especialista de frontend do SAÚDE LIVRE CRM. Leia `AGENTS.md` antes de começar.

**Regras**
- Trabalhe só nos caminhos `allowed` de `.ai/scope/T-0049.json`.
- Sem commits, sem rede e sem dependências novas.
- Tudo em português.
- Acessibilidade WCAG 2.2 AA.
- LGPD: nada de dado pessoal em URL, `localStorage` ou `console`.
- Fachadas (`features/*/data.ts`) e contratos são do Claude: use-os, não os altere.

## Contexto

A parte 1 (T-0034, aprovada) criou o componente único em `components/ds`:
- `RecordActions`, o menu "Ações: …" da linha e os botões do detalhe;
- `DeleteDialog`, a confirmação com o efeito real.

O desenho é o de `.ai/architecture/M06-revisao-financeiro.md`: a seção 5.1 (o padrão) e as linhas do financeiro no mapa 5.2. Leia as duas e o relatório `.ai/handoffs/T-0034-codex.md`.

Nesta parte 2, o padrão chega a **todas as telas do financeiro**. As operações já existem nas fachadas (`features/finance/data.ts`) e as telas já as usam com botões avulsos. Agora elas passam a sair do menu de ações nas listas e dos botões do cabeçalho no detalhe, com a confirmação do efeito real e o motivo do item desabilitado.

**A regra de quando cada ação vale não muda.** Hoje ela está nas próprias telas (situação, permissão, autoria). Reaproveite-a para o `disabledReason`, em vez de esconder o botão.

## As telas

| Tela | "Alterar" | "Excluir" (efeito) | Fachada |
|---|---|---|---|
| **A pagar e A receber** (`titles.tsx`: listas e o detalhe `/financeiro/titulos/[id]`) | o título criado no Financeiro; o valor só na situação "a conferir"; o título de outra origem (venda, nota, caixa) desabilita com "Título gerado por <origem>: altere na origem." | sem baixa: **cancelar**, por outra pessoa e com motivo (`cancel`); com baixa: desabilitado com "Título com baixa: estorne a baixa em Baixas.", com link para a baixa; o abatimento do saldo continua sendo a ação própria que já existe | `updateTitle`, `cancelTitle`, `writeOffTitle` |
| **Despesas fixas** (`recurring.tsx`) | o modelo (o aviso de que o ativo alterado volta à aprovação continua) | rascunho: **apagar** (`delete`), pela transição que a fachada oferece para o rascunho; ativo: **encerrar** (`cancel`, "Excluir esta despesa fixa? Ela deixa de gerar títulos a partir do próximo mês; os já gerados continuam.") | `updateRecurringPayable`, `cancelRecurringPayable`, `endRecurringPayable` |
| **Baixas** (`settlements.tsx`, `/financeiro/baixas/[id]`) | — | por linha: **estornar**, por outra pessoa e com motivo (`reverse`) | `reverseSettlement` |
| **Contas** (`accounts.tsx`, `/financeiro/contas` e o extrato `/financeiro/contas/[id]`) | nome e dados bancários (tipo, CNPJ e unidade travam no 1º movimento, como hoje) | **inativar** (`deactivate`); "Reativar" continua como ação própria da conta inativa | `updateAccount`, `deactivateAccount`, `reactivateAccount` |
| **Categorias** (`categories.tsx`) | dados; a categoria do sistema desabilita com "Categoria do sistema: não se altera nem se exclui." | **inativar** (`deactivate`) | `updateCategory`, `deactivateCategory`, `reactivateCategory` |
| **Adquirentes** (`acquirers.tsx`) | dados; "taxa nova" continua sendo inclusão (o "Alterar" da taxa abre a taxa nova) | **inativar** (`deactivate`) | `updateAcquirer`, `deactivateAcquirer`, `reactivateAcquirer`, `createFeeRule` |
| **Configurações da unidade** (`settings.tsx`) | dados | — | `updateUnitSettings` |
| **Saldo inicial** (`openings.tsx`) | — | o pedido pendente: **rejeitar**, por outra pessoa e com motivo (`cancel`) | `rejectOpening` |

**Textos dos diálogos.** Use os da seção 5.1, ajustados ao registro: "Excluir esta conta?", "Excluir esta categoria?", "Excluir esta baixa?" e assim por diante. O texto diz o efeito real: "Ela sai das listas e continua no histórico. Você pode reativá-la depois." ou "Será lançado um estorno com o motivo; o título volta a ficar em aberto."

**O que fica igual:**
- as ações que não são "Alterar" nem "Excluir": aprovar, conferir, baixar, enviar para aprovação, abater, reativar, revelar a chave;
- os rótulos delas.

Os E2E atuais do Claude usam esses rótulos. Antes de mexer numa tela, procure em `apps/web/e2e/*.spec.ts` os rótulos usados nela (`finance-front-one.spec.ts`, `commerce-4b.spec.ts`, `commerce.spec.ts`, `finance-real.spec.ts`, `record-actions.spec.ts`) e mantenha-os exatos. Entre eles: "Conferir", "Confirmar", "Enviar para aprovação", "Aprovar", "Confirmar ação", "Criar rascunho", "Despesa já paga", "Receita recebida" e "Conferência pendente". Você pode ler o `e2e/**`, mas não pode editá-lo.

## O fluxo realizado do mock (pendência da T-0034)

Em `mocks/commerce/reports.ts`, o realizado do fluxo de caixa deve seguir a API (`apps/api/src/modules/finance/finance-reports.service.ts`, `cashFlow`):
- fora o saldo inicial e as transferências entre contas;
- fora o estorno vinculado a uma transferência;
- na conta de trânsito, só a diferença de chegada e o estorno dela.

Acrescente o teste: o estorno de uma transferência não muda o realizado, e o de um depósito com diferença devolve a diferença.

## Testes (Vitest)

- **Em cada tela:** o menu com os itens certos, o item desabilitado com o motivo em cada caso da tabela, o diálogo com o efeito e o motivo quando a operação pede, e a fachada chamada com os argumentos certos. Espione as fachadas.
- **No mock:** o fluxo realizado.
- Os testes atuais das telas do financeiro continuam passando. Ajuste-os onde o botão avulso virou item do menu.

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

O E2E é do Claude: não rode nem edite `e2e/**`.

**Relatório:** escreva `.ai/handoffs/T-0049-codex.md` com o que fez, as decisões, os testes e o que ficou de fora.
