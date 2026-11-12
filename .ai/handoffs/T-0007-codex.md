# T-0007 — Ajustes de tela da revisão final do M02

## 1. Resumo

Alterações deixadas na worktree, sem commits, dependências novas ou alterações nas fachadas, contratos e API. Busca global explícita, filtro de auditoria por registro, reutilização de responsável existente, papel de paciente para responsável novo, preservação de canais, rótulos da auditoria, idades e pendências implementados. Mocks atualizados e regressões cobertas por Vitest.

**Entrega com duas dependências de contrato para a UX exata:** o contrato da sessão não informa a origem de rede de `patients.write` nem o CNPJ da unidade ativa. S6 e ordenação dos termos usam os sinais disponíveis, conforme a seção 5. A decisão final continua na API. E2E bloqueado pelo sandbox antes de iniciar o servidor.

## 2. Arquivos criados/alterados

- `apps/web/e2e/patients-consents.spec.ts`
- `apps/web/e2e/patients.spec.ts`
- `apps/web/src/app/(app)/auditoria/page.tsx`
- `apps/web/src/components/shell/global-search.test.tsx`
- `apps/web/src/components/shell/global-search.tsx`
- `apps/web/src/features/admin/audit-changes.ts`
- `apps/web/src/features/admin/audit.tsx`
- `apps/web/src/features/patients/consent-fields.tsx`
- `apps/web/src/features/patients/consents.tsx`
- `apps/web/src/features/patients/detail.tsx`
- `apps/web/src/features/patients/fields.tsx`
- `apps/web/src/features/patients/form.tsx`
- `apps/web/src/features/patients/shared.tsx`
- `apps/web/src/mocks/admin/data.ts`
- `apps/web/src/mocks/patients/README.md`
- `apps/web/src/mocks/patients/data.ts`
- `apps/web/src/mocks/patients/store.ts`
- `apps/web/tests/admin/audit-revision.test.tsx`
- `apps/web/tests/patients/consents.test.tsx`
- `apps/web/tests/patients/data.test.ts`
- `apps/web/tests/patients/revision.test.ts`
- `apps/web/tests/patients/screens.test.tsx`
- `.ai/handoffs/T-0007-codex.md` (este relatório).

## 3. Atendimento aos itens da seção 2

| Item | Implementação e verificação |
| --- | --- |
| F1 | Campo Registro com UUID validado antes de enviar; página lê somente `entityType` e `entityId` da URL, após `requireSession()`, e mantém `SessionSync`. Link no detalhe exige `admin.audit.read`. Usa `entityLabel` da API, com fallback “Paciente”. Mock administrativo só retorna nome com filtro `entityId` e `patients.read`. Testes de filtro inicial, rejeição de UUID inválido, permissão e nome restrito. |
| F6 / S10 | Removida busca automática por nome. Enter ou item “Buscar pessoas por…” inicia a consulta; Enter em uma página selecionada continua navegando. Digitar Configurações não chama search. Testes cobrem Enter, clique explícito, navegação e ausência de chamadas enquanto digita. |
| Regra 0.3.3 | Usa `classifyPatientQuery` e `PATIENT_QUERY_HINT` do contrato, inclusive na busca global. Mock usa o mesmo contrato; testes recusam `a a a` sem consumir busca e conferem que letras isoladas não restringem o nome. |
| F7 | Adultos começam com Outro, só financeiro, nos dois formulários. Menores mantêm mãe, legal e financeiro. Curador aparece somente após seleção, com o aviso pedido. |
| F8 | Diálogo oferece usar candidato de duplicidade como responsável, troca `newGuardian` por `guardianId` e preserva os demais dados da criança. Trata conferência prévia e recusa com `existingId`; essa recusa não faz GET só para obter o nome, evitando consumo de aberturas. Quando o resumo não veio, mostra “Cadastro existente”. Duplicidade provável recebida na gravação é relacionada ao responsável por nova conferência antes de oferecer a substituição. Campo “Também é paciente” envia `isPatient`; nascimento e sexo são exigidos quando marcado. Testes cobrem exata, provável, recusa da API e preservação dos dados. |
| F9 | Autor inicial igual ao último autor válido mantém os canais autorizados vigentes. `giver_no_longer_valid` impede pré-marcação. Trocar autor limpa tudo, inclusive ao voltar ao original, e exibe o aviso solicitado. Testes verificam preservação de WhatsApp ao acrescentar SMS, troca de responsável e autorização sem efeito. |
| F10 | Rótulos dos campos do M02, campos do cadastro e estruturas `moved.*`; valores dos catálogos disponíveis do contrato. Tipos de busca e buckets, sem catálogo de rótulos exportado, têm mapa local incluindo `duplicate_check`. Evento de limite ganha selo e texto explicativo além da cor. |
| F12 | Idade em meses completos antes de um ano; anos depois, com Menor preservado. Listas, busca global e detalhe usam o mesmo formatador. Maioridade explicada em vínculos de responsáveis e dependentes. Edição mostra `pendingIssues` no topo. Testes de formatador, telas, vínculos e pendências. |
| S6 | Duplicado não mostra Reativar sem evidência de vínculo de rede; aviso de revogação e mensagem específica de `access.forbidden`. Mock exige perfil de rede e acrescenta revogações ao histórico do duplicado, preservando o correto. **Origem exata de patients.write depende do contrato — seção 5.** |
| S8 | Autorizar sem nascimento mostra orientação e link Editar cadastro; impede envio pelo titular nessa situação. Erro da API em `givenBy` é associado ao seletor do autor; `birthDate` continua no campo de nascimento. Mock recusa nova autorização própria sem nascimento e remoção de nascimento com responsável legal ativo, preservando a revogação. |
| PATCH vazio | Tela continua evitando envio vazio; erros de caminho vazio são tratados como root e exibidos. Mock normaliza a recusa para “Nenhuma alteração para salvar”. |
| Reativar ativo | Nenhum botão para ativo. Mock recusa com `validation_failed`, “O cadastro já está ativo”, sem alterar versão/dados. Teste antigo de idempotência ajustado à regra nova. |
| Termo/CNPJ | Recusa `consent.term_invalid` aparece no campo `termId`, com mensagem da API. Mock verifica CNPJ da unidade contra `controllers` ao autorizar, sem impedir revogação. Tela prefere termos publicados sem `controllersOutdated` e sinaliza os desatualizados. **Comparação exata com o CNPJ ativo depende do contrato — seção 5.** |

README dos mocks atualizado. Playwright ajustado para busca explícita e WhatsApp pré-marcado; novos fluxos de navegação sem busca, reutilização de mãe, auditoria por UUID e troca de autor. As verificações axe existentes foram mantidas e há axe no diálogo de autorização.

## 4. Resultado dos comandos da seção 4

| Comando | Resultado final |
| --- | --- |
| `pnpm --filter @sl/web lint` | **PASSOU**, exit 0. |
| `pnpm --filter @sl/web typecheck` | **PASSOU**, exit 0; tipos de rotas gerados e `tsc --noEmit`. |
| `pnpm --filter @sl/web test` | **FALHOU**, exit 1: **612 passaram / 1 falhou**, em 47 arquivos (46 passaram / 1 falhou). Única falha: `tests/admin/forbidden.test.tsx`, “configuracoes: 403 access.forbidden da API troca a página por 'sem acesso'”, pela presença do botão “Tentar novamente”. Todos os testes da T-0007 passaram. Uma rodada completa anterior passou com 613/613; a última rodada é a referência desta entrega. |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"` | **PASSOU**, exit 0: “All matched files use Prettier code style!”. |
| `WEB_PORT=3207 pnpm --filter @sl/web test:e2e` | **BLOQUEADO**, exit 1 antes dos cenários: `listen EPERM: operation not permitted 0.0.0.0:3207`. Sem resultado de axe/navegador. |

Verificações adicionais executadas: `vitest run tests/patients/screens.test.tsx` passou com **36/36** após o último ajuste de `existingId`; teste administrativo intermitente executado isoladamente passou com **12/12**. `git diff --check` passou; conferência dos arquivos alterados/criados contra `.ai/scope/T-0007.json` não encontrou caminhos fora do escopo. Nenhum teste foi removido ou afrouxado para ocultar a falha administrativa.

## 5. Desvios, pendências e solicitações ao Claude

1. **S6: expor a origem de rede de `patients.write`.** `packages/contracts/src/session.ts` fornece apenas `permissions` efetivas na unidade; não fornece memberships, grants ou networkPermissions. A tela usa `session.permissions.some(isNetworkOnlyPermission)` como evidência de que existe vínculo de rede. Isso pode esconder o botão de um papel personalizado de rede que só tenha patients.*, ou mostrar o botão para quem tenha outra permissão de rede e patients.write apenas de unidade (a API recusa e a mensagem específica é exibida). Para atender exatamente, fornecer capacidade explícita de reativar duplicado ou permissões de rede, atualizar contrato/fachada e substituir esse sinal. Não foi inferido vínculo a partir de nome de papel, UUID de usuário ou mock na tela real.
2. **Termos: expor CNPJ da unidade ativa ou cobertura por termo.** A sessão tem `legalEntityId` e `legalEntityName`; `ConsentTerm.controllers` tem apenas `cnpj` e `corporateName`. Não há chave comum confiável. Não foi comparado nome fantasia/razão social para inferir CNPJ nem usada uma rota administrativa indisponível à recepção. Priorizar `controllersOutdated === false` garante preferência aos termos completos, mas não ordena precisamente dois termos desatualizados, dos quais apenas um inclua a unidade atual. Solicitação: CNPJ em SessionUnit ou capacidade `coversActiveUnit` no retorno do termo. Os contratos e fachadas são proibidos nesta tarefa, portanto não foram alterados.
3. **E2E:** executar em ambiente com permissão de listen. O sandbox recusou `0.0.0.0:3207` com EPERM; nenhum cenário Playwright ou axe foi executado nesta sessão.
4. **Teste administrativo fora do escopo:** `tests/admin/forbidden.test.tsx`, Configurações, falhou intermitentemente e voltou a falhar na última suíte completa. Ele substitui somente `features/admin/data`, embora Configurações também carregue termos pela fachada `features/patients/data`. A chamada não substituída pode gerar estado de erro com “Tentar novamente”, enquanto o teste exige apenas “Sem acesso”. Solicitação: revisar/substituir também a fachada de pacientes nesse teste e conferir o comportamento desejado para a página completa. Não alterar produção apenas para esconder essa falha. O teste passou isoladamente e em uma rodada completa intermediária; arquivo não alterado por estar fora de T-0007.

Não houve solicitações de dependências ou alterações fora do escopo. Não houve acesso externo à rede; a tentativa de servidor local foi somente a verificação E2E solicitada.

## 6. Riscos percebidos

- As duas lacunas de contrato acima impedem declarar a UX de S6 e a preferência de termos por CNPJ como integralmente concluídas. Autorizações reais continuam a cargo da API.
- Sem E2E, responsividade, foco e contraste das mudanças não receberam validação em navegador/axe; os cenários permanecem preparados.
- Mocks não substituem a integração com as correções paralelas da API. Validar seus códigos, mensagens e revogações depois da integração do Claude.
- Duplicidade provável concorrente sem caminho no erro exige nova conferência para identificar a qual responsável pertence. Se essa conferência falhar, o diálogo mantém os candidatos e a recusa original, sem substituir uma pessoa por inferência.

## Rodada 2

### Implementação (contratos 0.3.4)

- **S6 — Reativar:** óbito e duplicado agora exigem `session.networkPermissions.includes("patients.write")` na tela e no mock. Para os demais motivos, continua bastando a permissão efetiva `patients.write` na unidade. Removido o sinal aproximado `permissions.some(isNetworkOnlyPermission)`. Preservadas as mensagens específicas de recusa da API e a revogação dos consentimentos do duplicado.
- **Termo da unidade:** o CNPJ é lido de `session.units` pela correspondência com `activeUnitId`. O seletor oferece primeiro as versões publicadas da finalidade que incluem esse `legalEntityCnpj` em `controllers`, ordenadas por versão decrescente. As demais recebem o aviso “não nomeia o CNPJ desta unidade” e não são selecionadas por padrão; sem versão compatível, o campo começa vazio. A mesma regra foi aplicada ao seletor compartilhado dos consentimentos iniciais. `controllersOutdated` permanece informativo sobre a rede, sem substituir a comparação do CNPJ.
- **Mock e README:** a validação de nova autorização usa o CNPJ da sessão, inclusive alfanumérico. Removidos o mapa `entityCnpjs` e sua sincronização administrativa; a lista de controladores ativos usada na publicação continua sincronizada. Revogações totais e parciais permanecem permitidas. O perfil não decide mais a reativação; seu uso preexistente na administração dos termos ficou fora desta alteração. README atualizado.
- **Testes:** cobertos os quatro motivos de inativação, escrita somente na unidade com outra permissão de rede, papel personalizado com escrita de rede e ausência de escrita. Os testes de recusa na tela agora simulam explicitamente o `access.forbidden` da API após exibir o botão. Termos testados em duas unidades com CNPJs distintos (numérico e alfanumérico), versões com controladores desatualizados, exclusão de rascunhos/outra finalidade, ordenação, aviso, ausência de seleção padrão e envio do termo compatível. O teste do mock também usa CNPJ de sessão diferente do associado ao id da entidade no store.

As solicitações **1 e 2 da seção 5** e as limitações de contrato registradas nas seções anteriores estão **resolvidas nesta rodada**. O conteúdo anterior foi preservado como histórico da primeira entrega.

### Arquivos alterados nesta rodada

- `apps/web/src/features/patients/detail.tsx`
- `apps/web/src/features/patients/consent-fields.tsx`
- `apps/web/src/features/patients/consents.tsx`
- `apps/web/src/features/patients/initial-consents.tsx`
- `apps/web/src/mocks/patients/data.ts`
- `apps/web/src/mocks/patients/store.ts`
- `apps/web/src/mocks/patients/README.md`
- `apps/web/src/mocks/admin/data.ts` (somente remoção da sincronização do mapa desnecessário).
- `apps/web/tests/patients/screens.test.tsx`
- `apps/web/tests/patients/consents.test.tsx`
- `apps/web/tests/patients/revision.test.ts`
- `.ai/handoffs/T-0007-codex.md`

### Resultados finais

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | **PASSOU**, exit 0. |
| `pnpm --filter @sl/web typecheck` | **PASSOU**, exit 0, incluindo geração dos tipos de rotas. |
| `pnpm --filter @sl/web test` | **PASSOU**, exit 0: **626/626 testes**, **47/47 arquivos**. O teste administrativo intermitente da rodada anterior passou nesta execução; seu arquivo não foi alterado. |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"` | **PASSOU**, exit 0. |
| `WEB_PORT=3207 pnpm --filter @sl/web test:e2e` (prompt original) | **BLOQUEADO**, exit 1: `listen EPERM: operation not permitted 0.0.0.0:3207`, antes dos cenários. |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` (AGENTS.md) | **BLOQUEADO**, exit 1: `listen EPERM: operation not permitted 0.0.0.0:3200`, antes dos cenários. |

A rodada direcionada anterior passou com 84 testes em `revision.test.ts`, `screens.test.tsx` e `consents.test.tsx`; o teste adicional do cadastro inicial está incluído na suíte final de 626 testes. `git diff --check` e a conferência dos arquivos alterados contra as duas políticas de escopo passaram.

### Pendências e limites

Executar Playwright/axe em ambiente que permita iniciar o servidor local. Não há resultado de navegador nesta rodada. A API permanece responsável pela autorização real. Nenhuma dependência nova, acesso externo à rede, commit ou alteração fora do escopo; alterações deixadas na mesma worktree para revisão do Claude.
