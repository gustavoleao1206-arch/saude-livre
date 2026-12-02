# T-0057 — Tela "Importar planilhas": pacientes e fornecedores, com prévia antes de cadastrar (ADR-0033)

## 0. Leitura obrigatória antes de começar
- `AGENTS.md`, que prevalece sobre este prompt.
- `.ai/decisions/ADR-0033-importacao-de-planilhas-pela-tela.md`: o fluxo, os limites e a regra dos pacientes.
- A fachada `apps/web/src/features/admin/imports-data.ts`, que é do Claude: importe, não edite. Ela traz:
  - `createImportsData(session)`, com `list`, `upload`, `get`, `confirm` e `cancel`;
  - `importFileProblem(file)`, `isWorking(status)`, `DATA_IMPORT_POLL_MS`, `issuesCsv`, `issuesFileName` e `saveIssuesCsv`;
  - os testes em `imports-data.test.ts`, ao lado.
- Os contratos, somente leitura (`packages/contracts/src/data-imports.ts`):
  - `DataImport`, `DataImportList`, `DataImportCounts` (`PatientImportCounts` ou `SupplierImportCounts`, pelo `kind`) e `DataImportIssue`;
  - `DATA_IMPORT_KIND_LABELS`, `DATA_IMPORT_STATUS_LABELS`, `DATA_IMPORT_REASON_LABELS` e `dataImportReasonLabel()`;
  - `DATA_IMPORT_MAX_ROWS`, `DATA_IMPORT_READY_MINUTES` e `DATA_IMPORT_MAX_ISSUES`.
- Os problemas `data_import.*` em `packages/contracts/src/problems.ts`.
- Uma página protegida que já existe, como `app/(app)/configuracoes/page.tsx`, para o padrão de `requireSession()` e `SessionSync`.
- `apps/web/node_modules/next/dist/docs/` antes de criar a rota (Next.js 16).

## 1. Identificação
- **Tarefa:** T-0057.
- **Worktree:** `saude-livre-worktrees/codex-T-0057`.
- **Branch:** `feature/codex-T-0057-importar-planilhas`.
- **Base:** a `feature/claude-importacao-planilhas`, ou o `develop` com ela, depois da T-0059.
- **Escopo:** `.ai/scope/T-0057.json`.
- **Revisor:** Claude.
- Sem commits, sem rede e sem dependências novas.
- **Não rode antes de 02/12/2026, às 12h54.**

## 2. Objetivo
O proprietário pediu: "crie o botão de enviar as planilhas e cadastrar de forma automática". Ele sobe pela tela:
- a planilha de **pacientes**, que é o relatório do SuaERPWeb, com as colunas `CLICODIGO`, `CLINOME` e as demais;
- a de **fornecedores**, no formato `Nome | telefone | E-mail | Nome | Razão Social | CNPJ`. O primeiro "Nome" é o contato; o segundo, o nome fantasia.

O sistema confere, mostra a prévia e cadastra depois de "Cadastrar". A API faz tudo em segundo plano. A tela envia, acompanha e mostra o resultado.

## 3. Contexto
- **O arquivo fica só na memória da API.** Por isso a importação some quando a API reinicia ou algumas horas depois de terminar. A lista (`list()`) traz o que ainda está na memória.
- **Uma importação aberta por rede** (`checking`, `ready` ou `running`). Enquanto houver uma, as duas abas recusam o envio com `data_import.already_open`.
- **A prévia vence em 30 minutos** (`expiresAt`), e a importação vira `expired`.
- **"Cadastrar":**
  - só quem enviou, com a prévia pronta (`can.confirm`);
  - qualquer administrador da rede pode **cancelar** (`can.cancel`).
- **Pacientes:**
  - a unidade dos cadastros é a **unidade ativa** (o `X-Unit-Id` que a fachada já manda);
  - a API só aceita pacientes com o servidor preparado para dados reais. Antes disso, responde `data_import.real_data_not_ready`, e isso é esperado hoje.
- **Rodar de novo não duplica.** A prévia mostra o que já entrou: "já importados" nos pacientes, "já cadastrados" nos fornecedores.

## 4. Telas e componentes
**Arquivos novos, e o mínimo nos que já existem.** Mude só o trecho necessário, sem reorganizar nem reformatar o resto.

### 4.1 Menu (`config/navigation.ts`)
- No grupo "Administração", o item "Importar planilhas", com o caminho `/importar-planilhas`, um ícone do `lucide-react` (ex.: `FileUp`) e a permissão `admin.data.import`.
- Confira o `mocks/mocks.test.ts`, que conta os itens do menu por perfil, e ajuste só o necessário.

### 4.2 A página (`app/(app)/importar-planilhas/page.tsx` e `features/admin/imports/**`)
- **O padrão das páginas protegidas:** `requireSession()` e `SessionSync`.
- **Sem a permissão de rede:** se a sessão não tem `admin.data.import` em `session.networkPermissions`, a página diz "Esta área é do Administrador da rede." e não chama a API.
- **No topo:**
  - uma explicação curta do processo: enviar, conferir a prévia, cadastrar. A conferência não grava nada;
  - o limite: até 5 MB e 10.000 linhas, em `.xlsx` (Excel) ou `.csv`.
- **Dois cartões, lado a lado no desktop e empilhados no celular:**
  - **Pacientes:**
    - "Relatório de pacientes do SuaERPWeb (colunas CLICODIGO, CLINOME…)";
    - a unidade ativa à vista: "Os cadastros ficam na unidade <nome>";
  - **Fornecedores:**
    - "Planilha com Nome (contato), telefone, E-mail, Nome (fantasia), Razão Social e CNPJ";
    - "CNPJ já cadastrado é pulado, sem alterar".
- **Cada cartão mostra a importação mais nova daquele tipo** que veio em `list()`, se houver, e:
  1. **Escolher o arquivo:**
     - `<input type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet">`, com o rótulo visível;
     - antes de enviar, `importFileProblem(file)`, com a mensagem em `role="alert"`;
     - o botão "Enviar" chama `upload(kind, file)` e fica ocupado enquanto espera.
  2. **Conferindo** (`checking`):
     - "Conferindo a planilha…", com o progresso `progress.processed` de `progress.total` numa barra acessível (`role="progressbar"` com `aria-valuenow`, `aria-valuemax` e texto);
     - releia com `get(id)` a cada `DATA_IMPORT_POLL_MS` enquanto `isWorking(status)`. Pare o temporizador ao desmontar e quando a situação não for mais de trabalho;
     - "Cancelar", com `can.cancel`.
  3. **Prévia pronta** (`ready`):
     - o nome do arquivo, quem enviou e quando, e o prazo ("A prévia vale até 14:35"), a partir de `expiresAt`;
     - **as contagens da prévia:**
       - pacientes: novos (com os menores e os "ainda sem CPF"), ligados a um cadastro que já existia, já importados, CPF de outra pessoa, fora da carga (por motivo), para a recepção conferir (por motivo) e campos descartados (por motivo);
       - fornecedores: novos, já cadastrados, inválidos (por motivo) e campos descartados;
       - os rótulos dos motivos vêm de `dataImportReasonLabel(code)`. Mostre só os motivos com contagem acima de zero;
     - **as linhas com problema:** uma tabela "Linha" e "Motivos" (os rótulos), com `issues`. Se `issuesTotal` for maior que `issues.length`, diga "Mostrando as primeiras 500 de N linhas.";
     - "Baixar a lista (CSV)", que chama `saveIssuesCsv(item)` e só aparece com linhas;
     - **"Cadastrar"**, só com `can.confirm`, abre um diálogo de confirmação com o efeito: "Cadastra N <pacientes|fornecedores> novos pelo sistema. O que já existe não muda. Não dá para desfazer pela tela.";
       - o N é `preview.created`;
       - confirmado, chama `confirm(id)`. Na repetição pela mesma tentativa (a rede caiu antes da resposta), reaproveite a chave: gere uma com `idempotencyKey()` (de `@/lib/api/idempotency`, só importar) ao abrir o diálogo e passe a mesma no segundo envio;
     - sem `can.confirm`, mas com a prévia pronta (outra pessoa enviou), o texto "Só quem enviou pode cadastrar.";
     - "Cancelar", com `can.cancel`, abre a confirmação "Descarta a planilha. Nada foi cadastrado.".
  4. **Cadastrando** (`running`): o progresso, como na conferência, e "Cadastrando… não feche esta página para acompanhar. A carga continua mesmo se fechar."
  5. **Encerrada:**
     - `done`: "Concluída", com as contagens reais (`result`), as linhas com problema da carga e o "Baixar a lista (CSV)";
     - `failed`: "Interrompida por uma falha", com o `failureType` em texto pequeno, as contagens até ali (`result`, se vier) e "O que já entrou ficou. Envie a planilha de novo: o que já entrou é pulado.";
     - `expired`: "A prévia venceu sem cadastrar. Envie de novo.";
     - `canceled`: "Cancelada.";
     - em todos, o campo de arquivo volta a aparecer para um novo envio.
- **As situações** usam `DATA_IMPORT_STATUS_LABELS` num selo, sempre com texto, nunca só cor.

### 4.3 Auditoria (`features/admin/audit-changes.ts`)
Os rótulos das ações novas e dos campos de `changes`:
- `data_import.started`: `kind` (o tipo: `DATA_IMPORT_KIND_LABELS`), `format` e `rows`;
- `data_import.completed`: `kind`, `rows`, `created`, `minors`, `pending` ("ainda sem CPF"), `linked`, `alreadyImported`, `conflicts`, `excluded`, `review`, `warnings`, `errors`, `alreadyRegistered` e `invalid`;
- `data_import.failed`: `kind`, `rows`, `processed` e `errorType`;
- `data_import.canceled`: `kind`, `previousStatus` (`DATA_IMPORT_STATUS_LABELS`) e `rows`.

## 5. Referências visuais e identidade
- Navy `#1E2D5A` como primária. O dourado `#C4962A` nunca é texto sobre branco.
- Datas "dd/mm/aaaa HH:mm" com `Intl`, no fuso do navegador. Números com `Intl.NumberFormat("pt-BR")`.

## 6. Componentes reutilizáveis
`src/components/ds` e `src/components/ui`: cartão, botão, selo, tabela, diálogo de confirmação (o de T-0034), barra de progresso e as regiões de alerta e de status.

## 7. Contratos de API (somente leitura)
`@sl/contracts` 0.34.0, `data-imports.ts`. A fachada já valida as respostas pelos esquemas.

## 8. Estados
- **Carregando:** esqueleto nos cartões enquanto `list()` responde.
- **Vazio:** sem importação do tipo, só o campo de arquivo.
- **Erro:** a mensagem do `ProblemError` (o catálogo), com o `detail` quando vier, em `role="alert"`, junto do cartão. Entre eles:
  - `data_import.file_invalid`, `data_import.header_invalid` (o `detail` diz as colunas que faltam), `data_import.no_rows` e `data_import.too_many_rows`;
  - `data_import.unit_required`;
  - `data_import.real_data_not_ready`, com destaque no cartão de pacientes: o servidor ainda não está preparado para dados reais, e os fornecedores podem ser enviados;
  - `data_import.already_open`, `data_import.not_ready`, `data_import.not_cancelable` e `data_import.not_owner`;
  - `validation_failed` com o status 413, que é o arquivo acima de 5 MB.
- **Sucesso:** "Planilha enviada. Conferindo…" e "Cadastro concluído.", em `role="status"`.
- **Sem permissão:** a frase do item 4.2, sem chamar a API.

## 9. Permissões (UX; a API confere)
- A página e o menu: `admin.data.import` de **rede** (`session.networkPermissions`).
- "Cadastrar": `can.confirm`. "Cancelar": `can.cancel`.
- A API também exige `patients.write` na unidade para pacientes e `suppliers.manage` para fornecedores, e responde `access.forbidden`. Mostre a mensagem.

## 10. Validação
`importFileProblem(file)` antes de enviar: tipo pela extensão, vazio e 5 MB. A conferência do conteúdo é da API.

## 11. Arquivos PERMITIDOS
Os `allowed` de `.ai/scope/T-0057.json`.

## 12. Arquivos e ações PROIBIDOS
- Os `forbidden` de `.ai/scope/T-0057.json`, em especial a fachada `features/admin/imports-data.ts`.
- Tudo o que o `AGENTS.md` proíbe.
- Dependência nova, rede, commit e push.
- **Nenhum dado pessoal na tela:** a API manda só a linha e os motivos. Não abra nem leia o arquivo no navegador, além do que a fachada faz para enviar.

## 13. Critérios de aceite
- O menu e a página só com `admin.data.import` de rede.
- Cada cartão percorre o fluxo pela fachada, com os estados acima:
  - enviar;
  - conferindo, com o progresso;
  - prévia com as contagens e as linhas;
  - cadastrar, com a confirmação;
  - cadastrando, com o progresso;
  - o resultado.
- O temporizador só roda enquanto a importação trabalha e para ao sair da página.
- "Cadastrar" só com `can.confirm`; "Cancelar" só com `can.cancel`.
- O CSV das linhas com problema baixa pelo `saveIssuesCsv`.
- Teclado completo, foco visível e devolvido ao fechar os diálogos, contraste AA e o progresso anunciado.
- Sem rolagem horizontal em 375, 768 e 1440 px, nos temas claro e escuro.

## 14. Testes obrigatórios (comandos exatos)
Testes de componente em `tests/admin/imports/**`, com a fachada trocada por `vi.mock("@/features/admin/imports-data", …)`, mantendo `importFileProblem`, `isWorking` e `issuesCsv` reais. Use temporizadores falsos para o acompanhamento. Cubra:
- sem a permissão de rede: a frase, e a API não é chamada;
- o envio: a recusa do arquivo antes da rede e o envio chamando `upload` com o tipo certo;
- `checking` com o progresso, relendo até `ready`, e o temporizador que para;
- a prévia de pacientes e a de fornecedores, com os motivos acima de zero, a tabela das linhas e o aviso das 500;
- "Cadastrar" com a confirmação, a mesma chave na repetição e o acompanhamento até `done`;
- `can.confirm` falso ("Só quem enviou pode cadastrar.");
- cancelar, e as situações `failed`, `expired` e `canceled`;
- as mensagens de `data_import.real_data_not_ready`, `data_import.header_invalid` (com o `detail`) e `data_import.already_open`;
- os rótulos novos da auditoria;
- o axe na página, nos temas claro e escuro.

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

Os E2E são do Claude: não crie E2E.

## 15. Formato do relatório de entrega (`.ai/handoffs/T-0057-codex.md`)
- Os arquivos criados e alterados.
- Os comandos e o resultado de cada um.
- As capturas das telas (descrição), por situação.
- As decisões de UI.
- As pendências.
- As "Solicitações ao Claude", se houver.
