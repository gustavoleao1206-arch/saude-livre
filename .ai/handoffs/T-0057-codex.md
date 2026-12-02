# T-0057 — Importar planilhas

Entrega para revisão do Claude, na branch `feature/codex-T-0057-importar-planilhas`.
Início conferido em 02/12/2026 às 13:55:28 (-03), depois do horário mínimo de 12:54.
Alterações deixadas na worktree, sem commit, sem dependências novas e sem acesso externo à rede.

## Arquivos criados e alterados

Criados:
- `apps/web/src/app/(app)/importar-planilhas/page.tsx`: rota com `requireSession()`, `SessionSync` e sessão validada entregue à tela.
- `apps/web/src/features/admin/imports/imports-page.tsx`: bloqueio por `networkPermissions`, carregamento da lista, seleção da importação mais nova por tipo e cartões responsivos.
- `apps/web/src/features/admin/imports/import-card.tsx`: arquivo, validação pela fachada, envio, acompanhamento, metadados, estados e ações.
- `apps/web/src/features/admin/imports/import-summary.tsx`: contagens discriminadas por tipo, motivos positivos, tabela com limite de altura e CSV pela fachada.
- `apps/web/src/features/admin/imports/import-confirmation.tsx`: confirmação de cadastro e cancelamento, bloqueio durante envio, erro e retorno do foco.
- `apps/web/src/features/admin/imports/import-error.ts`: mensagem do catálogo com `detail`, incluindo o limite de 5 MB para 413.
- `apps/web/tests/admin/imports/fixtures.ts`: massa sintética validada pelos contratos.
- `apps/web/tests/admin/imports/screens.test.tsx`: 30 testes de tela, incluindo axe nos dois temas.
- `apps/web/tests/admin/imports/audit.test.ts`: 6 testes dos rótulos e preservação das exportações.
- `.ai/handoffs/T-0057-codex.md`: este relatório.

Alterados, apenas nos trechos necessários:
- `apps/web/src/config/navigation.ts`: item Importar planilhas em Administração, `FileUp`, `/importar-planilhas`, `admin.data.import`.
- `apps/web/src/features/admin/audit-changes.ts`: campos e valores da importação. As ações já estavam em `AUDIT_ACTION_LABELS`; a situação anterior é interpretada pelo tipo para não mudar “Pronta para baixar” das exportações da T-0059.
- `apps/web/src/mocks/mocks.test.ts`: visibilidade do item nos sete perfis existentes. A contagem existente já é dinâmica.

A fachada, seus testes, contratos, dependências, configurações e arquivos de segurança não foram alterados.

## Comandos e resultados

Resultados finais:

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | Exit 0. Dois avisos preexistentes em `components/shell/brand-logo.tsx`: `eslint-disable` sem efeito e `<img>` em vez de `next/image`. Nenhum erro. |
| `pnpm --filter @sl/web typecheck` | Exit 0. Geração dos tipos de rota e TypeScript aprovados. |
| `pnpm --filter @sl/web test` | Exit 1. **2.727 passaram e 2 falharam**, em 149 arquivos (147 passaram). As duas falhas exigem arquivos fora do escopo; detalhadas abaixo. |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Exit 0. Todos os arquivos correspondentes formatados. |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Exit 1 antes de executar cenários: `listen EPERM: operation not permitted 0.0.0.0:3200`. Executado conforme AGENTS.md; nenhum E2E criado ou alterado. |
| `pnpm --filter @sl/web exec vitest run tests/admin/imports` | Exit 0. **36 testes passaram**, inclusive axe estrutural nos temas claro e escuro. Também passaram na execução completa final. |
| `IMPORT_VISUAL_DIR=/tmp/T-0057-visual pnpm --filter @sl/web exec vitest run tests/admin/imports tests/admin/audit-changes.test.ts tests/m15/screens.test.tsx src/mocks/mocks.test.ts` | Exit 0 na execução intermediária: 85 testes passaram. Exportou DOM sintético para preparação das capturas. |
| `node /tmp/T-0057-visual-check.cjs` | CSS local compilado; Chromium não iniciou: `bootstrap_check_in ... Permission denied (1100)`, seguido de SIGTRAP. Não produziu screenshots nem medição de layout/contraste. |
| `git diff --check` | Exit 0. |
| `node scripts/scope-guard.mjs --base HEAD` | Exit 0. Os **13 arquivos locais** estão no escopo da T-0057. |
| `node scripts/scope-guard.mjs` | Aponta 28 arquivos fora do escopo na comparação com o `develop` local, todos herdados dos commits da T-0059 já presentes no HEAD inicial. Não são alterações desta entrega. |

A worktree estava limpa ao iniciar, no commit `f593436`, já com a T-0059. O `develop` local ainda não inclui esses commits, por isso a comparação padrão do scope guard inclui alterações anteriores à tarefa. A validação com `--base HEAD` cobre exatamente todas as mudanças desta entrega, inclusive arquivos novos. Nenhuma referência ou branch foi alterada.

Logs finais em `/tmp/T-0057-{lint,typecheck,tests,prettier}-final.log`; erro dos E2E em `/tmp/T-0057-e2e.log`.

Durante o desenvolvimento foram corrigidos: nomes de regiões duplicados detectados pelo axe, ausência de `method="post"` detectada pela suíte de segurança e duas opções de consulta de teste incompatíveis com os tipos do Testing Library. Esses problemas não constam das falhas finais.

## Capturas das telas e situações

**Não há capturas visuais concluídas.** O sandbox impediu iniciar o Chromium; não foi contornado. Não declaro aprovado o critério de ausência de rolagem horizontal em 375, 768 e 1440 px nem o contraste calculado no navegador.

Foram exportados somente os DOMs sintéticos abaixo, em `/tmp/T-0057-visual/`, para apoiar a futura captura (não equivalem a screenshots):
- `loading.html`: esqueleto dos dois cartões.
- `empty.html`: campos de arquivo, instruções e unidade ativa.
- `checking.html`: progresso 4 de 20 e impedimento de envio no outro cartão.
- `patients-preview.html`: contagens dos pacientes, motivos, 500 linhas e aviso de 730 linhas no total.
- `suppliers-preview.html`: contagens e motivos dos fornecedores.
- `confirm-light.html` e `confirm-dark.html`: diálogo com o efeito do cadastro.
- `cancel-dialog.html`: confirmação do descarte.
- `running.html`: cadastro em andamento e explicação de que a carga continua ao fechar.
- `done.html`: resultado real distinto da prévia e novo envio disponível.
- `failed.html`, `expired.html`, `canceled.html`: estados encerrados.
- `forbidden.html`: ausência da permissão de rede.
- `data_import-real_data_not_ready.html`, `data_import-header_invalid.html`, `data_import-already_open.html`, `access-forbidden.html`, `validation_failed.html`: mensagens do catálogo, detalhe e limite de tamanho.

O axe do jsdom passou nos dois temas, na página e no diálogo. A regra de contraste é desativada nesse ambiente porque ele não calcula geometria/cor; a verificação visual continua pendente.

## Decisões de UI e comportamento

- Dois cartões em colunas a partir de `xl`, empilhados abaixo disso, com `min-w-0`, textos quebráveis, selos com texto e tabela de largura fixa. Tokens de cores existentes do design system, sem dourado sobre branco.
- A unidade ativa aparece no cartão de pacientes. A unidade registrada no envio também aparece nos metadados, para não atribuir uma carga antiga à unidade atualmente selecionada.
- O campo do tipo aberto fica oculto; o outro tipo fica bloqueado com explicação. A API continua responsável por validar a trava de rede e todas as permissões.
- A fachada recebe o arquivo sem leitura do conteúdo pela tela. Nenhum nome, CPF, telefone ou e-mail das linhas é exibido; a tabela usa somente números de linha e rótulos dos motivos.
- Progresso nativo acessível, com valores ARIA, texto e região de status. Polling sequencial por `setTimeout` a cada `DATA_IMPORT_POLL_MS`, somente em `checking`/`running`, sem pedidos sobrepostos. Limpeza ao desmontar, na mudança de estado e durante mutações. Leituras antigas são ignoradas após cancelamento.
- Falha transitória do acompanhamento mostra alerta e permite a próxima leitura. Um 404 libera o novo envio porque o resumo pode ter desaparecido da memória.
- Em `ready`, o temporizador para, conforme o requisito. O horário limite vem de `expiresAt`; a lista inicial e as releituras após recusas definitivas reconhecem `expired`. A tela não mantém um segundo relógio periódico enquanto a prévia está parada.
- Chave de idempotência criada ao abrir a confirmação e preservada enquanto o mesmo diálogo permanece aberto, inclusive após falha. Uma nova abertura representa nova tentativa. Cliques repetidos durante o envio ficam bloqueados.
- Recusas `not_ready`, `not_cancelable` e `not_owner` provocam releitura para reconciliar o estado/capacidades; uma ação que deixou de ser permitida fica desabilitada no diálogo.
- Diálogo construído com os primitivos existentes, seguindo o padrão de foco/bloqueio da T-0034. O `DeleteDialog` tem textos de botão fixos de exclusão, inadequados ao cadastro e cancelamento; não foi modificado fora do escopo.
- Escape/Voltar devolvem foco ao botão de origem. Após mudança de estado que remove o botão, o foco vai ao título do cartão.
- Números com `Intl.NumberFormat("pt-BR")`, datas/horários com `Intl.DateTimeFormat` no fuso do navegador. Motivos zerados não aparecem. CSV sempre pela função `saveIssuesCsv` da fachada.

## Pendências

1. A suíte completa ainda não está verde por duas integrações exigidas pela rota/menu novos, ambas fora de `.ai/scope/T-0057.json`.
2. O menu existente filtra apenas `session.permissions`. Como `admin.data.import` é permissão exclusiva de rede nos contratos, os perfis válidos atuais apresentam o item corretamente. **A checagem explícita de `networkPermissions` no menu ainda precisa ser integrada**; somente a página faz essa checagem de forma independente nesta entrega.
3. Capturas e validação real de layout, contraste e navegação no navegador, nos três tamanhos e dois temas.
4. E2E do Claude em ambiente que permita abrir a porta e iniciar o Chromium.

## Solicitações ao Claude

São ajustes necessários, não novas dependências. Os arquivos envolvidos são vedados pelo AGENTS.md ou não constam no escopo da tarefa; não foram editados.

1. **Registrar a rota no controle de sessão:** adicionar `"importar-planilhas"` em `SESSION_ROUTE_SEGMENTS`, em `apps/web/src/lib/security/session-gate.ts`. A falha `session-gate.test.ts > cobre todas as pastas do grupo (app)` compara as pastas com essa lista. A nova página já usa `requireSession()`; falta o registro da experiência de redirecionamento no proxy.
2. **Atualizar a expectativa do dashboard:** acrescentar `"/importar-planilhas"` entre `"/auditoria"` e `"/configuracoes"` em `apps/web/src/features/dashboard/dashboard.test.tsx`, teste “administrador vê os atalhos do Módulo 01”. O dashboard deriva os atalhos do grupo Administração, então o novo link aparece corretamente e altera a lista esperada.
3. **Fazer o menu e o atalho consultarem a permissão de rede:** em `apps/web/src/components/shell/app-shell.tsx` e `apps/web/src/features/dashboard/dashboard.tsx`, filtrar `admin.data.import` pelas `networkPermissions` antes de passar `permissions` para `visibleNavigation`, ou ampliar essa função e seus chamadores para receber a sessão. Correção mínima sugerida: conservar uma permissão `p` quando `p !== "admin.data.import" || networkPermissions.includes(p)`. No dashboard é necessário também obter `networkPermissions` da sessão. Acrescentar o caso de sessão sintética que possui a permissão efetiva, mas não a de rede, nos testes desses consumidores.
4. Executar os E2E e as capturas em ambiente sem os bloqueios registrados. Reexecutar a suíte completa após os itens 1 e 2.
