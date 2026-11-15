# T-0015 — Telas e mock da revisão independente da Etapa 4a

Entrega na worktree, sem commit, rede ou dependências novas. Contratos 0.5.3 e serviços da API usados somente para leitura. Fachadas, `src/lib`, `src/test`, suporte E2E e arquivos de API não foram editados.

## Alterações por arquivo

| Arquivo | Alteração |
| --- | --- |
| `apps/web/src/app/(app)/vendas/relatorios/page.tsx` | Nova rota `/vendas/relatorios`, com `requireSession`, `SessionSync` e título. Segue o guia local de páginas do Next.js 16. |
| `apps/web/src/features/sales/reports.tsx` | Resumo com os seis agrupamentos do contrato; filtros de hoje no fuso da unidade e limite inclusivo de 366 dias; grupos sensíveis apenas com `sales.approve`; tabela com caption, região rolável focável, rodapé, devolvido e líquido; diferenças com sinal, cor de alerta e texto falta/sobra; explicação das datas e contagem cega; carregamento, vazio, erro, nova tentativa e permissão. Formulário de consulta com erros nos campos e `method="post"`, conforme a convenção verificada pela suíte local. |
| `apps/web/src/features/sales/shared.tsx` | Link Relatórios na subnavegação para `sales.read`; ajuda dos formatos DICT no campo PIX, mantendo a orientação específica de cada fluxo. |
| `apps/web/src/features/sales/detail.tsx` | Impressão de recibo e comprovante só com `sales.write`; pagamento corrigido mostra “Recibo anulado pela correção”. |
| `apps/web/src/features/sales/approvals.tsx` | `sale.price_changed` mostra a mensagem pedida, fecha o diálogo e conserva apenas Rejeitar no pedido afetado. Mantém tratamento distinto de versão desatualizada. |
| `apps/web/src/features/sales/form.tsx` | Aviso da alçada compara desconto × 10.000 com bruto × pontos-base, sem arredondar o percentual. |
| `apps/web/src/features/cash/session.tsx` | Nota de sangria/suprimento passa integralmente pelo contrato, incluindo os limites de 3 a 200 caracteres e erro no campo. Rótulo obrigatório preservado. |
| `apps/web/src/features/cash/review.tsx` | Ajuda e validação de `receivedAmount` até o enviado; recusa de recontagem apresenta o `detail` e mantém somente Conferir fechamento. |
| `apps/web/src/mocks/commerce/sales.ts` | Seis agrupamentos equivalentes ao serviço: datas de confirmação/recebimento/execução/decisão, autores visíveis, quantidades, devolvido por executor ou forma original do cartão, cancelamentos e diferenças fechadas, sessão própria não fechada excluída apenas dos recebidos/devolvidos. Validação de período e permissões. Comprovante usa itens do pedido; impressão exige escrita; pagamento corrigido não imprime. Aprovação revalida pessoas e preços; parcelas de ao menos um centavo; chave do pedido apagada na decisão e máscara removida da devolução trocada. A validação existente já usa os contratos atualizados e, portanto, normaliza PIX antes de mascarar; testes cobrem os cinco formatos. |
| `apps/web/src/mocks/commerce/sale-rules.ts` | Alçada em centavos; cancelamento preserva o desconto original do item, como a API, para o resumo de cancelamentos também após trocas. |
| `apps/web/src/mocks/commerce/store.ts` | Situação do pagamento prioriza o líquido e o saldo a receber, com regras específicas para venda cancelada. |
| `apps/web/src/mocks/commerce/cash.ts` | Recusa recebimento acima da sangria em `receivedAmount`; recusa recontagem quando o operador tem outra sessão em abertura em revisão, aberta ou recontagem, com explicação. |
| `apps/web/src/mocks/commerce/finance.ts` | Desativação recusa conta de origem ou cofre de destino com sangria pendente, mesmo com saldo zero. |
| `apps/web/tests/commerce/review-regressions.test.ts` | Atualiza regressão de recibos para exigir escrita e testar a recusa ao auditor. |
| `apps/web/tests/commerce/review-053.test.ts` | Regressões de regras e paridade do mock: seis agrupamentos, datas e autor, contagem cega, devolução de cartão e linhas só com devolvido, cancelamento total e após troca, erros nos campos corretos, PIX normalizado e apagado, alçada exata, pessoas/preço revalidados, parcela mínima e R$ 50 em aberto após a troca do exemplo. |
| `apps/web/tests/commerce/review-053-screens.test.tsx` | Testes de componentes para relatórios, permissões, estados, colunas/rodapé, sinais de falta/sobra, validação e acessibilidade dos campos, recibos anulados, recontagem recusada, aprovação desatualizada e limite em centavos. |
| `apps/web/e2e/commerce.spec.ts` | Inclui relatórios na matriz axe claro/escuro e larguras 375/768/1440. Novo cenário: Gerente consulta cancelamentos e diferenças após cancelamento, suprimento, sangria e fechamento com falta. Transferências preenchem a nota. |
| `.ai/handoffs/T-0015-codex.md` | Este relatório, com alterações e saídas dos comandos. |

## Verificação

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

 RUN  v5.0.5 /Users/luisamorim/Desktop/PROJETOS LEAO AMORIM TECNOLOGIA/saude-livre-worktrees/codex-T-0015/apps/web


 Test Files  74 passed (74)
      Tests  1444 passed (1444)
   Start at  17:29:19
   Duration  17.32s (tests 52%, environment 21%, import 18%, setup 6%, transform 3%)

    Isolate  74 workers spawned · ~483ms startup each (spawn + environment, per file)
             at least ~2.27s faster with isolate: false — reuses workers across files instead of one per file
```

### `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}" "apps/web/e2e/**/*.ts"`

Código de saída: **0**.

```text
Checking formatting...
All matched files use Prettier code style!
```

### `pnpm --filter @sl/web exec playwright test e2e/commerce.spec.ts --list`

Código de saída: **0**.

```text
Listing tests:
  [chromium] › commerce.spec.ts:48:5 › comércio: axe claro/escuro e responsividade light 375
  [chromium] › commerce.spec.ts:48:5 › comércio: axe claro/escuro e responsividade light 768
  [chromium] › commerce.spec.ts:48:5 › comércio: axe claro/escuro e responsividade light 1440
  [chromium] › commerce.spec.ts:48:5 › comércio: axe claro/escuro e responsividade dark 375
  [chromium] › commerce.spec.ts:48:5 › comércio: axe claro/escuro e responsividade dark 768
  [chromium] › commerce.spec.ts:48:5 › comércio: axe claro/escuro e responsividade dark 1440
  [chromium] › commerce.spec.ts:81:1 › abre caixa, vende dentro da alçada, recebe dinheiro/cartão e imprime recibo
  [chromium] › commerce.spec.ts:144:1 › desconto acima da alçada é aprovado por outro perfil
  [chromium] › commerce.spec.ts:163:1 › pede cancelamento em dinheiro, outra pessoa aprova e operador devolve
  [chromium] › commerce.spec.ts:207:1 › fecha às cegas com diferença e outro perfil confere
  [chromium] › commerce.spec.ts:230:1 › configura conta, pede saldo inicial e outro perfil aprova
  [chromium] › commerce.spec.ts:272:1 › Gerente consulta cancelamentos e diferenças depois do cancelamento e fechamento
Total: 12 tests in 1 file
```

### Escopo e whitespace

Executado `node scripts/scope-guard.mjs --branch feature/codex-T-0015 --files …`, passando os 18 caminhos de `git diff --name-only` e `git ls-files --others --exclude-standard` como um argumento CSV, via `subprocess.run`. Código de saída: **0**.

```text
scope-guard: usando escopo específico de T-0015 (.ai/scope/T-0015.json).
scope-guard: 18 arquivo(s) verificados na branch feature/codex-T-0015 — todos no escopo de T-0015.
```

`git diff --check`: código de saída **0**, sem saída.

## Resultado e limites da verificação

- 1.444 testes aprovados em 74 arquivos. Os dois arquivos novos contêm 53 testes; a suíte de formulários também reconheceu e validou o novo formulário.
- Lint final sem warnings. Typecheck e Prettier aprovados.
- Rodadas intermediárias encontraram seletores/opções de Testing Library nos novos testes e a exigência de `method="post"`; corrigidos e verificados na execução final acima.
- O aviso do Vitest sobre `vite-tsconfig-paths` já existia; nenhuma configuração ou dependência foi modificada.
- Playwright: **somente listagem**, com 12 cenários. E2E real, execução de axe no navegador e inspeção visual responsiva **não executados**, conforme a instrução de deixar a execução fora do sandbox com o Claude. Nenhum desses resultados é declarado aprovado.
- Sem commit; todas as mudanças permanecem na worktree.

## Solicitações ao Claude

Nenhuma alteração de dependência, contrato ou arquivo fora do escopo é necessária. Executar os E2E fora do sandbox, incluindo a matriz axe/responsividade e o cenário novo, e revisar a entrega antes do commit.
