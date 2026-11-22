# T-0023 — Relatório de entrega do Codex

## 1. Resumo

- A aba Cartão de vacinas consulta `record(patientId)` uma vez na primeira abertura, inclusive em Strict Mode. Atualizar, registrar dose externa, anular dose externa e estornar aplicação consultam novamente o registro completo. A recarga remove os dados anteriores, evitando mostrar situação vacinal desatualizada se a leitura falhar.
- Aplicações e doses de outro local são encaixadas exclusivamente por `placeOnVaccinationCard`, com `externalDoseCardEntry`. Doses externas têm selo, fabricante/lote opcionais, dose, data civil preservada e assinatura com o local. Anuladas saem do cartão; doses sem espaço seguem para Outras vacinas.
- Registro externo em diálogo com busca no catálogo, opção fora do catálogo, linha anulável, dose, data limitada a hoje, local, fabricante/lote e origem. Schemas e erros por campo vêm dos contratos/fachadas existentes.
- Lista de doses externas com autoria, datas, origem e anulação com motivo obrigatório. Registrar e anular exigem `session.permissions` com `applications.write` na unidade ativa.
- Situação vacinal mostra os itens recebidos da API nas listas Pode tomar agora e Próximas doses, notas, aviso e versão. Trata ausência de nascimento e lista vazia. Nenhuma regra de calendário foi implementada na tela.
- A impressão mantém capa, duas grades e outras vacinas, incluindo o selo externo; exclui situação vacinal, histórico e doses anuladas.
- Catálogo permite cadastrar/editar as coberturas adicionais, omite a linha principal das caixas e envia `alsoCovers` na edição apenas se seu conteúdo mudar. O detalhe e a auditoria exibem os rótulos em português.
- Mocks em memória implementam record, registro e anulação externa, validações de data/vacina, anulação repetida e situação por `C.vaccinationStatus`.

## 2. Arquivos criados/alterados

- `apps/web/src/features/applications/history.tsx`
- `apps/web/src/features/applications/external-doses.tsx` (novo)
- `apps/web/src/features/applications/vaccination-status.tsx` (novo)
- `apps/web/src/features/applications/vaccination-card.tsx`
- `apps/web/src/features/applications/print.css`
- `apps/web/src/features/catalog/catalog.tsx`
- `apps/web/src/features/admin/audit-changes.ts`
- `apps/web/src/mocks/applications/data.ts`
- `apps/web/src/mocks/applications/store.ts`
- `apps/web/src/mocks/supplies/store.ts`
- `apps/web/tests/applications/external-doses.test.tsx` (novo)
- `apps/web/tests/applications/vaccination-card.test.tsx`
- `apps/web/tests/applications/screens.test.tsx`
- `apps/web/tests/supplies/card-group.test.tsx`
- `apps/web/tests/supplies/data.test.ts`
- `apps/web/tests/admin/audit-changes.test.ts`
- `.ai/handoffs/T-0023-codex.md` (este relatório)

## 3. Decisões de interface e integração

- Dados de saúde, formulário e motivos permanecem em estado local. Não há URL, log, storage ou cache persistente para esses dados. O CPF segue exibido por `cpfHint`.
- Diálogos reutilizam o componente existente, com foco contido, fechamento por teclado e retorno de foco; campos têm rótulos, erros associados e bloqueio durante envio. Coberturas adicionais usam fieldset/legend e caixas nativas.
- Layout usa colunas flexíveis, `min-w-0`, quebra de texto e botões que podem quebrar linha. As grades do cartão mantêm duas colunas em 768 px. A verificação visual no navegador ficou pendente pelo bloqueio de porta descrito abaixo.
- Datas externas usam a função existente de data civil em UTC fixo; não recebem o fuso da unidade. Aplicações da rede preservam o fuso da respectiva unidade.
- Catálogo carregado pela fachada existente, com paginação completa e busca em memória por nome/sigla; registros históricos inativos também podem ser selecionados para doses antigas.
- Tetraviral e hexavalente sintéticas foram adicionadas como registros históricos inativos, respectivamente com `varicella` e `hepatitis_b`. Isso preserva a massa ativa usada na tabela de preços dos testes de vendas. O teste de quantidade total do catálogo passou de quatro para seis. Cadastro e edição já aceitam `alsoCovers` pelos schemas e operações existentes do mock.
- Guia local do Next.js lido: `apps/web/node_modules/next/dist/docs/01-app/03-api-reference/01-directives/use-client.md`.

## 4. Testes e verificações

| Verificação | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, sem avisos |
| `pnpm --filter @sl/web typecheck` | Aprovado |
| `pnpm --filter @sl/web test` | Aprovado: 1.818 testes, 91 arquivos |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado |
| Testes focados de aplicações, catálogo e auditoria | 56 testes aprovados, 6 arquivos |
| `git diff --check` | Aprovado |
| `node scripts/scope-guard.mjs --base HEAD` | Todos os arquivos no escopo T-0023 |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Não iniciado: servidor bloqueado pelo sandbox, `listen EPERM 0.0.0.0:3200` |

Cobertura nova/atualizada: leitura única e atualização após mutações; dose externa no espaço e em Outras vacinas; data preservada inclusive com fuso extremo na impressão; erros da API na data; vacina fora do catálogo e linha; anulação com motivo e exclusão do cartão; permissões da unidade; listas/aviso/versão e falta de nascimento; cadastro/edição de coberturas e omissão de alterações inexistentes; tradução na auditoria; ausência de escrita em storage, console e URL.

Durante o desenvolvimento, a suíte identificou o impacto de adicionar vacinas ativas na massa de vendas e uma expectativa antiga da quantidade do catálogo. Ambos foram corrigidos dentro do escopo e a suíte completa foi reexecutada com sucesso.

## 5. Solicitações ao Claude

- Executar os E2E e conferir visualmente a tela em 768 px e a impressão A4 em ambiente que permita iniciar o servidor. Nenhum E2E ou arquivo de API fictícia foi criado/alterado.
- Nenhuma dependência ou alteração de contrato/backend solicitada. Fachadas preservadas. Sem commits ou acesso à rede externa.
