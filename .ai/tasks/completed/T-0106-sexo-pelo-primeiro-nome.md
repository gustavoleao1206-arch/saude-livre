---
id: T-0106
titulo: O sexo que falta, preenchido pelo primeiro nome
responsavel: claude
branch: integracao/sexo-e-avisos
worktree: —
base: develop@68438d0
contrato: "@sl/contracts 0.91.0 — SexBackfillPreview, SexBackfillApplyRequest, SexBackfillResult, SEX_BACKFILL_PER_REQUEST; problema patient.sex_backfill_changed"
depende_de: [ADR-0069]
criada_em: 2026-12-18
---

# T-0106 — O sexo que falta, preenchido pelo primeiro nome

## Objetivo

Resolver em lote a pendência "Paciente sem o sexo informado" que a importação do SuaERPWeb deixou em ~2.300 cadastros:
API (prévia + gravação) e um card em Importar planilhas, espelhando o de "Mães como responsáveis legais" (ADR-0040).

## Arquivos reservados (trava)

- `packages/contracts/src/patients.ts`, `problems.ts`, `audit.ts`, `package.json`, `.ai/contracts/CHANGELOG.md`
- `apps/api/src/modules/patients/first-name-sex.ts`, `sex-backfill.service.ts`, `sex-backfill.controller.ts`,
  `patients.module.ts`
- `apps/api/test/patients/first-name-sex.test.ts`, `sex-backfill.e2e.test.ts`, `apps/api/test/isolation/routes.ts`
- `apps/web/src/features/patients/data.ts`, `apps/web/src/mocks/patients/data.ts`
- `apps/web/src/features/admin/imports/sex-backfill-card.tsx`, `imports-page.tsx`
- `apps/web/tests/admin/imports/sex-backfill.test.tsx`

## Critérios de aceite

1. A prévia devolve só contagens, nenhum nome, e não grava nada.
2. A gravação exige o número da prévia (`expectedFillable`); número diferente → 409 e nada é gravado.
3. Nunca sobrescreve: `female`, `male` e `not_informed` já gravados ficam como estão; só a coluna nula é preenchida.
4. Nome ambíguo ou fora do dicionário não é gravado — fica para o balcão.
5. Auditoria: uma linha por cadastro (`patient.updated`, só o campo e a origem) e uma de fecho só com contagens.
6. O diálogo da tela diz, em palavras, que o valor é **deduzido do primeiro nome**.
7. As duas rotas no teste de isolamento, com o controle positivo e o negativo.

## Histórico

- 2026-12-18 — criada; API, contratos, fachada, mock e testes prontos; falta rodar a suíte de banco (`sl_test`).
- 2026-12-23 — integrada na versão atual. Os testes de banco acharam um erro real: a gravação não subia a `version` do cadastro, e o
  gatilho do banco recusava tudo (500). Corrigido. O dicionário passou a ter só nomes comuns.
