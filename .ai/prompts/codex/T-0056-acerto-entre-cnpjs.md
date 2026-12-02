# T-0056 — Acerto entre CNPJs: a chave da rede, o extrato, a prévia, o fechamento mensal e o estorno (M10c)

## 0. Leitura obrigatória
- `AGENTS.md`, que prevalece sobre este prompt.
- `.ai/decisions/ADR-0030-operacoes-entre-cnpjs.md`.
- `.ai/architecture/M10-multiunidade.md`, seções 3.5, 8.1 e 9.3.
- A fachada `apps/web/src/features/finance/intercompany-data.ts`, que é do Claude: importe, não edite.
- `apps/web/node_modules/next/dist/docs/` antes de criar rotas (Next.js 16).

## 1. Identificação
Tarefa T-0056. Worktree `saude-livre-worktrees/codex-T-0056`, branch `feature/codex-T-0056-acerto-entre-cnpjs`, a partir do `develop` do dia, que já tem o M10c. Revisor: Claude.

## 2. Objetivo
Quando a rede tiver dois CNPJs, a dose vendida por um e aplicada pelo outro gera um **repasse**: o custo do lote mais uma taxa fixa por dose. A transferência de estoque entre CNPJs gera o custo das doses que entraram no destino. No fim do mês, o Financeiro de rede fecha o acerto: um título a pagar no CNPJ que deve e um a receber no outro, pelo saldo líquido de cada par.

Tudo nasce **desligado**. O Administrador só liga a chave da rede depois da palavra do contador. A rede real tem um CNPJ só, e por isso as telas precisam ser claras também no estado vazio.

## 3. Telas

**Arquivos novos, e o mínimo nos que já existem.** Nos arquivos que já existem (o menu do financeiro em `features/sales/shared.tsx`, a página `financeiro/configuracoes` e `features/finance/titles.tsx`), mude só a linha ou o trecho necessário, sem reorganizar nem reformatar o resto.

- **Menu do financeiro** (`features/sales/shared.tsx`): o link "Acerto entre CNPJs" (`/financeiro/acerto-entre-cnpjs`), só para quem tem `finance.read` **de rede** (`session.networkPermissions`).
- **`/financeiro/acerto-entre-cnpjs`**, com o padrão das páginas protegidas (`requireSession()` e `SessionSync`) e três abas:
  - **Prévia do mês:**
    - um seletor de mês (o anterior por padrão);
    - a situação da chave da rede e da taxa, num aviso: desligada, "Doses e transferências entre CNPJs estão desligadas na rede.";
    - os pares de `balance(competence)`: credor, devedor, o que um deve ao outro, o líquido e o número de linhas;
    - "Fechar o mês" só com `closable` e `finance.intercompany.close` de rede. Abre um formulário com o vencimento (hoje ou depois) e a observação, e uma confirmação que diz o efeito: "Gera um título a pagar no CNPJ devedor e um a receber no credor, por par."
  - **Extrato:**
    - a tabela de `entries()`, com filtros: mês, CNPJ (de qualquer lado), tipo (`INTERCOMPANY_ENTRY_KIND_LABELS`) e "só em aberto";
    - colunas: data, tipo (com o selo "Estorno" quando `reversal`), quem recebe e quem paga (CNPJ e unidade), vacina e lote, doses, custo por dose, taxa, valor e o fechamento (o número, ou "Em aberto");
    - na transferência, o número dela no lugar da vacina;
    - paginação por cursor ("Carregar mais").
  - **Fechamentos:**
    - a lista de `closings()`, com o número, o mês, a situação (`INTERCOMPANY_CLOSING_STATUS_LABELS`), o vencimento e quem fechou;
    - o detalhe com os pares, as unidades dos títulos e os links para os títulos: `/financeiro/receber/<id>` e `/financeiro/pagar/<id>` (confira as rotas que já existem e use as delas);
    - "Estornar" pelo componente de ações do design system, só com `closing.can.reverse`, com o motivo obrigatório (3 a 500 caracteres) e a confirmação do efeito: "Cancela os dois títulos de cada par, e as linhas voltam para o próximo fechamento."
- **Configurações** (`financeiro/configuracoes/page.tsx`): um cartão "Acerto entre CNPJs" com:
  - o interruptor da chave da rede, só para `admin.settings.manage` de rede, com o texto: "Ligue só depois da palavra do contador e do acordo entre os CNPJs.";
  - a taxa por dose em reais, só para `finance.settings.manage` de rede, com o texto "Vale para as doses aplicadas depois da mudança.";
  - os dois enviam `updateSettings` com a `version` lida. Com `resource.version_conflict`, recarregue e avise.
- **Títulos** (`features/finance/titles.tsx`): a origem e a contraparte já vêm com rótulo dos contratos (`FINANCE_TITLE_ORIGIN_LABELS.intercompany` e `FINANCE_COUNTERPARTY_KIND_LABELS.legal_entity`). Confira se a tela não oferece "Alterar" nem "Cancelar" a esses títulos (as listas `FINANCE_TITLE_EDITABLE_ORIGINS` e `FINANCE_TITLE_CANCELLABLE_ORIGINS` já os excluem). No detalhe, mostre o link "Ver o acerto" para `/financeiro/acerto-entre-cnpjs`.

## 4. Identidade e componentes
- Os componentes de `src/components/ds` e `src/components/ui`: tabela, filtros, cartão, selo, formulário, diálogo de confirmação e o menu de ações do T-0034.
- Navy `#1E2D5A` como primária. O dourado `#C4962A` nunca é texto sobre branco.
- Moeda BRL com `Intl`, mês "MM/AAAA" e datas "dd/mm/aaaa". O CNPJ formatado como nas outras telas (o alfanumérico também).

## 5. Contratos (somente leitura)
`@sl/contracts` 0.33.0: `IntercompanySettings`, `IntercompanySettingsUpdate`, `IntercompanyEntry`, `IntercompanyEntryPage`, `IntercompanyEntryListQuery`, `IntercompanyBalance`, `IntercompanyPair`, `IntercompanyClosing`, `IntercompanyClosingPair`, `IntercompanyClosingCreate` e `IntercompanyClosingReverse`; `INTERCOMPANY_*_LABELS`, `CompetenceSchema` e `firstDayAfter()`.

## 6. Estados
- **Carregando:** esqueleto nas tabelas.
- **Vazio:** "Nenhum repasse neste mês." no extrato; "Nenhum fechamento ainda." na lista.
- **Erro:** a mensagem do `ProblemError`, que vem do catálogo de problemas. Entre elas: `intercompany.month_open`, `intercompany.already_closed`, `intercompany.nothing_to_close`, `intercompany.closing_settled`, `intercompany.self_reversal` e `resource.version_conflict`.
- **Sem permissão:** a página diz "Esta área é do Financeiro de rede." e não chama a API.

## 7. Permissões (UX; a API confere)
Todas **de rede** (`session.networkPermissions`):
- ler: `finance.read`;
- a chave: `admin.settings.manage`;
- a taxa: `finance.settings.manage`;
- fechar: `finance.intercompany.close`;
- estornar: `closing.can.reverse`.

## 8. Validação
Use os esquemas dos contratos (`IntercompanyClosingCreateSchema`, `IntercompanyClosingReverseSchema` e `IntercompanySettingsUpdateSchema`) com o React Hook Form. Valide também, na tela, o vencimento hoje ou depois.

## 9. Mocks
Em `src/mocks/intercompany/**`, validados pelos esquemas dos contratos e sem pessoa. Dois CNPJs da demonstração (o segundo com CNPJ alfanumérico), linhas de dose, de transferência e um estorno, e um fechamento valendo e um estornado.

## 10. Arquivos PERMITIDOS
Os `allowed` de `.ai/scope/T-0056.json`.

## 11. PROIBIDOS
- Os `forbidden` de `.ai/scope/T-0056.json`.
- Tudo o que o `AGENTS.md` proíbe.
- Dependência nova, rede, commit e push.

## 12. Critérios de aceite
- As três abas e o cartão das configurações funcionam com a fachada, com os estados acima.
- Nenhuma ação aparece sem a permissão de rede, e o estorno só com `can.reverse`.
- Os valores com sinal (o estorno) aparecem como negativos, com texto e não só com cor.
- Teclado completo, foco visível e contraste AA. A tabela vira lista legível no celular.
- Sem nome de pessoa em lugar nenhum: a API não manda.

## 13. Testes obrigatórios
Testes de componente em `tests/finance/intercompany/**`, com a fachada trocada por `vi.mock("@/features/finance/intercompany-data", …)`. Cubra:
- a prévia (fechável e não fechável), o fechamento e a confirmação;
- o extrato com os filtros e o estorno negativo;
- o estorno do fechamento com o motivo;
- a configuração com cada permissão;
- os estados vazio, de erro e sem permissão.

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
```

## 14. Relatório
`.ai/handoffs/T-0056-codex.md`, com:
- os arquivos criados e alterados;
- os comandos e o resultado de cada um;
- as capturas das telas (descrição);
- as decisões de UI;
- as pendências;
- as "Solicitações ao Claude", se houver.
