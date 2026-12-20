---
id: T-0097
titulo: Catálogo de vacinas moderno
branch: feature/claude-catalogo-vacinas
worktree: ../saude-livre-worktrees/catalogo-vacinas
base: develop@a15b91c8
contrato: 0.79.0 (`catalog-workspace`, `catalog-rules`, `catalog-search`)
depende_de: []
criada_em: 2026-12-20
---

# T-0097 — Catálogo de vacinas moderno

## Objetivo
A recepção acha a vacina pelo nome que o cliente usa, compara, vê preço e disponibilidade e começa o atendimento. A gestão vê o que falta,
corrige e acompanha o histórico. Decisões no ADR-0060; matriz em `.ai/reports/T-0097-diagnostico.md`.

## Arquivos reservados (trava)
`apps/api/src/modules/catalog`, `apps/web/src/features/catalog`, `apps/web/src/app/(app)/catalogo`, `apps/web/src/mocks/supplies/{catalog-workspace,catalog-demo}.ts`,
`packages/contracts/src/{catalog,catalog-workspace,catalog-rules,catalog-search}.ts`. Acréscimos pequenos nos destinos dos atalhos
(preços, nova venda, novo agendamento, novo pacote e lotes).

## Telas, estados e permissões
| Tela | Permissão |
|---|---|
| `/catalogo`, Atendimento | `stock.read` ou `sales.read` |
| `/catalogo`, Gestão | `stock.read`; custo e margem, `stock.costs.read` |
| Cadastro, nomes alternativos, bula, foto, rascunho clínico | `stock.catalog.manage` (rede) |
| Publicar ou devolver ficha clínica | `stock.clinical.publish` (rede) e registro profissional |
| Histórico | `stock.catalog.manage` ou `admin.audit.read` (rede) |

Estados: carregando, vazio, sem resultado, erro, falha parcial, dado restrito e sem acesso.

## Critérios de aceite
- As 33 funções da matriz continuam, e os endereços antigos abrem a área certa.
- O indicador abre a lista com o mesmo total.
- Custo, margem, pendência, auditoria e rascunho clínico não saem da API no Atendimento nem para quem não pode.
- Falha de uma fonte não vira zero e não derruba o resto.
- Nada no catálogo envia à RNDS, movimenta estoque, reserva, vende ou agenda.
- Voltar à tela anterior preserva o que foi gravado na nova.

## Testes
T01 a T11 do pedido, com o resultado em `.ai/reports/T-0097-testes.md`.

## Histórico
- 2026-12-20 — criada e iniciada (pedido do proprietário)
- 2026-12-20 — API, telas e as duas revisões independentes concluídas
- 2026-12-20 — diff conferido pela sessão principal e integrado na `develop` com o OK do proprietário ("Juntar os dois"), sem publicar
