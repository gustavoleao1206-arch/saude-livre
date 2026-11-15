# T-0013 — Reedição do desconto, aviso da alçada e recontagem da abertura

## 1. Entrega

Implementados os três ajustes usando os contratos 0.5.2. Alterações deixadas na worktree para revisão do Claude, sem commits, rede ou dependências novas.

Consultados os AGENTS da raiz/web, as políticas `.ai/scope/{codex,T-0013}.json`, o handoff T-0012, o changelog dos contratos, as fachadas/mocks existentes e o guia local Next 16 `apps/web/node_modules/next/dist/docs/01-app/03-api-reference/01-directives/use-client.md`.

## 2. Arquivos alterados

| Arquivo | Alteração |
| --- | --- |
| `apps/web/src/features/sales/form.tsx` | `draftDefaults` recupera `SaleItem.discount` e `Sale.saleDiscount`, preservando tipo e valor com vírgula nos campos. Desconto nulo usa percentual `0,00`. Removida a explicação de consolidação por item. `SalePreview` recebe `currentPrices.discountLimitPercent`, compara o percentual efetivo em pontos-base e mostra atenção acima da alçada, texto neutro dentro dela, cortesia quando total zero e bruto positivo, ou nenhum aviso sem desconto. Removida a lista de alçadas padrão do formulário. Botão continua “Confirmar venda”. |
| `apps/web/src/features/cash/review.tsx` | Na abertura com `openingReview`, a célula de contagem mostra “Contagem do operador” e “Recontagem”, com responsável/data/hora pelo `Stamp` existente e observação quando presente. `openingDifference` continua sendo a diferença original do operador. Sem revisão, mantém a exibição anterior. |
| `apps/web/tests/commerce/contract-052-screens.test.tsx` | 12 cenários de interface com as implementações existentes dos mocks. Verificam campos, payload enviado e totais após salvar/reabrir; avisos da alçada com vínculos sobrescrevíveis; atualização do aviso ao editar; fluxo de recontagem com observação e horário no fuso da unidade. Substituições das fachadas são locais ao arquivo de teste, sem editar sua implementação. |
| `.ai/handoffs/T-0013-codex.md` | Este relatório com alterações e saídas dos comandos. |

Fachadas, mocks, contratos, `src/lib`, `src/test`, E2E e tela do operador (`session.tsx`/`CashSessionMine`) não foram alterados.

## 3. Cobertura e decisões

- Reedição: item percentual + venda em reais; item em reais + venda percentual; ambos nulos. Os testes verificam os tipos e valores nos campos, os descontos enviados no `update`, `discountTotal` e `total` recalculados, e os campos após nova abertura do rascunho.
- Alçada: Recepção (5 %) com 10 %, Gerente (15 %) com 10 %, igualdade em 5 %, um ponto-base acima (5,01 %), cortesia e ausência de desconto. Um caso mantém o perfil Recepção e sobrescreve seu vínculo para Gerente, comprovando que o aviso usa o limite retornado, sem inferi-lo pelo perfil.
- Desconto combinado: 3 % no item e R$ 9,00 na venda sobre bruto de R$ 100,00 resultam no aviso de 12,00 %. Editar o desconto global para R$ 2,00 muda para dentro da alçada de 5 %.
- Caixa: abrir com R$ 10,00 contra esperado zero, recontar R$ 12,00 pela interface com outra pessoa e observação, reabrir a conferência e verificar ambas as contagens. A diferença permanece R$ 10,00. O instante `2026-11-14T15:00:00Z` aparece como `14/11/2026, 11:00` em unidade configurada com `America/Manaus`.
- **Troca de itens:** `ExchangeForm`, em `src/features/sales/requests.tsx`, não apresenta resumo de valores/descontos. Conforme o item 2.9 do prompt, nenhum resumo novo foi criado. A regra da troca permanece na API/mock, considerando somente descontos e bruto dos itens novos.

## 4. Verificação

Todos os comandos abaixo foram executados localmente; saídas da rodada final reproduzidas dos logs em `/tmp/T-0013-*.log`. Nenhuma configuração foi alterada para suprimir o aviso informativo do Vite.

### `pnpm --filter @sl/web test tests/commerce/contract-052-screens.test.tsx`

Código de saída: **0**.

```text
$ vitest run tests/commerce/contract-052-screens.test.tsx
The plugin "vite-tsconfig-paths" is detected. Vite now supports tsconfig paths resolution natively via the resolve.tsconfigPaths option. You can remove the plugin and set resolve.tsconfigPaths: true in your Vite config instead.

 RUN  v5.0.5 /Users/luisamorim/Desktop/PROJETOS LEAO AMORIM TECNOLOGIA/saude-livre-worktrees/codex-T-0013/apps/web


 Test Files  1 passed (1)
      Tests  12 passed (12)
   Start at  14:37:08
   Duration  1.09s (tests 40%, environment 25%, import 24%, transform 6%, setup 5%)
```

### `pnpm --filter @sl/web lint`

Código de saída: **0**.

```text
$ eslint .
```

### `pnpm --filter @sl/web typecheck`

Código de saída: **0**.

```text
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
```

### `pnpm --filter @sl/web test`

Código de saída: **0**.

```text
$ vitest run
The plugin "vite-tsconfig-paths" is detected. Vite now supports tsconfig paths resolution natively via the resolve.tsconfigPaths option. You can remove the plugin and set resolve.tsconfigPaths: true in your Vite config instead.

 RUN  v5.0.5 /Users/luisamorim/Desktop/PROJETOS LEAO AMORIM TECNOLOGIA/saude-livre-worktrees/codex-T-0013/apps/web


 Test Files  70 passed (70)
      Tests  1294 passed (1294)
   Start at  14:37:20
   Duration  17.90s (tests 49%, environment 22%, import 16%, setup 7%, transform 6%)

    Isolate  70 workers spawned · ~546ms startup each (spawn + environment, per file)
             at least ~2.39s faster with isolate: false — reuses workers across files instead of one per file
```

### `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"`

Código de saída: **0**.

```text
Checking formatting...
All matched files use Prettier code style!
```

Formatação dos três arquivos de código/testes realizada com `pnpm exec prettier --write apps/web/src/features/sales/form.tsx apps/web/src/features/cash/review.tsx apps/web/tests/commerce/contract-052-screens.test.tsx` (saída 0); o check global acima valida o estado final.

`git diff --check`: saída 0, sem mensagens. Conferência local dos caminhos alterados/criados contra `.ai/scope/T-0013.json` e `.ai/scope/codex.json`: quatro arquivos permitidos, nenhum proibido.

## 5. Solicitações ao Claude e limites

- Executar E2E fora do sandbox, conforme o prompt. E2E não foi executado nesta rodada; não há declaração de validação visual/axe em navegador.
- Nenhuma nova lacuna de contrato ou dependência identificada. As três lacunas desta tarefa foram atendidas pelos campos 0.5.2.

## Rodada 2

### Correção da corrida no detalhe

- `apps/web/src/features/sales/detail.tsx`: durante `state.loading`, as ações Receber, Trocar item/vacina, Pedir cancelamento, Pedir correção, Executar devolução, Trocar beneficiário e Retirar pedido ficam desabilitadas. `SaleActions` também recebe o bloqueio para Confirmar, Descartar e Cancelar sem pagamento, evitando usar o estado anterior ao recebimento.
- Os formulários de ação do detalhe, incluindo os internos a `SaleActions`, usam `key={sale.version}`. Uma versão nova reinicia os valores e a confirmação do formulário aberto.
- **Localização de “Trocar forma”:** nesta árvore, essa ação está em `sales/approvals.tsx`, não em `detail.tsx`. O botão de `RerouteAction` também recebeu `disabled={state.loading}` na consulta da venda usada por essa ação. Nenhuma ação nova foi criada no detalhe.
- `apps/web/src/features/sales/requests.tsx`: o formulário mantém apenas o valor editável em cada linha do plano. Na transformação, `paymentId` e forma natural vêm de `payments[index]`, usando a lista atual de pagamentos não corrigidos. Crédito e débito mapeiam para `card_reversal`. A exibição da forma e a necessidade de chave PIX também usam os pagamentos atuais.
- A quantidade de linhas é conferida antes da validação dos valores, inclusive quando uma linha antiga contém valor inválido. Divergência gera erro em `refundPlan.root`, anunciado no resumo: **“A venda mudou. Feche e abra de novo o pedido.”**

### Erros sem campo visível

Criado `apps/web/src/features/sales/form-errors.tsx`, com adaptadores locais para `SupplyForm` e `CommerceForm`. Eles acrescentam um resumo com `role="alert"` que percorre `formState.errors`, incluindo arrays, caminhos aninhados e campos não registrados/condicionais. As mensagens são deduplicadas; referências internas e caminhos técnicos não são exibidos. Erros `root` do formulário continuam no aviso já existente da base.

**Decisão:** resumir todos os erros de campo, mantendo também os avisos junto aos controles. Assim, a cobertura não depende de manter uma lista manual de campos nem de inferir sua visibilidade pelo DOM. O resumo fica oculto quando vazio. Um listener de captura de `submit`, removido ao desmontar, limpa os erros anteriores antes de `handleSubmit`: o RHF retém erros em caminhos não registrados e, sem essa limpeza, uma nova tentativa não chegava à validação do esquema. O teste verifica que o erro aparece e que o envio funciona depois da correção.

Todos os formulários de `sales/{detail,requests,payment,form,prices,approvals}.tsx` e `cash/{session,review}.tsx` importam os adaptadores locais. **O `SupplyForm` compartilhado de compras e o `StockForm` não foram editados**, nem as reexportações usadas pelo Financeiro.

### E2E e testes de componente

- `apps/web/e2e/commerce.spec.ts`: após cada um dos três recebimentos, espera a quantidade atualizada de recibos na seção Pagamentos e a ação habilitada antes de continuar. No segundo recebimento, também confere o botão de recibo habilitado. Nenhum timeout foi aumentado.
- `apps/web/tests/commerce/reload-screens.test.tsx`: **12 regressões**. Recarga mantida pendente por uma Promise controlada após receber (botão de cancelamento desabilitado e clique sem abrir diálogo); transição sem pagamento → pago sem remontar o cancelamento para dinheiro, PIX, transferência, crédito e débito, verificando o payload; divergência na quantidade de linhas com valor antigo inválido; reinício pela versão com confirmação desmarcada e envio da versão nova; erro de versão sem controle na correção; erro aninhado e reenvio nos dois adaptadores; erro de unidade sem campo visível na abertura do caixa.
- `apps/web/tests/commerce/review-screens.test.tsx`: a asserção da mensagem de cadastro incompleto agora usa correspondência exata com a mensagem do catálogo. A busca parcial anterior encontrava tanto o aviso original como o novo resumo; a presença do aviso e do link continua sendo exigida.

### Verificação e limites

Guia local Next 16 `01-app/03-api-reference/01-directives/use-client.md`, AGENTS da raiz/web e políticas de escopo consultados. Sem rede, dependências novas ou commits. Logs desta rodada: `/tmp/T-0013-r2-*.log`.

Houve uma falha intermitente fora dos arquivos alterados na execução completa: `tests/stock/screens.test.tsx:504`, teste “falha ao carregar lotes de Movimentos aparece e lote desconhecido não vira Todos”, encontrou dois `role="alert"` em vez de um (erro de carregamento e erro de validação do lote). A execução isolada desse arquivo passou: **64/64 testes**, saída **0**. O log da ocorrência foi preservado em `/tmp/T-0013-r2-test-stock-failure.log`; estoque não foi editado.

Resultados finais:

| Comando | Saída | Resultado |
| --- | --- | --- |
| `pnpm --filter @sl/web lint` | 0 | `eslint .`, sem erros |
| `pnpm --filter @sl/web typecheck` | 0 | Tipos de rotas gerados; `tsc --noEmit` sem erros |
| `pnpm --filter @sl/web test` | 0 | **71 arquivos, 1.306 testes aprovados** na repetição completa |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}" "apps/web/e2e/**/*.ts"` | 0 | `All matched files use Prettier code style!` |
| `pnpm --filter @sl/web exec playwright test e2e/commerce.spec.ts --list` | 0 | **11 testes em 1 arquivo**, incluindo cancelamento com devolução |
| `git diff --check` | 0 | Sem erros de whitespace |

Trecho da execução completa final (`/tmp/T-0013-r2-test.log`):

```text
 Test Files  71 passed (71)
      Tests  1306 passed (1306)
   Start at  14:52:08
   Duration  16.55s (tests 51%, environment 22%, import 17%, setup 7%, transform 3%)
```

Permanece o aviso informativo existente de `vite-tsconfig-paths`; nenhuma configuração foi modificada. Conferência dos caminhos contra as duas políticas: **13 arquivos permitidos**, incluindo este relatório, nenhum proibido.

**Solicitações ao Claude:** executar o E2E real fora do sandbox, conforme combinado, e observar a intermitência de estoque registrada acima. Nesta rodada foi executada somente a listagem Playwright; não se declara aprovação do E2E real ou de axe em navegador. Nenhuma dependência ou alteração de contrato solicitada. Alterações deixadas na worktree para revisão e commit pelo Claude.
