# T-0080 — Parecer da revisão (Claude)

**Tarefa:** cadastrar a pessoa sem sair do agendamento.
**Branch:** `feature/codex-T-0080-cadastro-no-agendamento`, commit 2b21ff0e.
**Base:** `feature/claude-agenda-cadastro`.
**Resultado:** aprovada na primeira rodada, com um ajuste feito na revisão.

## O pedido

O proprietário mandou, em 09/12/2026, a captura de "Novo agendamento" › "1. Pessoa" com o pedido: "Nesta tela crie
um botao onde o atendente nao precisa sair da tela para cadastrar o paciente".

## O que entrou

- **`patient-picker.tsx`:**
  - o botão "Cadastrar nova pessoa" aparece só com `patients.write`;
  - o formulário abre na própria seção, com o título `h3` "Cadastro novo" focado;
  - o nome digitado na busca entra no cadastro se tiver 3 letras ou mais e nenhum dígito;
  - ao salvar, a pessoa já fica escolhida e um `role="status"` avisa;
  - "Cancelar" volta à busca com o termo e devolve o foco ao botão;
  - o cadastro achado na duplicidade é carregado: o ativo é escolhido; o inativo mostra um alerta; o erro tem "Tentar
    novamente".
- **`form.tsx`:**
  - a prop opcional `embedded` só vale na criação;
  - o papel fica sempre "Paciente", e o seletor some;
  - os títulos descem a `h3`;
  - ao salvar, chama `onCreated` no lugar do `router.push`;
  - "Cancelar" vira botão.
  - A página "Pacientes › Novo cadastro" não muda.
- **`shared.tsx`:** `DuplicateDialog.onUsePerson` troca o link "Abrir" por "Agendar para esta pessoa", só no uso
  embutido. Os candidatos de responsável não mudam.
- **Testes de tela:**
  - 15 novos na agenda: permissão, busca vazia, foco, nome com dígitos, cadastro seguido de agendamento, cancelar,
    duplicidade provável e exata, inativo, erro, "+ Encaixe" e o diálogo sobre o encaixe;
  - 1 de regressão na página de Pacientes.

## Revisão

- **Escopo:** o scope guard (`--base feature/claude-agenda-cadastro`) acusou 6 arquivos, todos permitidos.
- **Segurança e LGPD:**
  - o cadastro usa a mesma fachada e o mesmo contrato da página (`POST /patients`, `patients.write`, com
    `Idempotency-Key`);
  - nenhum dado de pessoa em URL, `console` ou storage: o termo e o formulário ficam no estado do componente;
  - o botão segue a permissão, e a API recusa quem não a tem.
- **Regras de cadastro:** não há formulário resumido. A validação, a consulta do CPF e do CEP, a duplicidade e o
  responsável do menor são os mesmos da página.
- **Acessibilidade:**
  - os títulos seguem a ordem;
  - o foco vai ao título e volta ao botão;
  - as mensagens usam `status` e `alert`;
  - os botões quebram linha a 375 px.
- **Ajuste da revisão:**
  - `cpf-lookup.tsx` estava fora do escopo do Codex, e ele pediu a mudança no relatório;
  - "Comece pelo CPF" ganhou `headingLevel` (padrão `h2`) e recebe `h3` no cadastro embutido;
  - o teste da agenda passou a conferir esse título.

## Testes

- `pnpm --filter @sl/web lint`, `typecheck` e `test` na worktree do Codex, depois do ajuste: 190 arquivos e 3.325
  testes passaram.
- Prettier: sem diferença.
- **E2E:**
  - com mocks, `appointments.spec.ts`: o formulário embutido abre sem navegar, passa no axe e cabe em 375 px;
  - de ponta a ponta, `appointments-real.spec.ts`:
    - o CPF que já existe oferece "Agendar para esta pessoa", que escolhe a pessoa sem sair da tela;
    - a pessoa nova é cadastrada na tela, com `isPatient: true`, fica escolhida e é agendada com o `patientId` dela;
    - o URL não muda;
    - o formulário cabe em 375 px;
    - nenhum nome nem CPF vai para a URL.
  - Resultado: com mocks (agenda e pacientes), 25 passaram; de ponta a ponta (`sl_integ_test`), 95 passaram e 4 foram
    pulados (os de sempre).
