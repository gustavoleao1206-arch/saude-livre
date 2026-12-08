---
id: T-0077
titulo: Escolher a vacina ao agendar (todas as ativas do catálogo, com ou sem preço)
responsavel: codex
branch: feature/codex-T-0077-vacina-ao-agendar
worktree: ../codex-T-0077
base: feature/claude-agenda-vacinas (API, fachada, mock e API fictícia prontos; contratos 0.52.0)
prompt: .ai/prompts/codex/T-0077-vacina-ao-agendar.md
contrato: 0.52.0 (`appointments.ts`, "vacinas para agendar")
depende_de: [T-0074]
criada_em: 2026-12-08
concluida_em: 2026-12-08 (aprovada na primeira rodada; parecer em .ai/reports/T-0077-review.md)
---

# T-0077 — Escolher a vacina ao agendar

## Objetivo

Pedido do proprietário em 08/12/2026: "No agendamento faltou incluir qual vacina ou vacinas o paciente vai tomar".

A seção de doses do agendamento (`dose-picker.tsx`, usada em "Novo agendamento" e no "+ Encaixe") só oferecia:
- as doses compradas;
- as vacinas com preço vigente na unidade.

Sem nenhuma das duas, não havia vacina para escolher. A lista passa a vir de `api.vaccineOptions`: todas as vacinas
ativas do catálogo, com o preço da unidade ou sem preço.

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0077.json`.

## Critérios de aceite (resumo)

- A seção se chama "2. Qual vacina?". Mostra as doses compradas e o catálogo inteiro, com busca pelo nome (sem
  diferença de maiúsculas nem de acentos).
- Vacina sem preço: pode ser agendada. Aparece como "sem preço na unidade", com o aviso de cadastrar o preço antes da
  chegada.
- As vacinas sugeridas pelo cartão vêm primeiro e têm selo.
- Estados de carregando, erro (com "Tentar novamente"), catálogo vazio e busca sem resultado.
- "Novo agendamento" e "+ Encaixe" usam o mesmo componente.
- 375 px sem rolagem lateral.
- Os testes existentes foram ajustados e há testes novos.

## Histórico

- 08/12/2026: criada pelo Claude, com a API, a fachada, o mock e a API fictícia prontos na
  `feature/claude-agenda-vacinas`.
- 08/12/2026: entregue pelo Codex e aprovada pelo Claude na primeira rodada (commit 11b0d4f6).
