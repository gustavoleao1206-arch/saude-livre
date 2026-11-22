# T-0021 — Telas do Registro de aplicações (M08)

## 1. Resumo

Entregues fila de direitos de dose pendentes da unidade, aplicação em cinco etapas, comprovante, caderneta sob demanda, estorno com controle duplo na interface e edição do registro profissional no detalhe do usuário. Integração pelas fachadas existentes, sem alteração de contratos ou das fachadas do Claude.

A fila usa `sales.entitlements({ unitId, status: 'pending', cursor, limit: 30 })`, com busca por nome apenas nos itens carregados. O fluxo usa `applications.options`, `apply` e os responsáveis ativos de `patients.get`. A primeira opção FEFO vem selecionada; outro lote exige motivo. A triagem respeita `riskAnswer`, `blocking`, versão e confirmação com motivo. Menores precisam de responsável presente. O registro profissional ausente é informado pelo erro da API no topo. `application.screening_outdated` recarrega as opções e limpa o formulário para nova conferência.

O histórico só chama `history` após “Ver histórico”. Estornos mantêm a aplicação riscada, identificação de quem estornou, data/hora e motivo. Quem aplicou recebe a explicação do controle duplo, sem botão de estorno. A impressão usa um portal temporário, sem abrir outra URL. Estado sensível é descartado ao ocultar o histórico, fechar o fluxo ou trocar pessoa/unidade/permissões.

## 2. Arquivos criados/alterados

- `apps/web/src/app/(app)/aplicacoes/page.tsx`
- `apps/web/src/config/navigation.ts`
- `apps/web/src/features/admin/audit-changes.ts`
- `apps/web/src/features/admin/users.tsx`
- `apps/web/src/features/patients/detail.tsx`
- `apps/web/src/features/applications/shared.tsx` — novo.
- `apps/web/src/features/applications/queue.tsx` — novo.
- `apps/web/src/features/applications/flow.tsx` — novo.
- `apps/web/src/features/applications/record.tsx` — novo.
- `apps/web/src/features/applications/history.tsx` — novo.
- `apps/web/src/features/applications/print.css` — novo.
- `apps/web/src/features/applications/professional-registry.tsx` — novo.
- `apps/web/src/mocks/applications/store.ts` — novo.
- `apps/web/src/mocks/applications/data.ts` — novo.
- `apps/web/tests/applications/screens.test.tsx` — novo.
- `apps/web/tests/applications/data.test.ts` — novo.
- `apps/web/tests/admin/applications-audit.test.ts` — novo.
- `apps/web/tests/admin/screens.test.tsx` — substituição da fachada M08 pelo mock nos testes administrativos existentes.
- `.ai/handoffs/T-0021-codex.md` — este relatório.

## 3. Componentes

| Componente | Caminho | Variantes/estados | Testes |
| --- | --- | --- | --- |
| ApplicationsPage / Queue | `features/applications/queue.tsx` | Carregando, erro/repetição, vazio, busca local, cursor, sem permissão | Fila, busca, paginação, bloqueio sem escrita e navegação |
| ApplicationFlow / FlowForm | `features/applications/flow.tsx` | Cinco etapas, menor, bloqueio, risco, FEFO, erro por campo, triagem desatualizada, comprovante | Fluxo completo, motivos, responsável, ausência de lote, erros da API, teclado e retorno de foco |
| ApplicationRecord | `features/applications/record.tsx` | Aplicação válida ou estornada | Comprovante, conselho/registro, lote, validade, local e caderneta riscada |
| PatientApplications / History | `features/applications/history.tsx` | Fechado, carregando, erro, vazio, lista, estorno e impressão | Leitura apenas no clique, permissões, controle duplo, motivo, impressão, limpeza ao trocar unidade |
| ProfessionalRegistry | `features/applications/professional-registry.tsx` | Ausente, preenchido, inválido, salvo, removido, erro da API | Validação pelo contrato, salvar e remover |
| Field / ErrorNotice | `features/applications/shared.tsx` | Rótulos associados, mensagens por campo e foco no erro | Exercitados nos fluxos e nos erros de lote/responsável |

Caminhos da tabela relativos a `apps/web/src`.

## 4. Decisões de design e justificativas

- Diálogo com largura máxima de 672 px e rolagem vertical limitada a 90dvh, reutilizando o Modal existente. Formulário em uma coluna, ações com quebra e cartões de fila flexíveis para tablet de 768 px.
- Etapas numeradas com `aria-current="step"`, foco no título ao avançar/voltar, perguntas em `fieldset`/`legend`, rádios nativos com áreas de toque de 44 px e mensagens ligadas por `aria-describedby`.
- Tokens existentes de superfície, primária, informação, aviso e perigo. Sem texto dourado sobre branco ou animações novas.
- Sugestão numérica de dose baseada no maior D1–D5 anterior (após D5, reforço), explicitamente revisável pelo profissional. Não implementa regras clínicas de intervalo ou idade não previstas neste contrato.
- Nota visível de que a lista inicial de triagem precisa da validação do responsável técnico.
- Erros da API preservam `detail`, com associação de campo via `problemFieldErrors`; erros sem campo aparecem no topo. Envios têm trava contra duplicidade enquanto pendentes.
- Datas/horários em pt-BR. Comprovante e histórico usam o fuso da unidade da aplicação quando disponível na sessão, com o fuso ativo como fallback.
- Caderneta em impressão isolada do shell, com identificação explícita das aplicações estornadas. Conteúdo temporário desmontado ao fechar.
- Menu aceita `applications.read` ou `applications.write`; fila exige escrita. Estorno considera permissão de rede ou da unidade ativa da aplicação. Essas condições são UX; a API mantém a autorização real.
- Os rótulos das ações já vêm de `AUDIT_ACTION_LABELS` em `audit.tsx`. O mapeamento de mudanças também passa a usar esse catálogo, além dos rótulos de `cpf_lookup` e `catalog:import-vaccines`.
- Consultado o guia local Next.js `apps/web/node_modules/next/dist/docs/01-app/03-api-reference/01-directives/use-client.md`. Página protegida mantém `requireSession()` e `SessionSync`; layout raiz e CSP não foram alterados.

## 5. Validação

| Comando | Resultado final | Nº de testes |
| --- | --- | --- |
| `pnpm --filter @sl/web lint` | Código 0 | — |
| `pnpm --filter @sl/web typecheck` | Código 0 | — |
| `pnpm --filter @sl/web test` | Código 0 | 1.795 em 88 arquivos |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Código 0 | — |
| `pnpm --filter @sl/web exec vitest run tests/applications tests/admin/applications-audit.test.ts` | Código 0 | 32 em 3 arquivos |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Bloqueado pelo sandbox; código 1 ao iniciar servidor | Nenhum E2E executado |
| `git diff --check` | Código 0 | — |
| `node scripts/scope-guard.mjs --base HEAD --branch feature/codex-T-0021` | Código 0 | 19 arquivos no escopo |

Resumo das saídas finais:

```text
$ eslint .

$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully

$ vitest run
Test Files  88 passed (88)
     Tests  1795 passed (1795)
  Duration  17.10s

Checking formatting...
All matched files use Prettier code style!

# Testes novos isolados
Test Files  3 passed (3)
     Tests  32 passed (32)

# E2E
Failed to start server
Error: listen EPERM: operation not permitted 0.0.0.0:3200
Error: Process from config.webServer was not able to start. Exit code: 1
```

O Vitest emitiu o aviso existente sobre `vite-tsconfig-paths`, sem mudança de configuração. Falhas intermediárias de sintaxe, tipagem de uma consulta de teste e busca ambígua por rádios foram corrigidas antes da rodada final.

O mock valida entradas/saídas pelos esquemas dos contratos, consome direito e estoque apenas após todas as guardas, recusa aplicação duplicada, bloqueio de triagem, ausência de motivos, menor sem vínculo ativo, registro ausente, versão antiga e lotes vencidos/bloqueados/sem saldo. Estorno por outra pessoa devolve o direito e o saldo uma única vez. O adaptador de fila usa a mesma massa em memória. Dados exclusivamente sintéticos.

## 6. Capturas de tela

Não produzidas. O servidor local foi bloqueado pelo sandbox (`listen EPERM` na porta 3200). Os testes cobrem DOM, teclado, foco e impressão via `window.print` simulado; não comprovam geometria ou renderização visual no navegador.

## 7. Desvios do escopo

Nenhum. Sem commits, alterações de branches, dependências novas ou acesso à rede externa. Nenhum arquivo em `e2e/**`, `src/lib/**`, contratos, backend ou fachadas do Claude foi alterado.

## 8. Limitações e pendências conhecidas

- Inspeção visual em 768 px e impressão real continuam pendentes pelo bloqueio do servidor local.
- E2E e API fictícia de ponta a ponta permanecem sob responsabilidade do Claude. Não foram criados testes E2E nesta tarefa.
- A lista inicial da triagem permanece sinalizada para validação do responsável técnico.
- A sugestão de dose não substitui a conferência do esquema pelo profissional.

## 9. Solicitações ao Claude

- Integrar o M08 à API fictícia de E2E e executar a validação ponta a ponta, incluindo tela de 768 px, temas e impressão da caderneta.
- Conferir o fluxo real com os perfis Vacinador, Gerente e Administrador, inclusive responsáveis de menores e alterações concorrentes de estoque/triagem.
- Nenhuma solicitação de dependência, contrato, endpoint ou configuração para concluir a implementação das telas.

## 10. Riscos percebidos

- Histórico e motivos são dados de saúde: ficam em estado local, sem query cache, URL, console ou storage. A impressão intencional expõe a caderneta ao dispositivo escolhido pelo usuário.
- Trocar pessoa/unidade/permissões desmonta o estado do histórico/fluxo; respostas tardias da leitura auditada são ignoradas após desmontagem.
- Acessibilidade estrutural e teclado exercitados em componente; contraste final, geometria em tablet e impressão precisam da revisão visual indicada acima.
- As guardas de permissão da interface não substituem a autorização/transação da API.
