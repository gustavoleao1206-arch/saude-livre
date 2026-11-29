# T-0028 — Relatório de entrega do Codex

> As seções 1 a 10 preservam o registro da rodada 1. O estado atualizado das correções e validações está na seção **Rodada 2**, ao fim deste relatório.

## 1. Resumo do que foi entregue

Implementadas as cinco telas do M07a: agenda diária/semanal, novo agendamento, detalhe, pendências e grade da unidade. Páginas protegidas mantêm `requireSession()` e `SessionSync`. Dados passam pelas fachadas existentes; nenhuma fachada foi alterada.

A agenda usa o fuso da unidade, mostra doses/reservas, confirmação, encaixe e ações conforme permissão/situação. A criação permite doses compradas e vacinas a vender, com preços, até dez doses, disponibilidade, encaixe e avisos. O detalhe contém mensagens simuladas, contatos, rastros de remarcação, chegada/falta/cancelamento e criação de venda pelo M05, com escolha do responsável pagador para menor. Pendências têm contagens por motivo, contato por listas fechadas e oposição ao WhatsApp. Grade tem validação dos períodos, prévia, exceções e recarga em conflito de versão.

Os dois cartões da agenda no painel consultam a API e exibem somente contagens, sem nomes/vacinas. O fluxo de aplicação identifica o lote reservado e mantém o motivo ao escolher outro. Incluídos rótulos de auditoria, mock isolado e 25 testes novos (12 de telas da agenda, 9 do mock, 2 do painel, 1 de auditoria e 1 da aplicação).

**O aceite integral ainda depende das integrações fora do escopo descritas nas seções 8 e 9**, principalmente a abertura da aplicação pelo direito de dose. Não foi possível verificar visualmente em navegador nesta sessão.

## 2. Arquivos criados/alterados (lista completa)

- `apps/web/src/app/(app)/agendamentos/[id]/page.tsx`
- `apps/web/src/app/(app)/agendamentos/grade/page.tsx`
- `apps/web/src/app/(app)/agendamentos/novo/page.tsx`
- `apps/web/src/app/(app)/agendamentos/page.tsx`
- `apps/web/src/app/(app)/agendamentos/pendencias/page.tsx`
- `apps/web/src/config/navigation.ts`
- `apps/web/src/features/admin/audit-changes.ts`
- `apps/web/src/features/applications/flow.tsx`
- `apps/web/src/features/appointments/actions.tsx`
- `apps/web/src/features/appointments/detail.tsx`
- `apps/web/src/features/appointments/follow-up.tsx`
- `apps/web/src/features/appointments/list.tsx`
- `apps/web/src/features/appointments/new.tsx`
- `apps/web/src/features/appointments/schedule.tsx`
- `apps/web/src/features/appointments/shared.tsx`
- `apps/web/src/features/appointments/slot-picker.tsx`
- `apps/web/src/features/dashboard/appointments.tsx`
- `apps/web/src/features/dashboard/dashboard.test.tsx`
- `apps/web/src/features/dashboard/dashboard.tsx`
- `apps/web/src/mocks/appointments/README.md`
- `apps/web/src/mocks/appointments/data.ts`
- `apps/web/tests/admin/appointments-audit.test.ts`
- `apps/web/tests/applications/screens.test.tsx`
- `apps/web/tests/appointments/mock.test.ts`
- `apps/web/tests/appointments/screens.test.tsx`
- `apps/web/tests/dashboard/appointments.test.tsx`
- `.ai/handoffs/T-0028-codex.md`

## 3. Componentes

| Componente | Caminho | Variantes/estados | Testes |
| --- | --- | --- | --- |
| AgendaPage / AppointmentSummary / AppointmentDoses | `apps/web/src/features/appointments/list.tsx` | Dia, semana, sem grade, vazio, chegou, leitura/gestão | Agenda, Aplicador, Recepção, fuso, navegação semanal e reserva |
| SlotPicker | `apps/web/src/features/appointments/slot-picker.tsx` | Vaga, lotado, encaixe, antecedência, fechado, estoque informativo, atualização das vagas | Criação, encaixe, exceção e remarcação |
| NewAppointmentPage | `apps/web/src/features/appointments/new.tsx` | Pessoa ativa, direito comprado, a vender, sugestões, resumo e sucesso | Doses compradas/a vender, permissão de leitura do cartão, avisos e instante enviado |
| AppointmentActions | `apps/web/src/features/appointments/actions.tsx` | Chegada, falta, remarcação, cancelamento e contato; diálogos acessíveis | Transições, mensagens detalhadas da API, motivo fechado, novo horário |
| AppointmentDetailPage | `apps/web/src/features/appointments/detail.tsx` | Histórico, mensagens, simulação, contatos, venda para adulto/responsável | Mensagens, contatos e venda com `intent: immediate` e beneficiário correto |
| AppointmentFollowUpPage | `apps/web/src/features/appointments/follow-up.tsx` | Canal simulado, filtro e contagens, oposição, sem pendência | Filtro, diálogo sem texto livre, oposição persistida |
| AppointmentSchedulePage | `apps/web/src/features/appointments/schedule.tsx` | Sem acesso, criação/edição, prévia, períodos inválidos, conflito e exceções | Períodos, prévia, exceção afetando horários, remoção e conflito |
| DashboardAppointments | `apps/web/src/features/dashboard/appointments.tsx` | Hoje, amanhã a sete dias, sem permissão, carregando/erro | Intervalos no fuso da unidade e ausência de dados de saúde |
| ApplicationFlow (existente) | `apps/web/src/features/applications/flow.tsx` | Lote reservado, outro lote | Selo, ordem recebida da API e motivo obrigatório |

## 4. Decisões de design e justificativas

- Componentes e tokens do design system existente: navy, superfícies neutras, selos com contraste; nenhum texto dourado sobre branco.
- Semana em sete seções verticais, evitando sete colunas estreitas e rolagem horizontal em tablet. Botões quebram linha; campos usam grades de até duas colunas e horários até três.
- Calendário nativo de data, limitado ao dia atual e à antecedência máxima da grade. A escolha de horário usa o `startsAt` exato da disponibilidade, sem converter pelo fuso do navegador.
- Diálogos reutilizam o componente existente com foco contido e restauração. Rótulos, `aria-pressed`, `role=status`/`aria-live` e `role=alert` anunciam estados e erros. O resultado da criação recebe foco. Ações dependentes do relógio atualizam a cada 30 segundos.
- Contato tem apenas canal e resultado, sem texto livre. Oposição fica explícita. Mensagem simulada sempre recebe “Simulação — nada foi enviado”.
- A lista completa de pendências é carregada uma vez por atualização e filtrada no cliente para manter as contagens de todos os motivos estáveis.
- “Agendamentos de hoje” e “Próximos agendamentos” contam situações ativas (`scheduled`, `confirmed`, `arrived`), sem expor nomes ou vacinas no painel.
- Erros usam o catálogo e o detalhe da API. A grade associa erros aos campos e recarrega após conflito. O seletor permite atualizar vagas para resolver concorrência de horário.
- Mock usa dados sintéticos em memória, separa tenants, valida permissões/unidade, entradas por esquema, reservas FEFO válidas na data, exclusividade de direito e transições. Remarcação recusada restaura a reserva/vaga anterior.

## 5. Validações executadas

| Comando | Resultado final | Nº de testes |
| --- | --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, saída 0 | — |
| `pnpm --filter @sl/web typecheck` | Aprovado, saída 0 | — |
| `pnpm --filter @sl/web test` | Aprovado: 99 arquivos, 1.892 testes | 1.892 |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado, saída 0 | — |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Bloqueado pelo sandbox antes dos testes: `listen EPERM: operation not permitted 0.0.0.0:3200`; saída 1 | Nenhum executado |
| `git diff --check` | Aprovado | — |
| `node scripts/scope-guard.mjs --base HEAD --branch feature/codex-T-0028` | Aprovado, 27 arquivos no escopo (incluindo este relatório) | — |

Resumos das saídas finais:

```text
$ eslint .
[saída 0]

$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
[saída 0]

Test Files  99 passed (99)
     Tests  1892 passed (1892)
  Duration  18.31s

Checking formatting...
All matched files use Prettier code style!

[WebServer] Error: listen EPERM: operation not permitted 0.0.0.0:3200
Error: Process from config.webServer was not able to start. Exit code: 1
```

O aviso informativo de `vite-tsconfig-paths` já existe no projeto. Não foram alteradas dependências nem configurações.

## 6. Capturas de tela

Não produzidas: o sandbox bloqueou o servidor local. O layout foi preparado para 768 px, mas não se declara inspeção visual, medição de overflow ou auditoria automatizada de contraste/axe destas telas. A conferência em navegador fica pendente para o ambiente do Claude.

## 7. Desvios do escopo

Nenhum arquivo fora do escopo foi alterado. Sem commits, sem dependências novas, sem serviços externos. Nenhum E2E foi criado ou editado. Não houve trabalho em domicílio/M07b, contratos, backend, autenticação ou segurança.

## 8. Limitações e pendências conhecidas

1. **Link “Aplicar”: integração ainda incompleta na fila existente.** A agenda passa `/aplicacoes?entitlementId=<id>`. Porém, `features/applications/queue.tsx` nesta base não lê esse parâmetro, usa seleção interna e consulta exclusivamente `status: pending`. Logo, o link abre a tela de aplicações, mas ainda não inicia a dose agendada/reservada. Esse arquivo e a página de aplicações estão fora do escopo da T-0028; não foram alterados.
2. **Sugestão por vacina sem `stock.read`: dados de associação insuficientes.** `applications.record` devolve `dueFrom` por `group`, enquanto preços e direitos não trazem `cardGroup`. Com `stock.read`, a tela obtém a associação por `catalog.getVaccine`; também aproveita a associação de aplicações já presentes no cartão. Sem essa permissão/associação, mostra as sugestões pelas linhas do cartão em uma seção própria, sem associar uma data por adivinhação à vacina selecionada. Sem `applications.read`, não consulta nem mostra sugestões.
3. **Mocks existentes de papéis e E2E:** `mocks/session.ts` ainda não inclui os novos códigos `appointments.manage/settings` nos perfis Recepção/Gerente. Os novos testes acrescentam explicitamente a permissão necessária à sessão de Recepção. A atualização dos mocks globais/API fictícia é do Claude e está fora do escopo.
4. O mock de agenda é isolado e não altera os stores existentes de vendas/aplicações. Testa a criação da venda e o encaminhamento, mas a incorporação do direito após confirmar a venda e o consumo pela aplicação precisam da API fictícia/real integrada. O processador de fila exportado simula apenas confirmações da véspera; não representa todos os jobs/webhooks de produção.
5. E2E, inspeção em 768 px e verificação visual por teclado/axe devem ser executados em ambiente que permita abrir a porta local.

## 9. Solicitações ao Claude

- Integrar o parâmetro `entitlementId` na fila de aplicação e permitir resolver o direito `scheduled/reserved`, além de `pending`. O teste de tela já confere o link produzido pela agenda; falta a parte consumidora fora do escopo.
- Disponibilizar `cardGroup` na leitura de preços/direitos, ou uma associação acessível com a permissão apropriada, para completar a sugestão por vacina quando há `applications.read` e não há `stock.read`. Não ampliar permissões clínicas/comerciais apenas para viabilizar a interface.
- Atualizar os perfis globais de mocks e conectar `createAppointmentsMock` à API fictícia dos E2E. O README do mock documenta as funções de controle e o relógio injetável.
- Executar E2E e revisão visual em 768 px, incluindo teclado, horários em outro fuso, chegada → venda confirmada → direito no agendamento → aplicação no lote reservado.

Nenhuma dependência nova solicitada.

## 10. Riscos percebidos

- As duas integrações dos itens 1 e 2 da seção 8 precisam ser resolvidas para considerar todos os critérios de aceite cumpridos.
- Restrições de botões são somente UX; a API continua responsável pela autorização, concorrência e transições. O front preserva as versões e exibe os conflitos.
- Nomes, dados de doses e contatos ficam no estado das telas; nenhum dado pessoal é gravado em console, armazenamento local ou campos livres de contato. O link de aplicação transmite somente o identificador do direito, conforme solicitado.
- A busca de direitos percorre as páginas para oferecer todas as doses pendentes; cadastros com volume excepcional podem demandar paginação visível no futuro.
- Sem inspeção real do navegador nesta sessão, não se declara que os critérios visuais/assistivos foram homologados.


## Rodada 2

Correções realizadas na mesma worktree e branch `feature/codex-T-0028-telas-agenda`, sem commits, rede ou dependências novas.

### O que mudou

- A fila da unidade ativa mostra **Reservadas → Agendadas → Pendentes**, com selo por linha, regiões nomeadas, carregamento/erro/vazio e paginação independentes (30 itens por página). Cada consulta envia um único `status`. A busca por nome filtra os itens carregados dos três grupos. A descrição agora diz “Doses em aberto”.
- A página do servidor aguarda `searchParams` e repassa somente o identificador textual, mantendo `requireSession()` e `SessionSync`. O cliente valida UUID e ignora valores inválidos. A busca do direito percorre reservadas, agendadas e pendentes, até dez páginas de cem por grupo, e abre o fluxo existente quando encontra. Quando não encontra, anuncia “Esta dose não está mais em aberto nesta unidade.” com `role="status"`, acima da fila.
- Cancelar/fechar ou concluir o fluxo chama `router.replace("/aplicacoes")`. O estado local também impede a reabertura enquanto a navegação termina. Nenhum nome, CPF ou vacina é enviado na URL.
- O mock aceita `pending`, `scheduled` e `reserved`. A massa inclui Clara Reserva Exemplo e Dora Agenda Exemplo, além das duas pessoas sintéticas anteriores. A reserva associa direito e lote: somente as opções daquela dose recebem `reserved: true` e uma dose adicional disponível, priorizadas antes do FEFO. Na aplicação, a reserva é consumida ou devolvida ao saldo livre se outro lote for escolhido; a troca exige motivo e o direito passa a `applied`. As mutações acontecem após as guardas.
- Gerente recebeu `appointments.manage/settings`; Recepção recebeu `appointments.manage`; Aplicador manteve apenas `appointments.read` para agenda. Removida a injeção redundante no teste da chegada da Recepção. A Recepção continua sem `applications.read` e sem sugestão da próxima dose.
- Acrescentados **18 testes**: 12 de fila/fluxo, 3 do mock de aplicações e 3 dos perfis. Cobrem grupos/selos, busca nos três grupos, paginação independente, links para cada status, segunda página, limite de dez páginas por grupo, direito aplicado/de outra unidade, UUID inválido, limpeza da URL ao cancelar/concluir, aplicação reservada no lote original ou em outro com motivo, reserva sem saldo livre e consumo do direito agendado. O teste anterior do selo reservado agora usa uma reserva real do mock.

### Arquivos desta rodada

1. `apps/web/src/app/(app)/aplicacoes/page.tsx`
2. `apps/web/src/features/applications/queue.tsx`
3. `apps/web/src/mocks/applications/data.ts`
4. `apps/web/src/mocks/applications/store.ts`
5. `apps/web/src/mocks/session.ts`
6. `apps/web/src/mocks/mocks.test.ts`
7. `apps/web/tests/applications/data.test.ts`
8. `apps/web/tests/applications/screens.test.tsx`
9. `apps/web/tests/appointments/screens.test.tsx`
10. `.ai/handoffs/T-0028-codex.md`

### Validações e saídas

| Comando | Resultado | Números |
| --- | --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, saída 0 | Sem erros |
| `pnpm --filter @sl/web typecheck` | Aprovado, saída 0 | Tipos de rota gerados; TypeScript sem erros |
| `pnpm --filter @sl/web test` | Aprovado, saída 0 | **99 arquivos, 1.910 testes**, 18,30 s; +18 testes sobre a rodada 1 |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado, saída 0 | Todos os arquivos correspondentes formatados |
| `node scripts/scope-guard.mjs --branch feature/codex-T-0028-telas-agenda` | Aprovado, saída 0 | **34 arquivos** da branch, incluindo rodada 1 e alterações locais, todos no escopo |
| `git diff --check` | Aprovado, saída 0 | Sem erros de whitespace |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Bloqueado pelo sandbox, saída 1 | **0 testes executados**; servidor não pôde abrir a porta 3200 |

```text
$ pnpm --filter @sl/web lint
$ eslint .
[saída 0]

$ pnpm --filter @sl/web typecheck
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
[saída 0]

$ pnpm --filter @sl/web test
$ vitest run
 Test Files  99 passed (99)
      Tests  1910 passed (1910)
   Duration  18.30s (tests 49%, environment 22%, import 18%, setup 7%, transform 4%)
[saída 0]

$ pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
Checking formatting...
All matched files use Prettier code style!
[saída 0]

$ node scripts/scope-guard.mjs --branch feature/codex-T-0028-telas-agenda
scope-guard: usando escopo específico de T-0028 (.ai/scope/T-0028.json).
scope-guard: 34 arquivo(s) verificados na branch feature/codex-T-0028-telas-agenda — todos no escopo de T-0028.
[saída 0]

$ WEB_PORT=3200 pnpm --filter @sl/web test:e2e
$ playwright test
[WebServer] Error: listen EPERM: operation not permitted 0.0.0.0:3200
Error: Process from config.webServer was not able to start. Exit code: 1
[saída 1; nenhum teste executado]
```

O aviso informativo existente de `vite-tsconfig-paths` continua presente; nenhuma configuração foi alterada.

### Situação das pendências anteriores

Resolvidos o consumo do link “Aplicar” e os perfis de sessão do mock, descritos nas seções 8 e 9 da rodada 1. As demais telas aprovadas da agenda permanecem como estavam. A sugestão sem `applications.read` permanece deliberadamente fora desta correção, conforme orientação da revisão.

A integração dos stores da agenda/vendas com a API fictícia e a execução de E2E/inspeção visual em 768 px continuam com o Claude. Não foram alterados fachadas, backend, contratos, permissões reais, E2E nem API fictícia. Não se declara homologação visual ou E2E nesta rodada.

## Rodada 3

Corrigida a trilha em `apps/web/src/features/appointments/shared.tsx`: a tela Agenda mostra **Início › Agenda**, com Início apontando para `/dashboard`; as demais telas mantêm **Agenda › <título>**. Isso elimina o item repetido e a chave duplicada. Acrescentado um teste em `apps/web/tests/appointments/screens.test.tsx` que verifica a ordem dos dois itens, o destino de Início, uma única ocorrência de Agenda e sua identificação como página atual. Apenas esses dois arquivos e este relatório foram alterados nesta rodada, sem commits, rede ou dependências novas.

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, saída 0 |
| `pnpm --filter @sl/web typecheck` | Aprovado, saída 0 |
| `pnpm --filter @sl/web test` | Aprovado, saída 0: 99 arquivos, **1.911 testes**, 18,57 s |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado, saída 0 |
| `node scripts/scope-guard.mjs --branch feature/codex-T-0028-telas-agenda` | Aprovado, saída 0: 34 arquivos da branch no escopo |
| `git diff --check` | Aprovado, saída 0 |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Bloqueado pelo sandbox, saída 1: `listen EPERM: operation not permitted 0.0.0.0:3200`; nenhum teste executado |

A revisão do Claude aprovou anteriormente as telas em navegador, conforme informado no pedido desta rodada. Não se declara nova aprovação de E2E nesta sessão. Sem solicitações ao Claude.
