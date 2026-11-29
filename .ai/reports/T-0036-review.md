# T-0036 — Revisão do Claude (telas do M09 completo)

**Parecer: aprovada na rodada 2** (28/11/2026). Commit de aprovação `fe291f4` na `feature/codex-T-0036-telas-pacotes-completo`; merge `31a268d` na `feature/claude-m09-pacotes`.

## O que foi entregue

Telas do pedido do proprietário de 28/11/2026, sobre a API das C-25 a C-27 (contratos 0.19.0 a 0.19.4):
- **Modelo do pacote:**
  - as condições da versão (prazo de uso e unidades autorizadas) e o histórico das versões com elas;
  - duplicar;
  - o resumo comercial na unidade: avulso × doses, a soma, o preço e o desconto em reais e %.
- **Ficha da pessoa:**
  - a aba **Meus pacotes**: o topo de cada pacote (contratadas, aplicadas, disponíveis, próximo retorno, pago, a receber e o prazo) e uma linha por dose, com a aplicação completa;
  - as ações por perfil;
  - o **extrato** para impressão (`/pacotes/extrato/[id]`), sem CPF.
- **Agenda e sala de vacina:**
  - o selo **Coberto pelo pacote**;
  - a dose vencida e a de unidade não autorizada recusadas com a mensagem certa;
  - o aviso da dose vendida em outra unidade;
  - a dose escolhida já entra no agendamento novo.
- **Aplicação:** o estorno com **produto descartado** (motivo da perda obrigatório), a **origem** (pacote ou avulsa) e o **envio oficial** com `officialRecordLabel` e o reprocessar só no erro.
- **Estoque:** "Pessoas vacinadas com este lote", com o aviso da auditoria.
- **Relatórios** (`/pacotes/relatorios`) e **demanda para compras** (`/pacotes/demanda`), só com números e o link para a lista do CRM.

## Rodada 1 (`f65edfe`)

- **Conferido pelo Claude:**
  - escopo verde (39 arquivos);
  - lint, tipos e prettier;
  - 2.054 testes de componente.
- **Segurança e LGPD:**
  - nenhum CPF nas telas novas;
  - nada em `localStorage`/`console`;
  - a situação do envio sempre por `officialRecordLabel`;
  - as leituras auditadas (extrato e lote) só quando a pessoa abre a aba ou o diálogo.
- **Achados (rodada 2):**
  1. **Agenda:** o selo lia as doses da pessoa por atendimento (40 atendimentos, 40 leituras) e não aparecia para quem só lê a agenda. Correção na API: `AppointmentItem.package` (contratos 0.19.4, `ca18883`). Na tela, o selo vem do item.
  2. **Sala de vacina:** a tela chamava a leitura auditada da ficha inteira só para achar o nome da unidade da venda. Agora usa o nome da sessão ou "outra unidade".
  3. **Mock da agenda:** passou a preencher o pacote da dose, lendo o estado de vendas.

## Rodada 2 (`fe291f4`)

- Os três pontos resolvidos: o selo agora não faz leitura nenhuma e aparece com `appointments.read`, e a sala de vacina não usa mais a leitura auditada.
- **Conferido:** escopo verde (9 arquivos), lint, tipos, prettier e 2.062 testes.

## Integração (Claude)

- **API fictícia dos E2E:** as rotas `package-reports/summary` e `/demand`, `patients/:id/packages`, `vaccine-packages/:id/pricing` e `/duplicate`.
- **Spec novo** `e2e/packages-complete.spec.ts`, **7 de 7**:
  - o detalhe com o resumo comercial, os relatórios, a demanda e a aba "Meus pacotes", com axe e sem rolagem horizontal em 375, 768 e 1440 px, nos temas claro e escuro;
  - o duplicar.
- **Fora do E2E com mocks:** as telas da aplicação (estorno, envio e pessoas por lote) não passam pela API fictícia. Elas ficam nos testes de componente e no E2E de ponta a ponta.

## Pendências registradas pelo Codex

- O mock de vendas (`mocks/commerce`, da sessão do financeiro) ainda devolve `usableUntil: null` na lista de doses. Os leitores novos calculam o prazo pela versão vendida. Fica para quando aquela sessão liberar o arquivo.
