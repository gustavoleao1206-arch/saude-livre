# T-0004 — Ajustes do design system

## Resumo

Implementadas busca configurável/desativável e paginação por cursor no DataTable, rótulos administrativos no StatusBadge e suporte a entrada/contexto/saída transformada no FormField. Removido o cast adaptador de ContractForm. Telas administrativas, dashboard e demonstração atualizados.

Alterações deixadas na worktree `feature/codex-T-0004-ajustes-design-system`, sem commits, dependências novas ou acesso a serviços externos. Nenhuma alteração em `data.ts`, mocks, primitivos, contratos ou arquivos protegidos.

Validação local: lint, tipos, 178 testes, formatação e scope guard aprovados. **E2E/axe não executados: o sandbox recusou a abertura da porta 3202.** Não é possível certificar zero violações serious/critical ou a apresentação em navegador nesta execução.

## Arquivos

Alterados:

- `apps/web/src/components/ds/data-table.tsx`
- `apps/web/src/components/ds/data-table.test.tsx`
- `apps/web/src/components/ds/status-badge.tsx`
- `apps/web/src/components/ds/status-badge.test.tsx`
- `apps/web/src/components/ds/form-field.tsx`
- `apps/web/src/features/admin/components/shared.tsx`
- `apps/web/src/features/admin/users.tsx`
- `apps/web/src/features/admin/audit.tsx`
- `apps/web/src/features/admin/organization.tsx`
- `apps/web/src/features/admin/roles.tsx`
- `apps/web/src/features/dashboard/dashboard.tsx`
- `apps/web/src/features/demo/design-system.tsx`
- `apps/web/tests/admin/screens.test.tsx`
- `apps/web/e2e/admin.spec.ts`

Criados:

- `apps/web/src/components/ds/form-field.test.tsx`
- `apps/web/tests/admin/cursor.test.tsx`
- `.ai/handoffs/T-0004-codex.md`

## Decisões

- DataTable mantém paginação cliente e busca ligada por padrão, com placeholder neutro `Buscar…`. A configuração de busca exige `placeholder` e aceita `label`; `search={false}` também impede que um filtro de texto anterior continue ocultamente ativo.
- No modo cursor, `manualPagination` e `manualFiltering` entregam todas as linhas recebidas, independentemente de `pageSize` ou filtros locais anteriores. Busca e seletor de filtro locais ficam ocultos. A ordenação existente continua restrita ao lote recebido.
- O rodapé de cursor informa a quantidade **nesta página**, sem inventar total remoto. Rótulo da página é opcional; anterior exige callback e `hasPrevious`; próximo depende de `hasNext`. Ambos ficam desabilitados durante carregamento. Região rotulada, rolagem própria, cabeçalhos, vazio e skeletons foram preservados; acrescentado `aria-busy`.
- Usuários e auditoria usam `search={false}` e as funções existentes `listUsers`/`listAuditEvents`, enviando `nextCursor` sem interpretá-lo. `useCursor` guarda histórico de cursores para voltar uma página; mudanças nos filtros continuam remontando os resultados e reiniciando o histórico.
- Unidades/CNPJs também tinham busca externa e paginação da fachada. Mantida apenas essa busca, com placeholders por domínio, e aplicado o mesmo modo cursor para eliminar busca e paginação duplicadas. Papéis mantêm busca/paginação cliente, pois `listRoles` entrega a lista completa. Dashboard e demo têm placeholder específico de agendamento.
- `useLoad` identifica qual consulta/revisão concluiu para expor carregamento durante troca de cursor e repetição após erro. Isso impede avançar usando o cursor de um lote ainda anterior. A tabela permanece montada durante a troca de lote.
- StatusBadge conserva os estados clínicos e aceita Ativo, Desativado, Troca de senha pendente, MFA ativo/pendente/obrigatório e Bloqueado. Incluído também Sistema, já presente na tela de papéis, para usar o componente compartilhado em todos os selos administrativos. Prazo do bloqueio continua visível ao lado do badge.
- FormField infere `Control<T, TContext, TTransformedValues>` e o nome específico do campo, mantendo o tipo do valor de entrada no render e o tipo transformado no submit. Removidos `as unknown as Control<I>` e o cast redundante de `name` em ContractForm; contratos de unidade/papel compilam sem o adaptador.

Contraste calculado a partir dos tokens existentes (sem alteração de CSS):

| Tom | Tema claro | Tema escuro |
| --- | ---: | ---: |
| success | 6,65:1 | 7,60:1 |
| warning | 6,42:1 | 8,27:1 |
| danger | 6,35:1 | 7,30:1 |
| info | 6,69:1 | 7,28:1 |
| neutral | 5,53:1 | 7,21:1 |

A suíte de contraste existente verifica esses pares contra 4,5:1 nos dois temas. Isso não substitui a verificação de cores computadas/axe no navegador.

## Resultados dos comandos

Executados em 06/11/2026. Resumo da saída final:

```text
pnpm --filter @sl/web lint
$ eslint .
exit 0 — sem erros ou avisos

pnpm --filter @sl/web typecheck
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
exit 0

pnpm --filter @sl/web test
Test Files  19 passed (19)
     Tests  178 passed (178)
  Duration  16.97s
exit 0

pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.ts"
Checking formatting...
All matched files use Prettier code style!
exit 0

pnpm exec prettier --check "apps/web/tests/admin/**/*.tsx"
Checking formatting...
All matched files use Prettier code style!
exit 0

WEB_PORT=3202 pnpm --filter @sl/web test:e2e
[WebServer] ⨯ Failed to start server
[WebServer] Error: listen EPERM: operation not permitted 0.0.0.0:3202
Error: Process from config.webServer was not able to start. Exit code: 1
exit 1 — nenhum teste executado

pnpm --filter @sl/web exec playwright test --list
Total: 82 tests in 4 files
exit 0 — apenas coleta, não execução

node scripts/scope-guard.mjs
scope-guard: usando escopo específico de T-0004 (.ai/scope/T-0004.json).
scope-guard: 17 arquivo(s) verificados na branch feature/codex-T-0004-ajustes-design-system — todos no escopo de T-0004.
exit 0

git diff --check
exit 0 — sem problemas de whitespace
```

O Vitest emite aviso informativo preexistente sobre resolução nativa de caminhos no Vite (`vite-tsconfig-paths`); configuração protegida mantida.

Os 17 testes novos cobrem busca padrão/configurada/desligada, modo cliente explícito, cursor sem filtragem/fatiamento local, callbacks/opções omitidas/limites/carregamento/vazio, novos tons, terceiro genérico com transform/default e contexto, ajuda/erro acessíveis, falha e repetição da consulta, busca única, avanço/retorno/fim dos lotes e reinício por filtros. Os testes de tela usam a fachada existente, sem alterar os dados. O teste E2E de auditoria foi atualizado e acrescentado um cenário de cursor em usuários; as verificações axe existentes não foram removidas nem afrouxadas.

A primeira rodada teve três falhas nas asserções novas (pageSize configurado só no rerender, texto de vazio incorreto e contagem incluindo links do breadcrumb). Corrigidas as asserções; a execução completa final passou.

## Desvios

Nenhum desvio de escopo. Busca externa e cursor também aplicados a unidades/CNPJs para cumprir o critério de busca única em todas as telas. O teste obrigatório de navegador foi tentado e bloqueado conforme a exceção prevista na tarefa, sem tentativa de elevar permissões.

## Pendências

- Executar os 82 testes Playwright em ambiente que permita abrir a porta 3202 e confirmar zero violações axe serious/critical, responsividade e foco em navegador. Nesta execução, esses resultados permanecem não certificados.
- A paginação usa os cursores reais da fachada demonstrativa existente. A substituição por API permanece na C-04, sem mudança de contratos ou da camada de dados nesta tarefa.

## Solicitações ao Claude

Revisar as alterações e executar `WEB_PORT=3202 pnpm --filter @sl/web test:e2e` fora da restrição de socket do sandbox antes da integração. Não há solicitação de dependência ou alteração de arquivo protegido.
