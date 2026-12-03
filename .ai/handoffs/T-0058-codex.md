# T-0058 — A agenda no calendário (M07)

## Entrega

Alterações deixadas na worktree, sem commit, dependências novas ou acesso à rede. Trabalho iniciado em 02/12/2026 às 14h48 (America/Maceio), depois do horário mínimo. Foram lidos AGENTS.md, os dois escopos, a arquitetura M07, as fachadas e seus testes, contratos, telas atuais e documentação local de páginas e search params do Next.js 16.

- Agenda: seletor **Visão**, com **Lista**, **Semana** e **Mês**, usando links e `?visao=semana|mes`. A lista mantém seus detalhes e ações atuais.
- Mês: `monthGrid` e `dayCount`, consulta exclusiva à fachada de contagens, meses anterior/próximo, indicação textual de hoje, dias de outros meses em superfície esmaecida e clique abrindo a semana correspondente. Tab, Enter, setas, Home e End nos dias; lista vertical em telas estreitas.
- Semana: domingo a sábado, consulta de sete dias à fachada habitual, horários, nomes, situações e links de detalhe. Navegação semanal e lista por dia em telas estreitas.
- Dashboard: cartão **Agenda do mês**, somente contagens, e **Abrir a agenda**, condicionado a `appointments.read` na unidade ativa. Em `dashboard.tsx`, somente importação e inserção do cartão.
- Perfil: seção **Calendários**, com metadados dos links, situação por `feedState`, aviso **Vence em breve**, seleção da unidade, confirmação LGPD, criação, renovação e revogação.
- Endereço de assinatura: apenas no estado temporário do diálogo, sem href, storage, logs ou parâmetros de navegação. Painel com **Copiar**, instruções Google/Apple e aviso de exibição única. Fechamento e troca de unidade/permissões desmontam o painel; respostas tardias após desmontagem são descartadas.
- Administração: `/agendamentos/calendarios-assinados`, `requireSession`, guarda visual por `admin.users.manage`, tabela dos links da rede e revogação por `networkRevoke`. Link discreto na Agenda, sem alteração do menu principal.
- Estados de carregamento, vazio e erro com **Tentar de novo** nas novas telas.

## Decisões

- O mês compartilha o mesmo componente entre Agenda e Dashboard e nunca consulta a lista com nomes. A semana usa datas de calendário e o fuso da unidade; o cálculo de domingo considera que `weekdayOf` representa domingo por 7.
- Apenas visão e data de calendário entram na navegação. A escolha da visão é lida da URL, inclusive ao voltar/avançar no navegador. Navegar entre meses/semanas usa estado local.
- A chave de idempotência é criada ao abrir a confirmação de uma ação e permanece na ação para todas as tentativas desse pedido. Novo pedido tem nova chave. Trava síncrona evita envios duplicados; o diálogo não fecha durante uma mutação pendente.
- Confirmações usam o Dialog existente, com foco inicial em **Cancelar**, foco no endereço ao gerá-lo e retorno ao acionador ou título da seção ao fechar. São usados os tokens e a regra global de movimento reduzido existentes.
- O endereço não é guardado na listagem: após uma mutação, somente os metadados são recarregados. Erros das mutações recebem mensagem fixa para não reproduzir detalhes arbitrários que possam conter um segredo.

## Limitação do contrato / solicitações ao Claude

1. `SessionContext` contém `permissions` apenas para a unidade ativa e `networkPermissions` para a rede; `SessionUnit` não traz permissões individuais. Portanto, não é possível descobrir todas as unidades com `appointments.read` sem modificar contrato/fachada, proibidos nesta tarefa. A implementação oferece todas as unidades quando a permissão vem da rede e, nos outros casos, somente a unidade ativa com leitura. Há orientação para conferir outra unidade no seletor do sistema. Se a unidade ativa não tem leitura, mas outra tem uma concessão local desconhecida pela sessão, a seção fica oculta até trocar de unidade. Para completar esse caso, Claude precisa disponibilizar as permissões por unidade.
2. Atualizar o teste legado `apps/web/tests/appointments/screens.test.tsx`, caso “dia e semana no fuso da unidade; Aplicador sem ações e chegada em destaque”, linha 191. Ele procura um **botão** “Semana” (agora um link com URL) e espera 23–29/11/2026, de segunda a domingo. A T-0058 determina domingo a sábado (22–28/11/2026 nesse cenário). Esse arquivo está fora de `allowed`, então não foi alterado. Os testes novos verificam a navegação por URL e a semana de domingo a sábado.

## Verificações executadas

| Verificação | Resultado final |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, exit 0 |
| `pnpm --filter @sl/web typecheck` | Aprovado, exit 0 |
| `pnpm --filter @sl/web test` | 2.857 aprovados, 1 falha; 158 arquivos aprovados, 1 falha. Falha no teste legado descrito acima |
| `pnpm --filter @sl/web test tests/appointments/calendar tests/profile/calendars` | 20 testes aprovados, 2 arquivos, exit 0 |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado, exit 0 |
| `git diff --check` | Aprovado |
| `node scripts/scope-guard.mjs --base HEAD` | Aprovado: 14 arquivos locais, todos no escopo |
| `node scripts/scope-guard.mjs` (base padrão `develop`) | Reprovado por 49 arquivos de commits anteriores à T-0058; ver observação abaixo |

A worktree estava limpa no início e seu HEAD já era `7e9046b`, com integrações das T-0053, T-0054, T-0055 e T-0056 ainda à frente do `develop` local. Por isso o scope guard padrão inclui essas entregas anteriores. A verificação contra `HEAD` confere exclusivamente os 14 arquivos desta tarefa (incluindo o relatório) e passa. Nenhuma branch ou referência foi alterada. Claude deve usar a base integrada correta na revisão.

Cobertura nova: privacidade do mês/Dashboard mesmo com nomes disponíveis na fachada da lista; navegação mensal e semanal; clique no dia e no detalhe; permissões; estados carregando/erro/vazio; rótulos e teclado; confirmação LGPD; cópia e fechamento; ausência de persistência em Storage e History; renovação e revogação; validade próxima; chave reutilizada após falha nas quatro mutações; bloqueio de clique duplo; descarte de segredo após troca de unidade e de resposta tardia; foco dos diálogos; revogação administrativa.

## Fora desta entrega

- E2E não executado nem editado: a instrução específica da T-0058 reserva-o ao Claude. Não houve verificação visual em navegador; responsividade foi implementada com os estilos locais, e teclado/foco foram exercitados no Vitest.
- Fachadas, contratos, backend, menu, segurança, autenticação e dependências não foram modificados.
- Integração real com Google/Apple e acesso à rede não foram exercitados.
