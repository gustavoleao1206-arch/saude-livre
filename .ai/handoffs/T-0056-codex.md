# T-0056 — Acerto entre CNPJs (M10c)

## Entrega

Branch: `feature/codex-T-0056-acerto-entre-cnpjs`. Alterações deixadas na worktree, sem commit ou push.

Implementadas a rota protegida `/financeiro/acerto-entre-cnpjs`, as abas Prévia do mês, Extrato e Fechamentos, o cartão de configurações de rede e a ligação dos títulos com o acerto. Toda leitura e gravação do acerto usa a fachada existente `createIntercompanyData`; ela não foi alterada. Mocks são usados apenas pelos testes, não pela tela de produção.

Leituras prévias: AGENTS da raiz e de apps/web; políticas de escopo geral e T-0056; ADR-0030; M10, seções 3.5, 8.1 e 9.3; contratos e fachada; documentação local Next.js 16 de `page`.

## Arquivos criados

- `apps/web/src/app/(app)/financeiro/acerto-entre-cnpjs/page.tsx`: Server Component com `requireSession()` e `SessionSync`.
- `apps/web/src/features/finance/intercompany/page.tsx`: acesso exclusivamente com `finance.read` de rede e abas acessíveis.
- `apps/web/src/features/finance/intercompany/shared.tsx`: fachada vinculada à sessão, apresentação de CNPJ, mês anterior, esqueletos e paginação.
- `apps/web/src/features/finance/intercompany/preview.tsx`: aviso da chave/taxa, pares, situações não fecháveis, vencimento e confirmação do fechamento.
- `apps/web/src/features/finance/intercompany/entries.tsx`: filtros, extrato responsivo, paginação por cursor e estornos negativos.
- `apps/web/src/features/finance/intercompany/closings.tsx`: lista paginada, detalhe, títulos, unidades e estorno confirmado com motivo.
- `apps/web/src/features/finance/intercompany/settings.tsx`: chave e taxa com permissões independentes, esquemas dos contratos, versão e tratamento de conflito.
- `apps/web/src/mocks/intercompany/fixtures.ts`: dois CNPJs de demonstração, segundo alfanumérico; dose, transferência, estorno, saldo e fechamentos fechado/estornado. Validação pelos esquemas.
- `apps/web/tests/finance/intercompany/screens.test.tsx`: 34 casos de componente, fachada substituída por `vi.mock`.
- `apps/web/tests/finance/intercompany/titles.test.tsx`: 2 casos cobrindo lista/detalhe dos títulos a pagar e a receber.
- `apps/web/tests/finance/intercompany/fixtures.test.ts`: 2 casos para contratos, valores do razão e mês anterior na virada do ano.
- `.ai/handoffs/T-0056-codex.md`: este relatório.

## Arquivos existentes alterados

- `apps/web/src/features/sales/shared.tsx`: somente inclusão condicional do link no menu financeiro com leitura de rede.
- `apps/web/src/app/(app)/financeiro/configuracoes/page.tsx`: somente importação e renderização do cartão.
- `apps/web/src/features/finance/titles.tsx`: somente rótulo/link “Ver o acerto” no resumo e supressão das ações Alterar/Excluir para origem `intercompany`. Os demais tipos conservam o comportamento anterior.

## Comandos e resultados

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | PASSOU, código 0. |
| `pnpm --filter @sl/web typecheck` | PASSOU, código 0, incluindo geração dos tipos da rota. |
| `pnpm --filter @sl/web test` | PASSOU, código 0: 156 arquivos, 2.810 testes, incluindo os 38 novos casos. |
| `pnpm --filter @sl/web exec vitest run tests/finance/intercompany` | Rodada inicial passou com 27 testes de tela; os 11 casos adicionais foram executados na suíte completa acima. |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | BLOQUEADO, código 1: Next não pôde iniciar o servidor (`listen EPERM: operation not permitted 0.0.0.0:3200`). Nenhum E2E foi declarado aprovado. |
| `git diff --check` | PASSOU, sem erros de whitespace. |
| `node scripts/scope-guard.mjs` | FALHOU, código 1: encontrou 24 arquivos de T-0053/T-0055 já commitados no histórico entre `develop` e `HEAD`, anteriores a esta entrega. |
| `node scripts/scope-guard.mjs --base HEAD` | PASSOU, código 0: os 15 arquivos locais desta entrega estão no escopo T-0056. |

As primeiras rodadas identificaram erros de tipagem na composição Zod e nos seletores de teste, além de um mock incompleto de `next/navigation`. Corrigidos antes das execuções finais aprovadas. A suíte completa emite os avisos já existentes de `vite-tsconfig-paths` e de canvas no JSDOM, sem falha de testes. Não foram instaladas dependências.

Logs desta execução: `/tmp/t0056-lint.log`, `/tmp/t0056-typecheck.log`, `/tmp/t0056-test.log`, `/tmp/t0056-e2e.log` (arquivos temporários locais).

## Capturas e revisão visual

Não foram obtidas capturas reais do navegador. O servidor local foi impedido pelo sandbox, conforme o erro de E2E acima. As descrições a seguir correspondem à implementação e aos testes de DOM; não são apresentadas como capturas ou validação visual em navegador:

- **Prévia:** cabeçalho e abas; aviso com situação da rede e taxa; mês; tabela de credor/devedor, valores nos dois sentidos, líquido e linhas; confirmação com vencimento e observação.
- **Extrato:** filtros de mês, CNPJ, tipo e aberto; estorno com selo, doses negativas e “Valor negativo · estorno”; referência da transferência e lote; carregar mais.
- **Fechamentos:** número, mês, situação, vencimento e identificador de quem fechou; detalhe com pares, unidades, links dos dois títulos; formulário de motivo e confirmação do estorno.
- **Configurações:** aviso da rede; interruptor e salvamento da chave para Administrador; taxa e salvamento independentes para Financeiro; aviso persistente de conflito com valores recarregados.
- **Celular:** reutilização de `ResponsiveFinanceTable`, que apresenta cada linha como bloco com rótulos por célula abaixo de 1024 px; filtros em grade adaptável e abas com quebra de linha. Revisão visual real permanece pendente.

## Decisões de UI e permissões

- Sem `finance.read` de rede, a página mostra “Esta área é do Financeiro de rede.” e não monta os componentes que consultam a fachada. Uma permissão apenas local não autoriza leitura ou ações.
- O mês anterior usa o fuso da unidade ativa. O extrato apresenta o horário no fuso da unidade do fato quando ela está na sessão. Datas e meses são brasileiros; valores usam a formatação financeira existente com `Intl`, preservando quatro casas do custo por dose e os sinais.
- A prévia explica mês ainda aberto, mês já fechado e ausência de linhas; saldo zero é identificado como sem geração de títulos. O botão só aparece com `closable` e permissão de fechamento de rede.
- Formulários usam React Hook Form através dos componentes compartilhados, os esquemas dos contratos e confirmação explícita do efeito. Vencimento anterior a hoje e motivos fora de 3–500 caracteres são recusados.
- A configuração envia apenas a chave ou apenas a taxa, sempre com a versão lida. Conflito de versão recarrega, informa a mudança e exige conferir os valores novamente. O cartão lê apenas com `finance.read` ou `admin.settings.manage` de rede, conforme o contrato da fachada.
- Estorno usa `RecordActions` do design system e exclusivamente `closing.can.reverse`; a API decide a combinação de permissão, autoria e situação dos títulos. Conflito recarrega também essa decisão.
- As rotas existentes dos detalhes de títulos são `/financeiro/titulos/[id]`; não há `/financeiro/receber/[id]` ou `/financeiro/pagar/[id]`. Os dois links usam a rota existente com rótulos distintos.
- Os contratos `PersonStamp` dos fechamentos contêm `name`, apesar da descrição do prompt. A interface não renderiza esse campo: “Quem fechou” mostra `Usuário <id>` ou `Sistema`. As fixtures deixam o nome da auditoria vazio. Teste garante que um nome recebido não apareça.
- Reutilizados os tokens do design system, cartões, selo, diálogos, formulários e tabela responsiva. Sem dourado como texto sobre branco. Foco visível, abas com setas, diálogo por teclado e retorno de foco cobertos em componente; esqueletos e transições novos respeitam redução de movimento.

## Pendências

- O scope guard padrão compara com o ancestral comum de `develop` e inclui 24 arquivos já commitados antes desta tarefa. `git diff --name-only develop...HEAD` confirma essa lista; o HEAD de entrada é `58993d6` (merge de integração T-0053/T-0055). A worktree estava limpa no início e nenhum desses 24 arquivos foi editado. A verificação com `--base HEAD` aprova os 15 arquivos locais, mas não substitui a revisão da base da branch pelo Claude. Não foi feita alteração de branch, merge, rebase ou commit.
- Executar o E2E e obter capturas desktop/celular em ambiente que permita abrir a porta 3200. Conferir visualmente contraste, quebra das tabelas e foco no navegador; os testes de DOM não substituem essa revisão.
- Sem pendência funcional conhecida nos fluxos cobertos. Nenhuma alteração de backend, contratos, fachada, dependências ou segurança.

## Solicitações ao Claude

- Rodar `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` fora da restrição de abertura de portas e concluir a conferência visual/capturas antes do aceite final.
- Conferir a base usada pelo scope guard na revisão: a comparação padrão com `develop` inclui mudanças herdadas de T-0053/T-0055. As mudanças locais da T-0056 passaram com `--base HEAD`.
- Nenhuma solicitação de dependência ou ampliação de escopo.
