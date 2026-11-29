# T-0051 — Revisão do Claude ("Alterar" e "Excluir", parte 3: os demais módulos)

**Parecer: aprovada na rodada 1** (29/11/2026). Na `feature/claude-financeiro-gerencial` entraram:
- as telas em `8d5a9e5`, squash do `wip` da `feature/codex-T-0051-alterar-excluir-modulos`;
- os E2E do Claude em `e1e2466`.

Com as partes 1 (T-0034) e 2 (T-0049), a frente 2 (decisão 34) está completa, menos o fiscal e os pacotes, que são de outras sessões.

## O que foi entregue

O componente único (`RecordActions` e `DeleteDialog`) nas telas do mapa 5.2 que faltavam:
- **Administração:** unidades e CNPJs, usuários, papéis e as sessões e dispositivos de Meu perfil.
- **Cadastros:** pacientes, com o vínculo do responsável e os consentimentos, o catálogo de vacinas, os fornecedores, as empresas e os contratos.
- **Compras e estoque:** compras e alçadas; no estoque, recebimentos, lotes (correção de validade e perda), bloqueios, a fila, inventários, recolhimentos, mínimos, transferências do M10 e a cadeia de frio.
- **Vendas e caixa:** vendas (rascunho, confirmada, faturada e os pedidos), aprovações, serviços e o caixa.
- **Agenda:** agendamentos e a grade.
- **Aplicações:** as aplicações e as doses de outro local.

Onde o "Excluir" já tinha formulário próprio, o item do menu abre esse formulário: o cancelamento com devolução, a perda, o pedido de estorno do recebimento, a liberação do bloqueio, o encerramento do recolhimento, o estorno da aplicação e a inativação do paciente.

## Revisão

- **Escopo:** verde, 62 arquivos.
- **Contratos, API e fachadas:** sem mudança.
- **Livros-razão:** no diff, as únicas operações que apagam são as que o mapa permite:
  - `deleteRole` (o papel criado pela rede, sem usuário);
  - `removeException` (a exceção da grade);
  - `sales.discard` (o rascunho da venda).
- No estoque, nas aplicações, no caixa e nas vendas, o "Excluir" chama os pedidos de estorno, as rejeições e os cancelamentos que já existiam, com motivo.
- **Fora, por falta da operação na fachada:** a alteração cadastral de Meu perfil.
- **E2E (`e2e/**` é do Claude):** ajustados pela tabela de rótulos do relatório do Codex.
  - Com mocks: `organization-receita`, `patients`, `patients-consents`, `stock`, `appointments`, `commerce`, `commerce-4b`, `finance-front-one`.
  - De ponta a ponta: `admin-real`, `fluxo-real`, `patients-real`, `supplies-real`, `commerce-real`, `finance-real`, `applications-real`.

## Testes executados pelo Claude

- **Web:** lint, tipos e 2.537 testes, todos passando.
- **E2E com mocks no build de produção:** 278 de 278, sendo 3 só na repetição. São o axe sob carga (`commerce-4b`, `patients-consents`) e a troca de perfil conhecida de `commerce.spec.ts:285`.
- **E2E de ponta a ponta** (API real em produção, banco próprio `sl_fin_e2e_test`, porta 3300): 68 de 68, sendo 1 só na repetição, a preparação de `multiunit-real.spec.ts:225`, fora desta tarefa.
  - Na primeira rodada, `applications-real.spec.ts:264` falhou: o primeiro "Ações:" do cartão de vacinas era o da dose de outro local.
  - O E2E passou a usar o menu da vacina aplicada.
- **Não executado:** HawkScan (sem `HAWK_API_KEY`).

## Incidente na execução

A primeira tentativa do `codex:task` foi disparada com `&` dentro do comando e não morreu quando o comando terminou. Uma segunda execução rodou ao mesmo tempo na mesma worktree, e o Codex parou ao ver as alterações da outra.

O Claude fez quatro coisas:
- encerrou só o processo da T-0051, sem tocar no da T-0050 da sessão da NFS-e;
- descartou a mistura das duas rodadas, que não tinha relatório nem testes;
- guardou os logs no scratchpad da sessão;
- rodou uma execução limpa.

O número T-0050 tinha sido usado pela sessão da NFS-e minutos antes, e esta tarefa foi renumerada para T-0051.
