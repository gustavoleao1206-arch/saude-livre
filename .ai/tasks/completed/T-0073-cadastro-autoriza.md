---
id: T-0073
titulo: O cadastro autoriza a comunicação (sai a seção de consentimentos)
responsavel: codex
branch: feature/codex-T-0073-cadastro-autoriza
worktree: ../codex-T-0073
base: feature/claude-cadastro-autoriza (contratos 0.48.0, ADR-0043)
prompt: .ai/prompts/codex/T-0073-cadastro-autoriza.md
contrato: 0.48.0 (sem mudança de esquema; muda a regra do "pode contatar?")
depende_de: []
criada_em: 2026-12-06
---

# T-0073 — O cadastro autoriza a comunicação

## Objetivo

O proprietário decidiu em 06/12/2026 que o paciente, ao se cadastrar, já autoriza a comunicação (ADR-0043). A API já
trata quem não tem registro como autorizado em todos os canais. Faltam as telas:
- sai a seção "Consentimentos" da ficha do paciente;
- sai "Termos de consentimento" de Configurações;
- o aviso das oportunidades do CRM não fala mais em termo, e o "não quer mais receber" não manda mais registrar uma
  nova autorização no cadastro.

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0073.json`.

## Critérios de aceite (resumo)

- A ficha do paciente não tem mais a seção de consentimentos, e os textos da unificação e da reativação de duplicado não
  falam em consentimentos.
- Configurações não tem mais os termos de consentimento.
- O aviso das oportunidades no CRM não carrega termos nem mostra o link de Configurações.
- O "não quer mais receber" diz que a pessoa não volta para as listas da finalidade.
- `pnpm --filter @sl/web lint`, `typecheck`, `test` e `prettier` verdes.
