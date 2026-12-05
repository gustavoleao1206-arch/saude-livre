---
id: T-0067
titulo: Consulta do CEP nos cadastros de endereço — o CEP primeiro, e a tela preenche o endereço
responsavel: codex
branch: feature/codex-T-0067-consulta-do-cep
worktree: ../codex-T-0067
base: feature/claude-cep-endereco (contratos 0.42.0)
prompt: .ai/prompts/codex/T-0067-consulta-do-cep.md
contrato: 0.42.0 (addresses.ts: CepLookupRequestSchema, CepAddressSchema; problemas address.*)
depende_de: [ADR-0039]
criada_em: 2026-12-04
---

# T-0067 — Consulta do CEP nos cadastros de endereço

## Objetivo

Pedido do proprietário (04/12/2026): "inicie com o cep onde ao digitar aparece o endereco do cep". Escolhas: "BrasilAPI
agora" e "os dois" (paciente e unidade).

A API, os contratos, a fachada (`features/addresses/data.ts`) e a API fictícia (`src/mocks/addresses/data.ts`) estão
prontos. Esta tarefa faz as telas: no cadastro do paciente e no da unidade, o CEP vem primeiro no endereço e, com os 8
dígitos, a tela preenche o logradouro, o bairro, a cidade e a UF.

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0067.json`.

## Critérios de aceite (resumo)

- Paciente e unidade: com os 8 dígitos do CEP, "Buscando o endereço…" e, na volta, logradouro, bairro, cidade e UF
  preenchidos; o foco vai para o Número.
- O que a pessoa digitou não é apagado; o que a consulta anterior preencheu é trocado pela nova.
- CEP não encontrado, fora do ar, limite e sem permissão: a mensagem do catálogo, sem travar nada.
- Acessível (`aria-live`, rótulos), a 375 px sem cortar.

## Histórico

- 2026-12-04: criada e em andamento (in-progress). Executada da worktree feature/claude-cep-endereco, por isso o
  caminho é relativo a ela.
- 2026-12-04: aprovada na rodada 1, com dois ajustes do Claude (`.ai/reports/T-0067-review.md`).
