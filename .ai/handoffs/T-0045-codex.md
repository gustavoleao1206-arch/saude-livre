# T-0045 — Entrega do Codex

## Situação

Peças A, B e C implementadas na worktree `codex-T-0045`, branch `feature/codex-T-0045-painel-envios-rnds`. Sem commit ou push. Fachadas, contratos, configurações e dependências preservados.

A revisão visual no navegador e o E2E continuam pendentes por restrições do sandbox. A suíte completa tem uma expectativa de navegação a atualizar pelo Claude fora do escopo desta tarefa.

## A. Painel de envios

- Rota `/aplicacoes/envios`, com sincronização da sessão e aviso padrão de acesso; entrada no menu imediatamente após Aplicações, somente com `applications.read` (a navegação atual é plana).
- Cabeçalho com `OFFICIAL_RECORD_DEADLINE_HOURS`; contagens clicáveis, destaque de atraso com tokens de alerta, data mais antiga no fuso da unidade.
- Situação, tipo, atraso e período ficam somente no estado React. Validação de período invertido. Nenhum dado de saúde em URL, console ou storage; link da ficha utiliza apenas o identificador permitido.
- Lista por cursor, tabela em telas largas e cartões abaixo de `xl`; dados, rótulos via `officialRecordLabel`, tentativas, atraso, identificador e erros. Aviso explícito sobre simulação sem valor oficial.
- Seleção exclusiva de erros com `applications.write`, limite de 100, confirmação, proteção contra envio duplicado, aviso com os totais reprocessados/sem mudança e recarga das contagens/lista.
- Esqueletos, vazio, nova tentativa, recusa de acesso pela API e tratamento de falha na próxima página preservando os registros já carregados.
- Mock completado com paginação, período no fuso local, cancelamentos com identificador sintético separado e reprocessamento do envio correto. O mock existente não cobria esses comportamentos.

## B. CNS do vacinador

- Campo opcional com `formatCns`, validação `CnsSchema` e ajuda solicitada.
- Exibição apenas de `cnsHint` depois de salvo; ações Trocar e Remover, com opção de desistir antes de salvar.
- CNS intocado é omitido; substituição envia o número validado; remoção envia `null`.
- Depois de salvar, o campo é limpo e permanece somente a dica devolvida pela API. O mock também guarda apenas a dica.
- Sem `admin.users.manage`, nenhuma leitura do registro é feita.

## C. Códigos do catálogo

- Combobox reutilizado de `components/ui`, com busca, código/sigla/nome e opção Sem código (`null`). Imunobiológicos inativos excluídos.
- SI-PNI da vacina e da apresentação; fabricante da RNDS; ajudas solicitadas nos formulários de criação/edição.
- Listas com detalhes mostram códigos, fabricante e avisos discretos de ausência; apresentam explicitamente o código herdado da vacina quando a apresentação não possui código próprio.
- Campos da RNDS continuam editáveis em apresentações em uso, preservando as restrições dos demais campos.
- Mock de catálogo e sementes guardam/devolvem os campos novos, nulos por padrão.

## Arquivos alterados

- `apps/web/src/app/(app)/aplicacoes/envios/page.tsx` (novo)
- `apps/web/src/config/navigation.ts`
- `apps/web/src/features/applications/official-records.tsx` (novo)
- `apps/web/src/features/applications/professional-registry.tsx`
- `apps/web/src/features/catalog/catalog.tsx`
- `apps/web/src/features/catalog/rnds-codes.tsx` (novo)
- `apps/web/src/mocks/applications/data.ts`
- `apps/web/src/mocks/supplies/catalog.ts`
- `apps/web/src/mocks/supplies/store.ts`
- `apps/web/tests/applications/official-records.test.tsx` (novo)
- `apps/web/tests/applications/professional-registry-cns.test.tsx` (novo)
- `apps/web/tests/supplies/rnds-codes.test.tsx` (novo)
- `.ai/handoffs/T-0045-codex.md` (este relatório)

## Verificações executadas

- `pnpm --filter @sl/web exec vitest run tests/applications tests/supplies`: **14 arquivos, 263 testes aprovados**, incluindo 22 novos testes.
- `pnpm --filter @sl/web exec tsc --noEmit`: **aprovado** após gerar os tipos de rota do Next.
- `pnpm --filter @sl/web exec eslint src tests`: **aprovado**.
- `pnpm --filter @sl/web lint`: **aprovado**.
- `pnpm --filter @sl/web typecheck`: **aprovado**, incluindo `next typegen` e `tsc --noEmit`.
- `pnpm --filter @sl/web test`: **115 arquivos aprovados, 1 arquivo com falha; 2.301 testes aprovados e 1 falhou**. `src/mocks/mocks.test.ts:36` compara a lista exata de itens do menu do aplicador e ainda não inclui `application-sends`, que agora aparece corretamente por `applications.read`. Arquivo fora de `allowed`; não alterado.
- Axe nos testes novos: painel, confirmação, registro profissional salvo/em edição, formulários de vacina/apresentação e busca aberta, com tags `wcag2a`, `wcag2aa`, `wcag21aa`, `wcag22aa`: **sem violações estruturais**. Contraste desabilitado no jsdom, que não calcula geometria/layout. Isso não comprova contraste, área física de toque ou ausência de rolagem horizontal no navegador.
- `WEB_PORT=3200 pnpm --filter @sl/web test:e2e`: **bloqueado**, `listen EPERM: operation not permitted 0.0.0.0:3200`, antes dos testes.
- Tentativa de iniciar Chromium headless para inspeção local: **bloqueada**, `bootstrap_check_in ... Permission denied (1100)` / `SIGTRAP`. Nenhuma validação visual é declarada aprovada.
- `git diff --check`: **aprovado**.
- `node scripts/scope-guard.mjs --base HEAD`: **aprovado**, 13 arquivos verificados, todos no escopo de T-0045.

A primeira checagem de tipos também apontou os tipos de rota ainda ausentes na worktree; `next typegen` (via comando oficial `typecheck`) resolveu. Os erros encontrados durante a escrita dos testes foram corrigidos; os resultados acima refletem a versão final, salvo a expectativa de menu fora do escopo.

## Pendências e solicitações ao Claude

1. Atualizar a expectativa em `apps/web/src/mocks/mocks.test.ts:36` para incluir `application-sends` após `applications`. A mudança está fora de `allowed` em `.ai/scope/T-0045.json`; a interface requerida não foi reduzida para satisfazer a expectativa antiga.
2. Rodar E2E fora do sandbox e verificar 375, 768 e 1440 px nos temas claro e escuro, com axe completo, contraste, teclado e alvos de toque. A implementação usa os tokens existentes, caixas de seleção de 24 px, textos quebráveis, tabela de largura fixa e cartões responsivos; a geometria ainda requer confirmação real.
3. Sem solicitação de dependências, alteração de contratos ou fachadas.

## Revisão especial

- Conferir integração com a API pronta: `late` é string `"true"` no contrato de query; período é pela data local da aplicação; páginas usam `nextCursor`.
- Conferir a omissão explícita de CNS intocado e sua limpeza após sucesso; saída permanece restrita a `cnsHint`.
- Conferir a semântica do código efetivo da apresentação (próprio ou herdado), fabricante independente e edição dos códigos em apresentação já usada.
- Conferir o rótulo de simulação e o reprocessamento separado de cancelamentos. Identificadores determinísticos de cancelamento adicionados aqui são exclusivos do mock.
