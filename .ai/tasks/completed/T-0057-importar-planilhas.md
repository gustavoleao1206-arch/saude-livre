---
id: T-0057
titulo: 'Tela "Importar planilhas" — enviar a planilha de pacientes ou de fornecedores, ver a prévia e cadastrar (ADR-0033)'
responsavel: codex
branch: feature/codex-T-0057-importar-planilhas
worktree: ../saude-livre-worktrees/codex-T-0057
base: develop (o do dia; a base antiga já foi juntada)
prompt: .ai/prompts/codex/T-0057-importar-planilhas.md
contrato: "@sl/contracts 0.34.0, provisório (data-imports.ts; permissions.ts: admin.data.import; problems.ts: data_import.*; audit.ts: data_import.*)"
escopo: .ai/scope/T-0057.json
depende_de: [ADR-0033, T-0059]
criada_em: 2026-12-01
nao_rodar_antes_de: 2026-12-02 12:54
---

# T-0057 — Importar planilhas

## Objetivo
O pedido do proprietário: "crie o botão de enviar as planilhas e cadastrar de forma automática". A API está pronta na
`feature/claude-importacao-planilhas` (ADR-0033), com a fachada `features/admin/imports-data.ts` testada.

Falta a página "Importar planilhas" no menu de Administração (`/importar-planilhas`, só com `admin.data.import` de
rede), com dois cartões, Pacientes e Fornecedores:
- escolher o arquivo e enviar;
- acompanhar a conferência;
- ver a prévia e as linhas com problema (baixáveis em CSV);
- "Cadastrar" ou "Cancelar";
- acompanhar a carga e ver o resultado.

## Base
O `develop` do dia, com a importação (ADR-0033) e a T-0059. O arquivo `features/admin/audit-changes.ts` também estava no
escopo da T-0059: esta tarefa só roda depois de a T-0059 entrar no `develop`.

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0057.json`.

## Critérios de aceite (resumo)
- O menu e a página só com `admin.data.import` de rede.
- Cada cartão envia, acompanha e mostra a prévia, as linhas com problema e o resultado, com "Cadastrar" (só com
  `can.confirm`) e "Cancelar" (só com `can.cancel`).
- O CSV das linhas com problema é gerado no navegador pela fachada.
- Pacientes: a unidade ativa à vista e a recusa `data_import.real_data_not_ready` explicada.
- Nenhum dado pessoal na tela.
- Acessível, 375/768/1440 px, claro e escuro; lint, tipos, testes e prettier verdes.

## Histórico
- 2026-12-01 — criada (pending), com a API, a fachada e o prompt (Claude).
- 2026-12-01 — a base passa a ser o `develop` do dia: a `feature/claude-importacao-planilhas` já entrou nele. Ordem combinada com o proprietário: T-0059, depois T-0057, depois T-0053, T-0055, T-0056 e T-0054, e a T-0058 depois da T-0053.
- 2026-12-02 — em andamento (worktree `codex-T-0057`), a partir da T-0059 revisada (`f593436`, a caminho do `develop`).
- 2026-12-02 — aprovada na rodada 1 e integrada ao `develop` (parecer em `.ai/reports/T-0057-review.md`).
