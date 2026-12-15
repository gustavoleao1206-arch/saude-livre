---
id: T-0090
titulo: Configuração fiscal em 11 abas, prévia da nota e retrato da nota
responsavel: codex
branch: feature/codex-T-0090-configuracao-fiscal-em-abas
worktree: ../codex-T-0090
base: feature/claude-fiscal-nfse-descricao (contratos 0.60.0, ADR-0049), depois de integrada em develop
prompt: .ai/prompts/codex/T-0090-configuracao-fiscal-em-abas.md
contrato: 0.60.0 (`fiscal-config.ts`, `fiscal-description.ts`, `fiscal.ts` com `establishment`)
depende_de: []
criada_em: 2026-12-15
---

# T-0090 — Configuração fiscal em 11 abas, prévia da nota e retrato da nota

## Objetivo

Pedido do proprietário em 15/12/2026 (ADR-0049, etapa 1): a página "Configuração fiscal" passa a ter o painel de
diagnóstico no topo e, para cada CNPJ, 11 abas. A venda ganha a prévia da nota (sem valor fiscal) e o detalhe da nota
mostra o retrato gravado (descrição, linhas com lote e validade e tributos).

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0090.json`.

## Critérios de aceite (resumo)

- Painel de diagnóstico no topo, com 🟢🟡🔴⚪ por CNPJ e o botão "Validar configuração fiscal".
- As 11 abas, na ordem do pedido, com a configuração salva por CNPJ e o aviso de conflito de versão.
- Editor da descrição automática com interruptores, variáveis, prévia ao vivo, "Restaurar o padrão" e o aviso da LGPD.
- IBS e CBS por vigência: cadastrar, sugerir os valores de 2026 sem gravar sozinho e revogar com motivo.
- Série e numeração da DPS com as sequências e o histórico.
- Prévia na venda marcada "PRÉVIA — SEM VALOR FISCAL", com o ambiente, e "Emitir nota fiscal" só quando puder.
- Retrato no detalhe da nota.
- Responsivo a 375 px, acessível, testes de componente.

## Histórico
- 2026-12-15 — criada (pending)
- 2026-12-15 — em andamento (in-progress), worktree ../codex-T-0090, base feature/claude-fiscal-nfse-descricao (b7e89ad5)
- 2026-12-15 — rodada 1 revisada: correções pedidas (`.ai/prompts/codex/T-0090-r2.md`)
- 2026-12-15 — aprovada na rodada 2 (revisão em `.ai/reports/T-0090-review.md`) e integrada em `feature/claude-fiscal-nfse-descricao`
