---
id: T-0050
titulo: Download do XML e do DANFSe da NFS-e do emissor nacional
responsavel: codex
branch: feature/codex-T-0050-download-xml-danfse
worktree: ../codex-T-0050
base: feature/claude-nfse-b@0cea258
prompt: .ai/prompts/codex/T-0050-download-xml-danfse.md
contrato: "0.27.1 (provisório): GET /fiscal/documents/:id/xml e /danfse, fiscal.document_without_xml"
escopo: .ai/scope/T-0050.json
depende_de: [T-0048, ADR-0020 §5]
criada_em: 2026-11-29
---

# T-0050 — Download do XML e do DANFSe

## Objetivo
Os botões Baixar XML e Baixar DANFSe no detalhe da nota do emissor nacional autorizada ou cancelada, só com
`fiscal.read`, com as recusas como mensagens claras.

## Arquivos reservados (trava)
`apps/web/src/features/fiscal/**` (menos `data.ts`), `apps/web/src/mocks/fiscal/**`, `apps/web/tests/fiscal/**`.

## Critérios de aceite (resumo)
Botões só onde valem; o arquivo salvo com o nome da API; recusas claras; acessível, 768 px; lint, tipos, testes e
prettier verdes.

## Histórico
- 2026-11-29 — criada (pending), base com a fachada do download e os stubs do mock (Claude)
- 2026-11-29 — in-progress: worktree ../codex-T-0050 criada da feature/claude-nfse-b@0cea258; Codex em execução
- 2026-11-29 — aprovada na rodada 1 (`.ai/reports/T-0050-review.md`), commit 521a81d, junta na feature/claude-nfse-b (e96cbd5)
