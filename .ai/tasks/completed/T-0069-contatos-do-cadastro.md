---
id: T-0069
titulo: O formulário de cadastro mais simples — sem os consentimentos iniciais, "Endereço" e Contatos com Telefone, WhatsApp e E-mail
responsavel: codex
branch: feature/codex-T-0069-contatos-do-cadastro
worktree: ../codex-T-0069
base: feature/claude-cadastro-contatos (develop 54d6ba3, contratos 0.43.0)
prompt: .ai/prompts/codex/T-0069-contatos-do-cadastro.md
contrato: 0.43.0, sem mudança (`phones` continua uma lista de até 2 `{ number, whatsapp }`)
depende_de: []
criada_em: 2026-12-05
---

# T-0069 — O formulário de cadastro mais simples

## Objetivo

Pedido do proprietário (05/12/2026), com três capturas do formulário de cadastro: "exclua essa parte. nao precisa
registrar autorizacao. Retire o nome opcional. Em contatos tera: telefone, whatsapp e e-mail e retire o nome opcional
de e-mail".
1. Sai a seção "Consentimentos (opcional)" do formulário de cadastro novo. Os consentimentos continuam na página do
   paciente ("Consentimentos de comunicação").
2. "Endereço (opcional)" vira "Endereço".
3. Contatos com três campos: "Telefone", "WhatsApp" e "E-mail", sem "(opcional)".

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0069.json`.

## Critérios de aceite (resumo)

- O cadastro novo não mostra mais os consentimentos e não envia `initialConsents`.
- "Endereço" e "E-mail" sem "(opcional)".
- Contatos: Telefone, WhatsApp e E-mail, no cadastro do paciente e no do responsável novo. Os dois números viram a
  lista `phones` do contrato sem perder nada do que já está gravado.
- Acessível e a 375 px sem cortar.

## Histórico

- 2026-12-05: criada e em andamento (in-progress).
- 2026-12-05: rodada 1 entregue pelo Codex (Contatos com Telefone, WhatsApp e E-mail; sem os consentimentos
  iniciais; "Endereço"). Commit 011a890.
- 2026-12-05: pedido novo do proprietário, "nao precisa informar qual unidade cadastrou": rodada 2
  (`T-0069-r2.md`), commit 9476f44.
- 2026-12-05: aprovada nas duas rodadas e integrada no ef57207. Parecer em `.ai/reports/T-0069-review.md`.
