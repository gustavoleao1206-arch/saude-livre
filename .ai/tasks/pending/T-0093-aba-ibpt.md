---
id: T-0093
titulo: Aba Transparência tributária – IBPT
responsavel: codex
branch: feature/codex-T-0093-aba-ibpt
worktree: ../codex-T-0093
base: feature/claude-fiscal-ibpt (contratos 0.63.0, ADR-0049 etapa 2), depois de integrada em develop
prompt: .ai/prompts/codex/T-0093-aba-ibpt.md
contrato: 0.63.0 (`fiscal-ibpt.ts`)
depende_de: [T-0092]
criada_em: 2026-12-18
---

# T-0093 — Aba Transparência tributária – IBPT

## Objetivo

Item 6 do pedido do proprietário de 15/12/2026 (ADR-0049, etapa 2): a aba 7 da configuração fiscal passa a ter, por CNPJ,
o token, a consulta, a importação do CSV, o preenchimento manual, a volta à tabela automática e o histórico.

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0093.json`. A T-0092 usa a mesma pasta (`features/fiscal`): uma de cada vez.

## Critérios de aceite (resumo)

- A situação da tabela em texto, com versão, vigência, fonte e última consulta.
- Token só de entrada: nunca aparece de volta, nem em URL, `console` ou storage.
- "Testar conexão", "Consultar tributação", "Sincronizar agora", "Importar tabela CSV", "Preencher manualmente" e
  "Restaurar configuração automática", com confirmação e motivo onde a API pede.
- IBPT fora do ar: a mensagem da API e a tabela guardada à vista. Nenhum percentual inventado ou zerado.
- Responsivo a 375 px; acessível; testes de componente.

## Histórico
- 2026-12-18 — criada (pending). O Codex volta em 24/12/2026, 4h40 (limite de uso da conta).
