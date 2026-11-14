# T-0011 — Telas e mock das decisões 16 a 20 do proprietário

## Resumo

Implementados o histórico e a confirmação das correções de temperatura, o aviso de implantação do saldo inicial e a paridade do mock para alertas e encerramento da implantação. Validado o campo de justificativa da bonificação já entregue pelo Claude. Acrescentados 24 testes Vitest e um fluxo E2E nas seis combinações existentes de tema/largura.

Alterações deixadas na worktree, sem commits, dependências novas ou acesso à rede externa. Contratos, API, fachadas, `src/lib/**` e `e2e/support/**` somente consultados/importados. Lidos os AGENTS.md da raiz e de `apps/web`, os escopos global/T-0011, as decisões finais da arquitetura, o CHANGELOG 0.4.5, os contratos e serviços de referência solicitados e o guia local do Next.js 16 sobre Client Components.

**Limitação da validação:** E2E/axe bloqueados antes da execução dos cenários: o sandbox impede o servidor de escutar na porta 3211.

## Arquivos

- `apps/web/src/features/stock/cold-chain.tsx`
- `apps/web/src/features/stock/operations.tsx`
- `apps/web/src/mocks/supplies/cold-chain.ts`
- `apps/web/src/mocks/supplies/stock.ts`
- `apps/web/src/mocks/supplies/stock-state.ts`
- `apps/web/tests/stock/owner-decisions.test.ts` (novo)
- `apps/web/tests/stock/owner-decisions-screens.test.tsx` (novo)
- `apps/web/tests/stock/domain.test.ts`
- `apps/web/tests/stock/final-review.test.ts`
- `apps/web/tests/stock/final-review-screens.test.tsx`
- `apps/web/e2e/stock.spec.ts`
- `.ai/handoffs/T-0011-codex.md`

## Entrega por item — telas

1. **Decisão 18 — histórico:** selo “Aguardando confirmação de outra pessoa”; quem registrou vê a explicação exigida. O botão “Confirmar correção” aparece apenas com `stock.quality.release` na unidade do equipamento e autoria diferente. Usa `Modal`/`StockForm`, com a confirmação padrão obrigatória e os dados da medição, motivo e autor. Chama `cold.confirmCorrection`, anuncia e foca “Correção confirmada” e recarrega histórico/equipamento. A confirmação mostra nome e data/hora pelo `Stamp`, no fuso da unidade. Erros continuam pelo formulário padrão; a mensagem anterior é limpa ao abrir outra confirmação.
2. **Decisão 17 — saldo inicial:** aviso fixo com o texto solicitado. Pedido e aprovação exibem `stock.opening_closed` pelo caminho de erro existente, sem tradução paralela nem tratamento especial do contrato.
3. **Decisão 16 — bonificação:** conferido o campo já existente “Justificativa da bonificação ou doação”. Teste importa XML sintético, marca bonificação, ajusta custos/total a zero e envia sem justificativa: verifica mensagem do contrato associada ao campo, `aria-invalid`, foco e ausência de entrada. Preencher a justificativa permite receber.

## Entrega por item — mock

1. **Decisão 18:** revisado e mantido o ponto de partida do Claude: correção de leitura fora da faixa nasce pendente; confirmação exige qualidade na unidade, recusa autoria própria e leitura sem pendência ou já confirmada. Acrescentado o mesmo `Problem.detail` da API para `stock.request_decided`. O alerta considera todas as pendências do equipamento, inclusive correção posteriormente corrigida ou seguida de nova leitura normal. Mantém a mensagem específica até confirmar todas; se a última leitura continuar fora da faixa, permanece o alerta de excursão, como na referência. Equipamentos desativados continuam fora da lista de alertas, como a API.
2. **Decisão 17:** `assertOpeningAllowed` recusa qualquer movimento diferente de `opening`, tanto no pedido quanto na aprovação, dentro da operação atômica. A segunda unidade da semente fica sem movimentos; seu inventário demonstrativo passa a ter zero lotes não contados. Os testes antigos que precisavam de saldo em duas unidades agora criam explicitamente esse saldo. O teste de fila conserva um pedido feito durante a implantação e ainda pendente após o começo dos movimentos.
3. **Decisão 16:** o contrato continua responsável por exigir `withoutOrderReason`. Conferidas as sementes e fixtures de recebimento: as entradas sem pedido e os casos válidos de bonificação enviam justificativa. A regressão nova verifica recusa atômica sem justificativa, entrada válida e alerta ao Gerente.
4. **Decisões 19 e 20:** a auditoria do contato do fornecedor pertence à API e não exigiu mudança de tela/mock neste escopo. Mantido o prazo provisório de 12 horas; teste verifica ausência de atraso exatamente em 12 h e presença um segundo depois, no equipamento e no alerta.

Os **16 novos testes de domínio** cobrem permissões, autoria, confirmação repetida, leitura não confirmável, persistência de pendências, múltiplas correções, excursão ainda existente, implantação e bonificação. Ao fim de cada caso, reconciliam saldo com as três colunas do razão, doses dos bloqueios e disponível em todas as unidades. Recusas do saldo inicial e da bonificação verificam o estado integral intacto; a aprovação revalida inclusive reservas e reservas desfeitas, sem alteração do saldo físico.

Os **oito novos testes de tela** cobrem o fluxo Aplicador → Gerente, a confirmação obrigatória, autoria/permissão na unidade, erro de decisão concorrente, aviso/erro no pedido e na aprovação de saldo inicial e validação da justificativa. O **E2E** acrescentado usa Aplicador para corrigir e Gerente para confirmar após recarga, verifica autoria/data persistidas e inclui axe antes e depois da confirmação, em claro/escuro e 375/768/1440 px.

## Verificações

| Comando | Resultado final |
| --- | --- |
| `pnpm --filter @sl/web lint` | Saída 0; sem erros ou avisos do ESLint. |
| `pnpm --filter @sl/web typecheck` | Saída 0; `next typegen && tsc --noEmit`. |
| `pnpm --filter @sl/web test` | Saída 0; **64 arquivos, 1.134 testes aprovados**, 17,01 s. |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"` | Saída 0; todos os arquivos no padrão Prettier. |
| `WEB_PORT=3211 pnpm --filter @sl/web test:e2e` | Saída 1; `listen EPERM: operation not permitted 0.0.0.0:3211`. Nenhum cenário executado. |
| `pnpm exec playwright test e2e/stock.spec.ts --list` (em `apps/web`) | Saída 0; 42 cenários descobertos. Apenas descoberta, sem execução. |
| `node scripts/scope-guard.mjs --base HEAD` | Saída 0; 12 arquivos, todos no escopo T-0011. |
| `git diff --check` | Saída 0, incluindo o relatório. |

Logs: `/tmp/T-0011-{lint,typecheck,test,prettier,e2e,e2e-list,targeted,scope}.log`. Mantido o aviso preexistente do Vitest sobre `vite-tsconfig-paths`, sem alteração de dependências/configuração.

Nas primeiras execuções, foram corrigidas fixtures dependentes da antiga semente da segunda unidade, valores inválidos em fixtures novas, normalização ISO e espera dos estados assíncronos. O teste de tela também identificou a necessidade de foco explícito no anúncio após fechar o diálogo; corrigida com `Result.focusKey`. A primeira checagem de tipos detectou um nome incorreto de movimento no teste (`unreserve`); corrigido para `release`. A suíte completa final acima é posterior a todas as correções.

## Desvios e solicitações ao Claude

1. **Executar E2E/axe fora do sandbox**, incluindo o novo fluxo nas seis combinações de tema/largura. Não se declara E2E nem axe aprovado nesta entrega.
2. Revisar as alterações e realizar o commit pelo fluxo do Claude. Não foram necessárias mudanças de contrato, fachada, suporte E2E ou dependências.
