# T-0071 — Faltas e ocupação à vista (A5)

## O que mudou

- Pendências: etiqueta e filtro de falta com contagens estáveis; “Faltou ontem, às HH:MM” no fuso da unidade ou data completa; novo texto da lista vazia; nota discreta de faltas em todos os itens; último contato com o rótulo do contrato.
- Ações de `no_show`: “Agendar de novo” com o parâmetro `patientId` existente, apenas com gestão; contato disponível com os quatro resultados de `NO_SHOW_CONTACT_OUTCOMES`; nenhuma ação de alterar/cancelar/chegada/falta ou aviso de bloqueio. Os nomes acessíveis das ações da lista incluem pessoa, data e hora.
- Novo agendamento: consulta independente de `attendance`, iniciada com as próximas doses após selecionar a pessoa. Nota neutra com `role="note"`, logo abaixo do bloco da pessoa; zero faltas ou falha de leitura não produzem nota nem erro. A troca de pessoa desmonta o formulário anterior e descarta a nota.
- Detalhe: histórico com `contactOutcomeLabel`, exibindo “Não quer remarcar” para `cancelled` em falta; ações compartilhadas compatíveis com esse estado.
- Painel: terceiro cartão com ocupação e confirmação de hoje até +6 no fuso da unidade, números em pt-BR, travessão para taxa nula, aviso sem grade e link condicionado a `appointments.settings`. Carregamento, erro e recarga seguem os cartões existentes; acesso exige `appointments.read`.
- Testes em `tests/appointments/screens.test.tsx` e `tests/dashboard/appointments.test.tsx`: datas, fuso, filtro/contagens, ações/permissões, quatro resultados, resolução e permanência na lista, notas e troca de pessoa, criação após 403, histórico, taxas fracionadas e acima de 100%, confirmação nula, grade/permissões e recuperação de erro.

## Decisões

- Reutilizados exclusivamente os textos, enumerações e cálculos entregues pelo contrato 0.46.0 e pela fachada. Sem recalcular taxas ou regras de resolução no frontend.
- Consulta de faltas separada da consulta de próximas doses: indisponibilidade da informação não afeta as doses nem o envio do formulário. Nenhuma contagem adicionada a mensagem, calendário, URL ou armazenamento do navegador.
- Faltas dos testes criadas com o relógio controlado e `create`/`noShow` do mock. Contatos registrados por `registerContact`; nenhum arquivo de mock ou fachada alterado.
- Mantidos tons neutros, textos explícitos, quebra de linha e limites de largura. A verificação visual real em 375 px permanece pendente, pois o servidor E2E não iniciou no sandbox.
- Alterações restritas aos cinco arquivos de tela, dois arquivos de teste e este relatório. Sem commits, dependências novas ou acesso externo à rede.

## Comandos e resultados

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/web exec vitest run tests/appointments/screens.test.tsx tests/dashboard/appointments.test.tsx` | Aprovado: 2 arquivos, 46 testes. |
| `pnpm --filter @sl/web lint` | Aprovado, código 0. |
| `pnpm --filter @sl/web typecheck` | Aprovado, código 0; tipos de rotas gerados e TypeScript concluído. |
| `pnpm --filter @sl/web test` | **Falhou:** 179 arquivos aprovados e 1 com falha; 3.178 testes aprovados e 4 falhas. Motivo detalhado abaixo. |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado: todos os arquivos verificados seguem o estilo. |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | **Não executou os testes:** servidor bloqueado com `listen EPERM: operation not permitted 0.0.0.0:3200`; código 1. |
| `git diff --check` | Aprovado. |

A suíte completa também emitiu avisos existentes do ambiente sobre `HTMLCanvasElement.getContext()` sem o pacote canvas e sobre a resolução de caminhos do Vite. Nenhuma dependência/configuração foi alterada.

## Solicitações ao Claude

1. **Atualizar o substituto de dados de `apps/web/src/features/dashboard/dashboard.test.tsx:9`.** Esse arquivo está fora dos caminhos permitidos por `.ai/scope/T-0071.json` e não foi alterado. Seus quatro testes falham com `TypeError: api.occupancy is not a function`, pois o `vi.mock` devolve somente `list`. O novo cartão consulta a função que já existe na fachada real. Sugestão concreta: substituir esse `vi.mock` pelo mock completo já disponível:

   ```tsx
   vi.mock("@/features/appointments/data", async () => {
     const { createAppointmentsMock, makeAppointmentsStore } = await import("@/mocks/appointments/data");
     return {
       createAppointmentsData: (session: SessionContext) =>
         createAppointmentsMock(session, makeAppointmentsStore(session)),
     };
   });
   ```

   Depois, executar novamente a suíte completa. Não foi introduzido fallback no código de produção para encobrir a ausência do método nesse substituto de teste.
2. **E2E:** executar fora do sandbox e ampliar os cenários da A5 nos arquivos sob responsabilidade do Claude; os E2E não foram editados.
3. **Revisão visual e acessibilidade:** verificar a composição dos três cartões, notas e ações em 375 px sem corte/rolagem horizontal, navegação por teclado, foco e contraste nos temas disponíveis. Não declaro aprovação visual ou E2E.

Não foram identificadas lacunas no contrato, na fachada ou no mock de agendamentos.
