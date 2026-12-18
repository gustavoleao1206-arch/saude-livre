# T-0092 — Notas emitidas e recebidas no Ambiente Nacional

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` e `apps/web/AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0092.json`.
- **Contratos 0.62.0** (ADR-0050, `.ai/decisions/ADR-0050-nfse-busca-das-notas-no-ambiente-nacional.md`). Leia
  `packages/contracts/src/fiscal-distribution.ts`. Importe, não edite.
- A fachada (`src/features/fiscal/data.ts`, interface `FiscalDistributionData`) e a API fictícia
  (`src/mocks/fiscal/distribution.ts`) já estão prontas. Não mexa nelas.

## 1. O pedido

O proprietário pediu em 18/12/2026: "Faça a integração com o NFSe da saude livre serraria buscando as notas emitidas e
recebidas". A API já busca as notas no Ambiente Nacional da NFS-e, com o certificado A1 de cada CNPJ. Falta a tela.

Palavras dele sobre as telas fiscais: "moderna, limpa, responsiva… Sem excesso de cores, textos ou cartões."

**É só leitura.** Nada nesta tela emite, cancela, confirma ou rejeita nota.

## 2. O que já existe

- `src/features/fiscal/shared.tsx`: `FiscalPage` (cabeçalho e navegação do Fiscal), `useFiscal` (`api`, `session`),
  `useLoad`, `useCursor`, `LoadState`, `ListState`, `Section`, `Result`, `Field`, `Filter`, `Table`, `Modal`,
  `SupplyError`, `formatMoney`, `dateTime`.
- `list.tsx` é o modelo da lista com filtro e cursor; `downloads.tsx`, o do download (trava de clique duplo, erro em
  `role="alert"`, `saveFiscalFile`).
- Componentes: `src/components/ui/` (`switch`, `badge`, `alert`, `dialog`, `select`, `tabs`) e `src/components/ds/`.

### 2.1 Fachada (já em `useFiscal().api`)

| Função | O que faz |
|---|---|
| `distribution()` | Um item por CNPJ: `legalEntity` (com `units`), `enabled`, `status`, `certificateExpiresAt`, `lastRunAt`, `upToDateAt`, `nextRunAt`, `problem`, `counts`, `version` |
| `updateDistribution(id, { enabled, version })` | Liga ou desliga. Recusas: `fiscal.distribution_certificate_required`, `resource.version_conflict` |
| `requestDistribution(id)` | "Buscar agora": marca a busca, que roda em segundo plano. Recusa: `fiscal.distribution_disabled` |
| `distributionSummary({ legalEntityId, from, to })` | Contagem, valor e ISS das válidas, e quantas canceladas, por lado |
| `distributionNotes({ legalEntityId, role, status, number, from, to, cursor, limit })` | A lista, da mais recente para a mais antiga |
| `distributionNote(id)` | O detalhe com `events`, `serviceDescription` e `serviceDescriptionHidden` |
| `downloadDistributionXml(id)` | O XML, para `saveFiscalFile` |

Rótulos: `FISCAL_DISTRIBUTION_ROLE_LABELS`, `FISCAL_DISTRIBUTION_NOTE_STATUS_LABELS` e
`FISCAL_DISTRIBUTION_SYNC_STATUS_LABELS`.

### 2.2 Permissões

A nota é do CNPJ, não da unidade. Use **`session.networkPermissions`**, nunca `session.permissions`:
- ver a página, buscar agora e baixar: `fiscal.read`;
- ligar e desligar: `fiscal.settings.manage`. Sem ela, mostre a situação sem o interruptor.

## 3. O que fazer

### 3.1 Página e navegação

- Rota nova `src/app/(app)/fiscal/emitidas-e-recebidas/page.tsx`, igual às outras do Fiscal (`requireSession` e
  `SessionSync`), com `metadata` "Notas emitidas e recebidas". Componente em `src/features/fiscal/distribution.tsx`
  (divida em mais arquivos se passar de umas 350 linhas).
- Na navegação do `FiscalPage`, o atalho "Emitidas e recebidas" para quem tem `fiscal.read` de rede. O `FiscalPage`
  precisa aceitar esta página: sem a permissão de rede, o mesmo "Você não tem acesso a esta área". A descrição do
  cabeçalho desta página: "Notas de cada CNPJ no Ambiente Nacional da NFS-e".
- As outras páginas do Fiscal não mudam.

### 3.2 O CNPJ e a busca (topo)

- Com mais de um CNPJ, uma escolha (select) com o nome fantasia ou a razão social e as unidades: "Saúde Livre — Unidade
  Centro". Comece pelo primeiro que tenha a busca ligada; sem nenhum, o primeiro. O CNPJ formatado aparece abaixo.
- **Situação**, num bloco só, sem cartões dentro de cartões:
  - o texto de `FISCAL_DISTRIBUTION_SYNC_STATUS_LABELS` (nunca só a cor), num `Badge`;
  - "Atualizado em {upToDateAt}" e, se ligada, "Próxima busca: {nextRunAt}". Datas em `America/Maceio`;
  - `problem.message` num `Alert`, quando houver (o texto já orienta; não mostre o código a não ser entre parênteses);
  - `counts.unreadable > 0`: "{n} documento(s) não puderam ser lidos e estão guardados. Avise o suporte do sistema.";
  - ambiente `homologation`: "Ambiente de teste (Produção Restrita), sem valor fiscal.".
- **Interruptor "Buscar as notas deste CNPJ"** (`fiscal.settings.manage`):
  - ao ligar, um diálogo: "Ligar a busca das notas?" — "O sistema consulta o Ambiente Nacional com o certificado A1 deste
    CNPJ, uma vez por hora, e guarda as notas emitidas e recebidas. Nada é emitido nem cancelado.";
  - ao desligar: "Desligar a busca?" — "As notas já recebidas continuam aqui. Ao religar, a busca continua do ponto em que
    parou.";
  - sem certificado (`certificateExpiresAt` nulo) ou vencido: o interruptor desabilitado, com o motivo e o atalho para
    `/fiscal/configuracao` ("Enviar o certificado A1");
  - conflito de versão: recarregue a situação e mostre a mensagem.
- **"Buscar agora"**, com a busca ligada. Depois do pedido: "Busca pedida. As notas aparecem em instantes.".
- Com `status` `waiting` ou `running`, recarregue a situação a cada 15 segundos, só com a aba do navegador visível, e pare
  nos outros estados. Quando ela sair de `running` ou `waiting`, recarregue também a lista e os totais. Limpe o
  temporizador ao sair da página ou trocar de CNPJ.

### 3.3 Período e totais

- Campo de mês (`input type="month"`, rótulo "Mês da emissão"), começando no mês corrente de Maceió, e a opção "Todo o
  período". O mês vira `from` e `to` (primeiro e último dia).
- Dois totais lado a lado (empilhados no celular), de `distributionSummary`:
  - **Emitidas:** valor, "{n} notas", "ISS {valor}" e, se houver, "{n} canceladas, fora da soma";
  - **Recebidas:** o mesmo.

### 3.4 Lista

- Filtros: "Tipo" (Todas, Emitidas, Recebidas, Como intermediário, Outras), "Situação" (Todas, Válida, Cancelada,
  Substituída) e "Número da nota" (só números; busca ao confirmar ou depois de uma pausa na digitação). **Não há busca por
  nome**: não crie campo para isso.
- Colunas: Número, Tipo, Emissão, "Cliente ou fornecedor", Valor, ISS, Situação.
  - O número abre o detalhe (botão com nome acessível "Abrir nota {número}, {tipo}").
  - Abaixo do nome, o documento: o CNPJ formatado ou o CPF **já mascarado**, como veio. Sem nome: "Não identificado".
  - ISS retido: "{valor} (retido)". ISS nulo: "—".
  - A cancelada e a substituída com o texto da situação e o valor riscado (com `<s>`), nunca só a cor.
- `ListState` para carregar mais, erro e vazio. O vazio diz por quê:
  - busca desligada: "Ligue a busca para trazer as notas deste CNPJ.";
  - primeira busca em andamento: "A primeira busca está em andamento. O histórico pode levar alguns minutos.";
  - filtros sem resultado: "Nenhuma nota neste período com estes filtros.".
- No celular (375 px), sem rolagem lateral da página: a tabela vira lista de blocos ou rola dentro do próprio quadro, como
  nas outras telas do Fiscal.

### 3.5 Detalhe (diálogo)

- Título "Nota {número}", com o tipo e a situação.
- Dados: emissão (data e hora), competência (`dd/mm/aaaa`, sem passar por fuso), a outra parte com o documento, código do
  serviço, valor, ISS (retido ou não), valor líquido e a chave de acesso em fonte fixa, com quebra e um botão "Copiar
  chave".
- "Serviço": a descrição. Com `serviceDescriptionHidden`: "A descrição não aparece aqui porque a nota é de uma pessoa e
  pode trazer dado de saúde. Ela está no XML.".
- "Eventos": data e rótulo de cada um. Sem nenhum, não mostre a seção.
- `fiscalDocumentId`: o link "Abrir a nota da venda" para `/fiscal/{fiscalDocumentId}`.
- "Baixar XML", com a trava de clique duplo e o erro no diálogo, como em `downloads.tsx`.
- Não ofereça PDF: a API oficial do PDF foi desativada.

## 4. O que não fazer

- Não mude a fachada, os mocks, `src/lib/**`, `src/components/**`, os contratos, `e2e/**`, `tests/api/**`,
  `tests/fiscal/fixtures.ts` nem os testes de mock. Se faltar algo neles, escreva no relatório.
- Nada de nome, CPF, CNPJ ou chave de acesso em URL, `console` ou storage.
- Nada de emitir, cancelar, confirmar ou rejeitar nota, nem criar conta a pagar.
- Nenhuma dependência nova.

## 5. Testes (`tests/fiscal/distribution.test.tsx`)

Use `getFiscalStore`, `resetFiscalStore` e `runFiscalDistributionMock` (`@/mocks/fiscal/distribution`). Cubra:
1. sem `fiscal.read` de rede, a página recusa e o atalho não aparece; sem `fiscal.settings.manage`, não há interruptor;
2. sem certificado, o interruptor fica desabilitado com o motivo; com ele, ligar pede confirmação e muda a situação;
3. "Buscar agora" e o recarregamento a cada 15 segundos até ficar em dia (com relógio falso), e a parada depois;
4. totais, filtros (tipo, situação, número e mês) e os textos de lista vazia;
5. o detalhe: descrição omitida da pessoa, eventos da cancelada, link da nota da venda e o XML com clique duplo;
6. o problema da busca e o conflito de versão;
7. `axe` na página e no diálogo.

## 6. Ao terminar

- Rode `pnpm --filter @sl/web lint`, `pnpm --filter @sl/web typecheck` e `pnpm --filter @sl/web test`.
- Escreva `.ai/handoffs/T-0092-codex.md` pelo modelo `.ai/handoffs/_TEMPLATE.md`: o que fez, o que não fez, os comandos
  com o resultado e as dúvidas.
