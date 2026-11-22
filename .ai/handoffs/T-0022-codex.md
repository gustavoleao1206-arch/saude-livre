# T-0022 — Relatório de entrega do Codex

## 1. Resumo

- Ficha com abas Radix `Cadastro` (padrão) e `Cartão de vacinas`; esta última exige `applications.read` local ou de rede. Estado somente em memória.
- Histórico consultado na primeira abertura, uma vez inclusive em Strict Mode. O painel permanece montado e oculto ao voltar ao cadastro. `Atualizar` faz nova leitura explícita. Mudança de pessoa, usuário, unidade ou permissões descarta o painel.
- Cartão e histórico compartilham a lista. Estorno atualiza essa lista sem outra consulta, preserva o histórico e libera o espaço por `placeOnVaccinationCard`. Preservados diálogo, motivo e mensagem de impedimento do próprio aplicador.
- Capa com `cpfHint`, dados pessoais e pai pelo vínculo vigente. Duas grades dos contratos, cinco campos por espaço, datas no fuso da unidade da aplicação, espaços vazios com “sem registro” para leitor de tela e seção condicional de outras vacinas.
- Impressão em página nomeada A4 paisagem: capa com marca oficial original, duas grades de sete colunas com cabeçalhos agrupados e folha adicional para outras vacinas quando houver. Aguarda imagem e fontes antes de imprimir. Não inclui estornos.
- Catálogo com select anulável, linha visível na listagem/detalhe exibido pelo item e formulário de edição. PATCH envia apenas campos alterados. Auditoria traduz o campo, seus valores e `null`.
- Mocks de suprimentos e aplicações atualizados sem editar contratos, fachadas ou testes de compras/estoque.

## 2. Arquivos criados/alterados

- `apps/web/src/features/patients/detail.tsx`
- `apps/web/src/features/applications/history.tsx`
- `apps/web/src/features/applications/vaccination-card.tsx` (novo)
- `apps/web/src/features/applications/print.css`
- `apps/web/src/features/catalog/catalog.tsx`
- `apps/web/src/features/admin/audit-changes.ts`
- `apps/web/src/mocks/supplies/store.ts`
- `apps/web/src/mocks/applications/store.ts`
- `apps/web/src/mocks/applications/data.ts`
- `apps/web/tests/applications/screens.test.tsx`
- `apps/web/tests/applications/vaccination-card.test.tsx` (novo)
- `apps/web/tests/supplies/card-group.test.tsx` (novo)
- `apps/web/tests/admin/applications-audit.test.ts`
- `.ai/handoffs/T-0022-codex.md` (novo)

## 3. Componentes

| Componente | Caminho em `apps/web/src/features` | Estados/variantes | Testes |
| --- | --- | --- | --- |
| PatientDetail | patients/detail.tsx | Cadastro/cartão; permissão local/rede; troca de unidade | vaccination-card.test.tsx |
| PatientApplications / History | applications/history.tsx | carregamento, erro, vazio, atualização, estorno | screens.test.tsx; vaccination-card.test.tsx |
| VaccinationCard / CardCover / ApplicationLines | applications/vaccination-card.tsx | espaços vazios/preenchidos; outras vacinas; capa | vaccination-card.test.tsx |
| PrintVaccinationCard | applications/vaccination-card.tsx | preparo, erro e portal de impressão | ambos os testes de aplicações |
| CardGroupField / VaccineForm | catalog/catalog.tsx | criação, edição, remoção de linha | card-group.test.tsx |

## 4. Decisões de design

- Todas as cores fornecidas ficam em variáveis CSS. Texto `#26395b` em superfícies claras também no tema escuro; contraste calculado acima de 5,5:1 para todas as cores, inclusive fundo/bordas.
- Tela com duas colunas em 768 px, três a partir de 1200 px e uma até 480 px; colunas `minmax(0, 1fr)` e quebra de palavras. Nenhuma largura mínima fixa exige sete colunas na tela.
- Na impressão, agrupamento apenas visual de títulos adjacentes; encaixe clínico exclusivamente do contrato. A regra de Hepatite B ao nascer não foi refeita no frontend.
- Capa impressa ocupa duas metades: marca/título à esquerda e dados à direita, sem ilustrações. CSS de impressão neutraliza margem e bloqueio de rolagem do diálogo.
- Espaços em branco mantêm as cinco linhas; títulos e nomes completos são preservados. A impressão utiliza o arquivo branco original, com `next/image` sem otimização.
- Guias locais do Next.js lidos antes da implementação: `use-client.md` e `image.md` em `apps/web/node_modules/next/dist/docs/01-app/03-api-reference/`.

## 5. Validação executada

| Comando | Resultado | Testes |
| --- | --- | --- |
| `pnpm --filter @sl/web lint` | saída 0 | — |
| `pnpm --filter @sl/web typecheck` | saída 0 | — |
| `pnpm --filter @sl/web test` | saída 0 | 1.805 / 90 arquivos |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | saída 0 | — |
| `pnpm --filter @sl/web exec vitest run tests/applications tests/supplies/card-group.test.tsx tests/admin/applications-audit.test.ts` | saída 0 | 42 / 5 arquivos |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | bloqueado pelo sandbox ao abrir a porta; saída 1 | não iniciados |
| `git diff --check` | saída 0 | — |

Resumos:

```text
$ eslint .

$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully

Test Files  90 passed (90)
     Tests  1805 passed (1805)
  Duration  16.99s

Test Files  5 passed (5)
     Tests  42 passed (42)

Checking formatting...
All matched files use Prettier code style!

[WebServer] Error: listen EPERM: operation not permitted 0.0.0.0:3200
Error: Process from config.webServer was not able to start. Exit code: 1
```

A primeira execução da suíte apontou quatro asserções/setup dos novos testes, corrigidos, e uma falha de temporização em `tests/stock/screens.test.tsx` (“hash abre pedido próprio, desliga minha decisão e rola após montagem”). A execução completa final passou sem mudar esse teste nem o estoque. O aviso existente sobre `vite-tsconfig-paths` permanece.

Cobertura específica: permissão local/rede, leitura tardia única, troca de abas e unidade, atualização, erro/repetição, teclado, ausência de gravação em storage/URL/console, cinco linhas, fuso da aplicação, CPF mascarado, pai vigente/ausente, fallback da mãe, estorno, outras vacinas, estrutura de impressão, imagem oficial, cabeçalho de quatro doses, criação/edição/remoção de linha e rótulos de auditoria.

## 6. Capturas de tela

Não geradas. Além do bloqueio da porta no E2E, a tentativa de iniciar Chromium headless local, sem servidor/rede, terminou em `browserType.launch: Target page, context or browser has been closed`. Não houve inspeção visual real de tablet nem renderização da impressão em PDF. As verificações de estrutura usam Testing Library; não substituem a conferência física de paginação.

## 7. Escopo

Somente caminhos autorizados pela T-0022, incluindo este relatório. Nenhum commit, alteração de dependências, contrato, fachada, configuração ou arquivo E2E. Nenhum acesso externo à rede. Scope guard executado sobre todos os arquivos alterados e novos.

## 8. Limitações e pendências

- Conferência visual final em 768 px e impressão de três/quatro folhas depende de ambiente que permita executar o navegador. Conferir também dados longos e paginação de uma lista extensa de outras vacinas.
- A nota de validação pelo responsável técnico está nas grades como solicitado.
- O seed de suprimentos desta worktree contém somente quatro vacinas sintéticas: Influenza, Hepatite B, Tríplice viral e vacina histórica. Receberam respectivamente `influenza`, `hepatitis_b`, `mmr` e `null`. Não existe seed SBIm adicional em `mocks/supplies` nesta base; não foram acrescentadas vacinas para mudar a massa de compras/estoque. Cadastro/edição já repassavam os campos dos esquemas; os testes novos confirmam persistência de `cardGroup` e remoção com `null`.

## 9. Solicitações ao Claude

- Executar os E2E sob sua responsabilidade e conferir visualmente tablet/print em ambiente com navegador liberado.
- Nenhuma dependência, endpoint ou alteração de contrato necessária.

## 10. Riscos e cuidados

- Histórico continua sendo leitura auditada, apenas ao abrir o cartão ou atualizar. Estado de aba e dados de saúde não são persistidos pelo frontend.
- Nenhum CPF completo é usado no cartão ou no portal de impressão. A revelação de identificadores do cadastro segue seu fluxo anterior.
- Autorização permanece no backend; as permissões da aba servem à apresentação. Mudanças da sessão descartam o histórico visível.
- Paginação e acessibilidade visual precisam da revisão de navegador descrita acima; contraste de cores e interação de teclado tiveram verificações locais.

## Rodada 2

- Capa: “Mãe não declarada” somente quando `motherUndeclared === true`; nos demais casos, exibe `motherName` ou mantém o campo em branco quando ausente, conforme o Cadastro.
- Teste de componente parametrizado com os três casos: declaração explícita (inclusive com nome preenchido, para garantir precedência), nome informado sem declaração e nome ausente sem declaração. Removida a expectativa antiga que tratava nome ausente como mãe não declarada.
- Impressão: usa a Cabin já carregada pelo layout, via `var(--font-cabin)`, com `Arial, sans-serif` como reserva. Mantidos os tamanhos, incluindo a base de 9 pt.
- Consultados os guias locais `use-client.md` e `font.md` do Next.js antes das alterações. Layout e carregamento da fonte preservados.

Arquivos alterados nesta rodada: `apps/web/src/features/applications/vaccination-card.tsx`, `apps/web/src/features/applications/print.css`, `apps/web/tests/applications/vaccination-card.test.tsx` e este relatório.

| Verificação | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | saída 0 |
| `pnpm --filter @sl/web typecheck` | saída 0 |
| `pnpm --filter @sl/web test` | saída 0; 1.808 testes em 90 arquivos |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | saída 0 |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | saída 1; sandbox bloqueou a porta 3200 (`listen EPERM`); testes não iniciados |

Permanece a pendência de revisão visual da impressão em ambiente com navegador liberado. Nenhuma dependência nova, commit ou acesso externo à rede nesta rodada.
