---
id: T-0045
titulo: Painel dos envios ao DataSUS (RNDS), CNS do vacinador e códigos da RNDS no catálogo
responsavel: codex
branch: feature/codex-T-0045-painel-envios-rnds
worktree: ../codex-T-0045
base: feature/claude-m09-pacotes
prompt: .ai/prompts/codex/T-0045-painel-envios-rnds.md
contrato: "@sl/contracts 0.26.1 (official-records.ts; applications.ts: ProfessionalRegistryInput.cns, ProfessionalRegistryDetail.cnsHint; catalog.ts: Vaccine.sipniCode, VaccineProduct.sipniCode e rndsManufacturerCode; rnds-terminology.ts)"
escopo: .ai/scope/T-0045.json
depende_de: []
criada_em: 2026-11-29
---

Pedido do proprietário de 28/11/2026 ("quero que inclua o DataSUS"; `.ai/architecture/M08-datasus.md`, decisões Q1 e Q2 de 28/11: o painel pelo Codex). A API já está pronta (commits 84f951d, 2e3f8bc, 41e1a00 e 16ea8a2).

Critérios de aceite:
- Painel `/aplicacoes/envios`: contagens, filtros, lista, selo de atraso (24 h) e reprocessar em lote.
- O CNS do vacinador no registro profissional: ausente mantém, remover explícito, só a dica volta.
- Os códigos da RNDS no catálogo: o SI-PNI da vacina e da apresentação, e o fabricante da apresentação.
- Testes de componente com axe; sem rolagem horizontal em 375, 768 e 1440 px; temas claro e escuro.
- Nenhum arquivo proibido do escopo alterado.
