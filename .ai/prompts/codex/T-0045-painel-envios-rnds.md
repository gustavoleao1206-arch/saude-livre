# T-0045 — Painel dos envios ao DataSUS (RNDS), CNS do vacinador e códigos da RNDS no catálogo

## 0. Leitura obrigatória antes de começar

- `AGENTS.md` (regras do frontend, design system, acessibilidade e o protocolo `.ai/`).
- `.ai/architecture/M08-datasus.md`: o porquê. A Portaria GM/MS 5.663/2024 pede o envio das vacinas aplicadas à RNDS em até 24 horas. O CRM envia sozinho, e o painel mostra o que falta e o que deu erro.
- `.ai/scope/T-0045.json` (arquivos permitidos e proibidos).

## 1. Identificação

- **Tarefa:** T-0045.
- **Worktree:** `../codex-T-0045`.
- **Branch:** `feature/codex-T-0045-painel-envios-rnds`.
- **Base:** `feature/claude-m09-pacotes` (contratos 0.26.1).
- **Revisor:** Claude.

## 2. Objetivo

Três peças de interface, sobre a API pronta:
- **A.** O painel dos envios à RNDS.
- **B.** O CNS do vacinador no registro profissional.
- **C.** Os códigos da RNDS no catálogo de vacinas.

## 3. Contexto

- **O que é o envio:** cada aplicação de vacina gera um envio para a RNDS (Rede Nacional de Dados em Saúde, o "DataSUS"); um estorno gera o envio do cancelamento.
- **Situações:** `pending`, `processing`, `confirmed`, `error` e `skipped`. Os rótulos são `OFFICIAL_RECORD_STATUS_LABELS`, e o texto da situação vem de `officialRecordLabel({ status, environment })`.
- **Ambiente:** hoje o envio é **simulado**. A tela nunca pode dizer "Envio confirmado" para a simulação, e `officialRecordLabel` já cuida disso.
- **Erros mais comuns:** `RNDS-FALTA`, quando falta algo no cadastro. A mensagem diz o quê: CPF ou CNS da pessoa, CNES da unidade, CNS do vacinador, código do SI-PNI da vacina, código do fabricante.

## 4. Telas e componentes

### A. Painel "Envios ao DataSUS" — `/aplicacoes/envios`

- **Menu:** uma entrada dentro de Aplicações, em `src/config/navigation.ts`, visível com `applications.read`. A página fica em `src/app/(app)/aplicacoes/envios/page.tsx`.
- **Cabeçalho:**
  - título "Envios ao DataSUS (RNDS)";
  - o texto "A Portaria GM/MS 5.663/2024 pede o envio em até 24 horas." (use `OFFICIAL_RECORD_DEADLINE_HOURS`).
- **Contagens** (`officialRecordSummary()`):
  - Aguardando, Enviando, Com erro, Confirmados e Atrasados (mais de 24 horas);
  - "Mais antiga sem confirmação: <data e hora>" quando houver;
  - a contagem de atrasados em destaque (cor de alerta do design system) quando for maior que zero;
  - clicar numa contagem aplica o filtro correspondente.
- **Filtros, no estado do componente** (nada na URL):
  - situação;
  - tipo (Registro ou Cancelamento);
  - "Só atrasados";
  - período de/até pela data da aplicação.
- **Lista** (`officialRecords(query)`, da mais recente à mais antiga, com "Carregar mais" pelo `nextCursor`):
  - **Colunas:**
    - data e hora da aplicação (fuso da unidade ativa);
    - pessoa;
    - vacina;
    - vacinador;
    - tipo;
    - situação (`officialRecordLabel`);
    - tentativas;
    - o selo "Atrasado" quando `late`;
    - o identificador devolvido quando houver;
    - o erro (código e mensagem) quando houver.
  - **No celular (375 px):** cartões em vez de tabela.
  - **Link:** a pessoa abre a ficha (`/pacientes/<personId>`).
- **Reprocessar em lote:**
  - só com `applications.write`;
  - caixas de seleção só nas linhas com erro, com "Selecionar todos com erro" na página;
  - o botão "Reprocessar selecionados (N)" abre uma confirmação e chama `retryOfficialRecords(ids)` (até 100);
  - o resultado vai num aviso: "N voltaram para a fila" e "M sem mudança";
  - depois, recarregue as contagens e a lista.
- **Estados:**
  - carregando (esqueleto);
  - vazio: "Nenhum envio neste filtro.";
  - erro, com "Tentar de novo";
  - sem permissão: a página não aparece no menu, e a rota mostra o aviso padrão de acesso.

### B. Registro profissional — `src/features/applications/professional-registry.tsx`

- **Campo novo:** "CNS do vacinador (opcional)", com a máscara `000 0000 0000 0000` (`formatCns` dos contratos) e validação no cliente por `CnsSchema`.
- **Texto de ajuda:** "A RNDS identifica o vacinador pelo CNS, que precisa estar lotado no CNES da unidade."
- **Já salvo:** a API devolve só `cnsHint` (`••• •••• •••• ••34`). Mostre a dica com "Trocar" e "Remover".
- **Ao salvar o registro:**
  - não envie `cns` se o campo não foi tocado;
  - envie o número digitado se foi trocado;
  - envie `cns: null` em "Remover".
- **Nunca** exiba nem guarde o CNS inteiro depois de salvo.

### C. Catálogo — `src/features/catalog/**`

- **Vacina** (cadastro e edição): "Código no SI-PNI (RNDS)", opcional, com busca, a partir de `RNDS_IMMUNOBIOLOGICALS`:
  - só os itens sem `inactive`;
  - rótulo `<código> — <sigla> — <nome>`;
  - "Sem código" limpa (`null`).
- **Apresentação** (cadastro e edição):
  - "Código no SI-PNI desta apresentação" (opcional; ajuda: "Use quando a apresentação tem código próprio, como hepatite A infantil ou adulto, VSR com ou sem adjuvante e nirsevimabe 0,5 ou 1,0 ml"). Sem ele, vale o da vacina;
  - "Fabricante na RNDS", a partir de `RNDS_MANUFACTURERS`, com a ajuda "Escolha o detentor do registro no Brasil ou a fábrica da bula".
- **Detalhe e listas:** mostrem os códigos, e um aviso discreto "Sem código do SI-PNI" ou "Sem fabricante na RNDS" quando faltarem. O envio espera por eles.
- **Mocks:** o mock do catálogo (`src/mocks/supplies/catalog.ts` e `store.ts`) precisa guardar e devolver `sipniCode` e `rndsManufacturerCode` como a API, com nulo por padrão.

## 5. Referências visuais e identidade

Siga o design system e a identidade já aplicados: os tokens de cor e de tipografia e os componentes de `src/components/ui`. Nada de cor nova fora dos tokens.

## 6. Componentes reutilizáveis

Use os de `src/components/ui/**`, só por importação: tabela, cartão, selo, diálogo de confirmação, combobox ou select, e os campos de formulário. Também os padrões das telas de aplicações e do catálogo.

## 7. Contratos e fachadas (somente leitura)

- **Fachada das aplicações** (`src/features/applications/data.ts`):
  - `officialRecords(query?)`, `officialRecordSummary()` e `retryOfficialRecords(outboxIds)`;
  - `professionalRegistry(userId)` e `setProfessionalRegistry(userId, input)`, este último com `cns`.
- **Fachada do catálogo** (`src/features/catalog/data.ts`): sem mudança. Os campos novos passam pelos tipos `VaccineCreateRequest`, `VaccineUpdateRequest`, `VaccineProductCreateRequest` e `VaccineProductUpdateRequest`.
- **Contratos** (`@sl/contracts`):
  - `official-records.ts`;
  - `rnds-terminology.ts` (`RNDS_IMMUNOBIOLOGICALS`, `RNDS_MANUFACTURERS`, `SipniCodeSchema`, `RndsManufacturerCodeSchema`);
  - `applications.ts` (`ProfessionalRegistryInput`, `ProfessionalRegistryDetail`, `officialRecordLabel`, `OFFICIAL_RECORD_STATUS_LABELS`);
  - `br.ts` (`CnsSchema`, `formatCns`).

## 8. Dados e estados

Carregando, vazio, erro, sucesso e sem permissão, como no item 4. Os erros da API chegam como `ProblemError`: use o padrão de exibição já existente.

## 9. Permissões

- Painel: `applications.read`.
- Reprocessar: `applications.write`.
- Registro profissional: `admin.users.manage`.
- Catálogo: as permissões que as telas do catálogo já usam.

## 10. Regras de validação

- **CNS:** `CnsSchema`.
- **Códigos:** só os da tabela, e o select já garante isso.
- **Reprocessar:** de 1 a 100 envios.
- **LGPD:** nome da pessoa e vacina são dado de saúde. Nada em URL, console, `localStorage` ou `sessionStorage`.

## 11. Arquivos PERMITIDOS

Os de `allowed` em `.ai/scope/T-0045.json`.

## 12. Arquivos e ações PROIBIDOS

- Os de `forbidden` em `.ai/scope/T-0045.json`: fachadas `data.ts`, `src/lib/**`, `src/components/ui/**`, `e2e/**` e `packages/**`.
- Não instale dependências.
- Não altere configuração.
- Não faça commit nem push: o Claude revisa e faz o commit.

## 13. Critérios de aceite

- O painel funciona com o mock (contagens, filtros, "Carregar mais", reprocessar com confirmação e aviso) e respeita as permissões.
- O CNS do vacinador segue as regras do item 4B.
- O catálogo grava e mostra os códigos e avisa quando faltam.
- O axe passa sem violações (`wcag2a`, `wcag2aa`, `wcag21aa`, `wcag22aa`), com área de toque de pelo menos 24 px.
- Não há rolagem horizontal em 375, 768 e 1440 px, nos temas claro e escuro.
- Os textos estão em português do Brasil, claros, sem jargão técnico. "RNDS" e "DataSUS" podem aparecer; "outbox" não.

## 14. Testes obrigatórios

- Testes de componente novos ou atualizados em `apps/web/tests/applications/**` (painel e registro profissional) e `apps/web/tests/supplies/**` (catálogo), com axe.
- Rode na worktree:
  - `pnpm --filter @sl/web exec vitest run tests/applications tests/supplies`
  - `pnpm --filter @sl/web exec tsc --noEmit`
  - `pnpm --filter @sl/web exec eslint src tests`

## 15. Relatório de entrega — `.ai/handoffs/T-0045-codex.md`

- O que foi feito, por peça (A, B e C).
- Os arquivos alterados.
- Os testes rodados, com a saída resumida.
- Pendências e dúvidas.
- O que precisa de revisão especial.
