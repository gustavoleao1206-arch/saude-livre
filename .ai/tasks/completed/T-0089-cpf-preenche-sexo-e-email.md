---
id: T-0089
titulo: A consulta de CPF preenche também o sexo e o e-mail
responsavel: codex
branch: feature/codex-T-0089-cpf-sexo-email
worktree: ../codex-T-0089
base: feature/claude-cpf-assertiva (contratos 0.59.0, ADR-0048)
prompt: .ai/prompts/codex/T-0089-cpf-preenche-sexo-e-email.md
contrato: 0.59.0 (`PatientCpfLookupResult` com `sex` e `email`)
depende_de: [T-0088]
criada_em: 2026-12-15
---

# T-0089 — A consulta de CPF preenche também o sexo e o e-mail

## Objetivo

Pedido do proprietário em 15/12/2026 (ADR-0048): "Falta incluir o sexo e o e-mail atualizado".

Na seção "Comece pelo CPF" do cadastro novo (`CpfLookupSection`), a consulta passa a preencher também "Sexo" e
"E-mail", com as mesmas regras da T-0088: campo vazio é preenchido; o que a pessoa já digitou e for diferente vai para a
escolha dela, no diálogo que já existe.

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0089.json`.

## Critérios de aceite (resumo)

- A consulta preenche também o sexo e o e-mail.
- Campo vazio é preenchido; e-mail igual (sem diferença de maiúsculas e espaços) fica como foi digitado; diferente vai
  para o diálogo, inclusive o sexo "Não informado" já escolhido.
- O sexo vale para todas as idades; menor de idade não recebe o e-mail (nem os telefones, como hoje).
- A ajuda e as mensagens citam o sexo e o e-mail.
- A página de cadastro e o cadastro embutido na agenda (T-0080) funcionam igual, também a 375 px.

## Histórico
- 2026-12-15 — criada (pending)
- 2026-12-15 — em andamento (in-progress), worktree ../codex-T-0089
- 2026-12-15 — aprovada pelo Claude, sem ajustes (revisão em `.ai/reports/T-0089-review.md`), e integrada em `feature/claude-cpf-assertiva` (2482e4ed)
