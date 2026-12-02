---
id: T-0060
titulo: As unidades com a permissão nos seletores do painel gerencial e do calendário
responsavel: codex
branch: feature/codex-T-0060-unidades-com-permissao
worktree: ../saude-livre-worktrees/codex-T-0060
base: feature/claude-permissoes-por-unidade@7905535
prompt: .ai/prompts/codex/T-0060-unidades-com-permissao.md
contrato: 0.35.0 (SessionUnit.permissions em packages/contracts/src/session.ts)
depende_de: [T-0053, T-0058]
criada_em: 2026-12-02
---

# T-0060 — As unidades com a permissão nos seletores

## Objetivo
Usar as permissões de cada unidade, que a sessão passou a trazer (0.35.0), para o seletor de unidade do painel
gerencial (T-0053) e o do link do calendário em Meu perfil (T-0058) oferecerem todas as unidades em que a pessoa
tem a permissão, não só a ativa. Pendência das revisões da T-0053 e da T-0058; o proprietário mandou seguir ("SIGA").

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0060.json`.

## Critérios de aceite (resumo)
- Uma função só, `unitsWithPermission(session, code)`, em `lib/session/unit-permissions.ts`, usada pelos dois seletores.
- O Gerente com a permissão em duas unidades vê as duas, sem trocar a unidade ativa.
- Sem `unit.permissions` (dados fictícios antigos), a regra de hoje: a rede, ou só a unidade ativa.
- A seção continua aparecendo só com a permissão na unidade ativa ou de rede (a API confere a unidade ativa).
- Some o aviso "selecione-a no seletor de unidade do sistema" do link do calendário.

## Histórico
- 2026-12-02 — criada e em andamento (in-progress)
- 2026-12-02 — aprovada na rodada 1 e integrada (completed); parecer em `.ai/reports/T-0060-review.md`
