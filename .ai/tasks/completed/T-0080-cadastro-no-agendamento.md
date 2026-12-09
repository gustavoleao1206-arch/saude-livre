---
id: T-0080
titulo: Cadastrar a pessoa sem sair do agendamento
responsavel: codex
branch: feature/codex-T-0080-cadastro-no-agendamento
worktree: ../codex-T-0080
base: feature/claude-agenda-cadastro (sem contrato novo; a API e a fachada de pacientes já cadastram)
prompt: .ai/prompts/codex/T-0080-cadastro-no-agendamento.md
contrato: nenhum novo (POST /patients, `patients.write`, já existente)
depende_de: [T-0077]
criada_em: 2026-12-09
concluida_em: 2026-12-09 (aprovada na primeira rodada; parecer em .ai/reports/T-0080-review.md)
---

# T-0080 — Cadastrar a pessoa sem sair do agendamento

## Objetivo

Pedido do proprietário em 09/12/2026, com a captura de "Novo agendamento" › "1. Pessoa": "Nesta tela crie um botao
onde o atendente nao precisa sair da tela para cadastrar o paciente".

Hoje, quando a busca não acha a pessoa, o atendente precisa sair da agenda, cadastrar em "Pacientes" e voltar. A
seção "1. Pessoa" (`patient-picker.tsx`, usada em "Novo agendamento" e no "+ Encaixe") ganha o botão "Cadastrar
nova pessoa". Ele abre o mesmo formulário de "Pacientes › Novo cadastro" ali mesmo. Ao salvar, a pessoa nova já fica
escolhida e o agendamento continua.

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0080.json`.

## Critérios de aceite (resumo)

- O botão só aparece para quem tem `patients.write` (Recepção, Gerente e administrador).
- O formulário abre dentro da seção, sem navegar, com o nome digitado na busca já preenchido.
- O formulário é o mesmo da página de cadastro: mesmas validações, consulta do CPF, CEP, conferência de duplicidade
  e responsável legal do menor.
- Ao salvar, a pessoa fica escolhida e aparece "2. Qual vacina?". "Cancelar" volta à busca, sem perder o termo.
- A duplicidade oferece usar o cadastro existente no agendamento, sem sair da tela.
- A página "Pacientes › Novo cadastro" continua igual.
- Funciona em "Novo agendamento" e no "+ Encaixe", também a 375 px, sem rolagem lateral.

## Histórico

- 09/12/2026: criada pelo Claude na `feature/claude-agenda-cadastro`.
- 09/12/2026: entregue pelo Codex e aprovada pelo Claude na primeira rodada (commit 2b21ff0e), com o título da
  consulta do CPF ajustado na revisão.
