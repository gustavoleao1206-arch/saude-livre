# T-0055 — Botão "Exportar para o contador" na tela fiscal

## 0. Leitura obrigatória antes de começar

- `AGENTS.md` e `apps/web/AGENTS.md`.
- As telas fiscais em `apps/web/src/features/fiscal/*.tsx`, em especial:
  - `list.tsx`, a lista de notas, onde entra o botão;
  - `shared.tsx`, com `FiscalPage`, `useFiscal` e o uso de `session.networkPermissions`;
  - `downloads.tsx`, o padrão de download com botão ocupado e mensagens.
- O mock `apps/web/src/mocks/fiscal/data.ts` e os testes `apps/web/tests/fiscal/**`.
- A fachada `apps/web/src/features/fiscal/data.ts`. É do Claude: importe, não edite. Use `accountingExportOptions`, `downloadAccountingExport` e `saveFiscalFile`.
- Os contratos, somente leitura:
  - `packages/contracts/src/fiscal-export.ts`: `FiscalExportOptions`, `FiscalAccountingExportQuery`, `FISCAL_EXPORT_CONTENTS`, `previousFiscalMonth`, `fiscalMonthRange` e `FISCAL_EXPORT_EARLIEST_MONTH`;
  - os problemas `fiscal.export_limit_reached` e `fiscal.export_too_large`, em `problems.ts`.
- Para entender o que vai no pacote: `.ai/decisions/ADR-0032-exportacao-contabil-mensal.md` e a seção 5 de `.ai/architecture/M13-fiscal.md`.

## 1. Identificação

- **Tarefa:** T-0055.
- **Branch:** `feature/codex-T-0055-exportar-para-o-contador`.
- **Worktree:** `saude-livre-worktrees/codex-T-0055`.
- **Base:** o `develop` do dia (contratos 0.34.0), que já tem a API, a fachada e os stubs do mock da exportação contábil.
- **Escopo:** `.ai/scope/T-0055.json`.
- **Revisor:** Claude.
- Sem commits, sem rede e sem dependências novas. Textos em português claro.
- **Não rode antes de 02/12/2026, às 12h54.**

## 2. Objetivo

O contador recebe, todo mês e por CNPJ, um ZIP com:
- as planilhas CSV dos lançamentos: notas, recebimentos, contas a pagar, livro-razão e saldos;
- os XML das notas;
- um `LEIA-ME.txt`.

A API já monta e audita o pacote (ADR-0032). Falta a tela: o botão **Exportar para o contador** na tela fiscal.

## 3. Regras

- **Quem vê o botão:** só quem tem `fiscal.export` num vínculo de **rede** (`session.networkPermissions.includes("fiscal.export")`), como a configuração fiscal faz com `fiscal.settings.manage`. Sem a permissão, nada aparece. Esconder é só UX: a API recusa de qualquer jeito.
- **Onde:** no cabeçalho da lista de notas (`list.tsx`), ao lado de "Atualizar".
- **O que o botão abre:** um diálogo ou painel com:
  - **CNPJ:** uma lista com a razão social e o CNPJ com máscara (`formatCnpj` dos contratos), vinda de `accountingExportOptions()`. Os inativos vão no fim, marcados "(inativo)". Com um só CNPJ, já vem escolhido;
  - **Mês:** o campo `type="month"` (AAAA-MM). Vem com o `suggestedMonth` do CNPJ escolhido, aceita de `earliestMonth` até o `latestMonth` (atributos `min` e `max`) e mostra a competência por extenso ("novembro de 2026");
  - **Aviso do mês em andamento:** quando o mês escolhido é o `latestMonth`, "Mês em andamento: o pacote traz os lançamentos até agora.";
  - **O que vai no pacote:** a lista curta de `FISCAL_EXPORT_CONTENTS` (arquivo e descrição);
  - **Nota de cuidado**, em texto: "O pacote traz o CPF ou o CNPJ do tomador das notas. Envie só ao escritório de contabilidade, por um canal seguro.";
  - **o botão "Baixar pacote (.zip)".**
- **Ao baixar:**
  - chame `downloadAccountingExport({ legalEntityId, month })` e salve com `saveFiscalFile(file)`. O nome vem da API;
  - o botão fica ocupado ("Gerando o pacote…") e desabilitado enquanto espera, um clique por vez;
  - não abra nem mostre o conteúdo.
  - Ao terminar, mostre "Pacote baixado." numa região `role="status"`.
- **Erros**, junto ao botão, numa região `role="alert"`:
  - `validation_failed` em `month`: "Este mês ainda não começou." (ou a mensagem do campo, se vier);
  - `fiscal.export_limit_reached`: "Você atingiu o limite de exportações desta hora. Tente de novo em N minutos." O N é o `retryAfterSeconds` arredondado para cima em minutos; sem ele, use a mensagem do catálogo;
  - `fiscal.export_too_large`: a mensagem do catálogo e o `detail`, se vier;
  - os demais: a mensagem do catálogo, como as telas fiscais já fazem.
- **Auditoria:** a exportação já fica registrada pela API. Não é preciso nada na tela.

## 4. Mock (`mocks/fiscal/data.ts`)

O Claude deixou stubs provisórios de `accountingExportOptions` e `downloadAccountingExport`. Troque pela implementação:
- `fiscal.export` de **rede** (como o `allow("fiscal.settings.manage", true)`): sem ela, `access.forbidden`;
- **opções:** os CNPJs do mock, com `latestMonth` igual ao mês corrente, `suggestedMonth` igual ao anterior (`previousFiscalMonth`), `earliestMonth` igual a `FISCAL_EXPORT_EARLIEST_MONTH` e `exportsPerHour: 10`. A resposta é validada com `FiscalExportOptionsSchema`;
- **download:**
  - mês acima do `latestMonth`: `validation_failed`, com o erro em `month`;
  - fora isso, um `Blob` `application/zip` com um conteúdo fictício e o nome `exportacao-contabil_<CNPJ>_<AAAA-MM>.zip` (`fiscalExportFileName`);
- uma forma de os testes simularem `fiscal.export_limit_reached`, com `retryAfterSeconds`, e `fiscal.export_too_large`, com `detail`, como o `cancelRejections` da T-0048.

## 5. Arquivos PERMITIDOS

- `apps/web/src/features/fiscal/**`, menos `data.ts`;
- `apps/web/src/mocks/fiscal/**`;
- `apps/web/tests/fiscal/**`;
- o relatório `.ai/handoffs/T-0055-codex.md`.

## 6. PROIBIDO

- `apps/web/src/features/*/data.ts`, `apps/web/src/lib/**`, `apps/web/src/app/**`, `apps/web/src/test/**`, `apps/web/src/components/ui/**`, `apps/web/e2e/**` e `packages/**`;
- dependências novas, rede e commits.

## 7. Testes obrigatórios

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

Testes de componente, com `vi.mock("@/features/fiscal/data", …)` e o `saveFiscalFile` trocado por um espião:
- o botão só com `fiscal.export` de rede: some com a permissão só de unidade e some sem a permissão;
- as opções preenchem o CNPJ e o mês sugerido; o `min` e o `max` do mês vêm das opções; o aviso aparece no mês em andamento;
- o clique chama a fachada com `{ legalEntityId, month }` e salva com o nome da API; o botão fica ocupado enquanto espera;
- as mensagens de `validation_failed` (mês), de `fiscal.export_limit_reached` (com os minutos) e de `fiscal.export_too_large`;
- o mock: a permissão de rede, as opções válidas pelo esquema, o nome do arquivo e o mês futuro recusado.

Os E2E são do Claude: não crie E2E.

## 8. Relatório (`.ai/handoffs/T-0055-codex.md`)

O que foi feito, os arquivos alterados, a saída dos quatro comandos e o que ficou de fora ou em dúvida.

## Critérios de aceite

- Quem tem `fiscal.export` de rede escolhe o CNPJ e o mês (o anterior sugerido) e baixa o ZIP com o nome da API.
- O mês em andamento vem avisado, e o cuidado com o envio está em texto.
- As recusas aparecem como mensagens claras, e nenhum conteúdo do pacote aparece na tela.
- A tela é acessível (diálogo com foco preso e `Esc`, rótulos nos campos, regiões de status e de alerta), funciona em 768 px e está em português.
- Lint, tipos, testes e prettier verdes, sem nenhum arquivo fora do escopo.
