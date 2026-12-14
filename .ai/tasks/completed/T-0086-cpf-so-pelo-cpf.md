---
id: T-0086
titulo: Consulta do CPF só pelo CPF, preenchendo o nome e a data de nascimento
responsavel: codex
branch: feature/codex-T-0086-cpf-so-pelo-cpf
worktree: ../codex-T-0086
base: feature/claude-cpf-assertiva (contratos 0.56.0, ADR-0046)
prompt: .ai/prompts/codex/T-0086-cpf-so-pelo-cpf.md
contrato: 0.56.0 (`PatientCpfLookupRequest` com `birthDate` opcional; `PatientCpfLookupResult` com `birthDate`)
depende_de: []
criada_em: 2026-12-14
---

# T-0086 — Consulta do CPF só pelo CPF, preenchendo o nome e a data de nascimento

## Objetivo

Decisão do proprietário em 14/12/2026, ao contratar a Assertiva no lugar do Serpro (ADR-0046): "Na tela, buscar só
pelo CPF. O nome e a data de nascimento vêm preenchidos, e a data continua obrigatória para salvar."

Na seção "Comece pelo CPF" do cadastro novo (`CpfLookupSection`), o botão "Buscar dados do CPF" passa a funcionar
só com o CPF válido. A consulta preenche o nome civil e a data de nascimento; a pessoa confere e pode corrigir. Se ela
já digitou um nome ou uma data diferente, a tela mostra os dois valores e deixa escolher.

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0086.json`.

## Critérios de aceite (resumo)

- O botão funciona só com o CPF válido; a consulta envia só `{ cpf }`.
- O nome civil e a data de nascimento são preenchidos quando estão vazios (ou iguais); a pessoa pode corrigir.
- Nome ou data já digitados e diferentes: um diálogo mostra o digitado e o da consulta, e a pessoa escolhe.
- Mudar a data depois da consulta não apaga o resultado; mudar o CPF apaga, como hoje.
- CPF não encontrado e consulta fora do ar com mensagens próprias; o cadastro segue à mão.
- A data continua obrigatória para salvar onde já era (paciente e responsável).
- A página de cadastro e o cadastro embutido na agenda (T-0080) funcionam igual, também a 375 px.

## Histórico
- 2026-12-14 — criada (pending)
- 2026-12-14 — em andamento (in-progress), worktree ../codex-T-0086
- 2026-12-14 — aprovada pelo Claude, com dois ajustes do revisor (revisão em `.ai/reports/T-0086-review.md`), e integrada em `feature/claude-cpf-assertiva` (467dd2be)
