---
id: T-0088
titulo: A consulta de CPF preenche também a mãe, os telefones e o endereço
responsavel: codex
branch: feature/codex-T-0088-cpf-preenche-contatos
worktree: ../codex-T-0088
base: feature/claude-cpf-assertiva (contratos 0.58.0, ADR-0047)
prompt: .ai/prompts/codex/T-0088-cpf-preenche-contatos.md
contrato: 0.58.0 (`PatientCpfLookupResult` com `motherName`, `phones` e `address`)
depende_de: [T-0086]
criada_em: 2026-12-15
---

# T-0088 — A consulta de CPF preenche também a mãe, os telefones e o endereço

## Objetivo

Pedido do proprietário em 15/12/2026 (ADR-0047): "Quando digitar o cpf deverá também cadastrar o nome da mae os dados
telefonicos e endereco mais recente".

Na seção "Comece pelo CPF" do cadastro novo (`CpfLookupSection`), a consulta passa a preencher também "Nome da mãe",
"Telefone", "WhatsApp" e o endereço (CEP, logradouro, número, complemento, bairro, cidade e UF). Campo vazio é
preenchido; o que a pessoa já digitou e for diferente vai para a escolha dela, no diálogo que já existe.

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0088.json`.

## Critérios de aceite (resumo)

- A consulta continua só pelo CPF e passa a preencher a mãe, o telefone, o WhatsApp e o endereço.
- Campo vazio é preenchido; valor igual (sem diferença de maiúsculas, acentos e espaços) fica como foi digitado;
  valor diferente vai para o diálogo "Usar os dados da consulta?".
- O endereço é um bloco: nunca mistura partes do digitado com partes da consulta.
- "Mãe não declarada" marcada: o nome da mãe encontrado entra no diálogo; usar a consulta desmarca a opção.
- Menor de idade: os telefones não são preenchidos.
- O preenchimento do endereço não dispara a consulta do CEP.
- A mensagem diz o que foi preenchido e pede para conferir o telefone e o endereço.
- A página de cadastro e o cadastro embutido na agenda (T-0080) funcionam igual, também a 375 px.

## Histórico
- 2026-12-15 — criada (pending)
- 2026-12-15 — em andamento (in-progress), worktree ../codex-T-0088
- 2026-12-15 — aprovada pelo Claude, com um ajuste do revisor (revisão em `.ai/reports/T-0088-review.md`), e integrada em `feature/claude-cpf-assertiva` (8c6ad432)
