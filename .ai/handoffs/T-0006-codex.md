# T-0006 — Consentimentos e configurações (M02)

Data: 12/11/2026 · Branch: `feature/codex-T-0006-consentimentos`.
Responsável: Codex · Revisão: Claude Code. Alterações deixadas na worktree, sem commits.

## 1. Resumo do que foi entregue

- Consentimentos no detalhe da pessoa: quadro por finalidade/canal, autorização separada de “pode contatar?”, motivos do catálogo, data do registro, avisos para menor/inativo e histórico imutável com origem.
- Registro com conjunto completo de canais, retirada parcial/total, versões publicadas (mais recente sugerida), leitura do texto e dos CNPJs, forma e responsável legal efetivo. Ações limitadas a `patients.write`; revogação disponível sem responsável efetivo e para inativo.
- Consentimentos opcionais na criação: só finalidades com canais entram no `create`; responsável do menor por índice no mesmo corpo. Remover responsável ajusta os índices e elimina a seleção do responsável removido.
- Configurações: três campos existentes, MFA para todos com confirmação antes de ligar, cinco limites com faixas/ajuda e coerência do contrato, erros de API associados aos campos.
- Termos agrupados por finalidade: versões, publicação, autor, CNPJs formatados, alerta de controladores desatualizados, criação de rascunho e publicação irreversível com prévia. Textos publicados apenas para leitura.
- Mock: revogação parcial sem responsável efetivo, contato próprio do menor além dos responsáveis legais, erros iniciais com caminho aninhado, canais ordenados, controladores ativos por tenant, publicação idempotente e snapshot dos CNPJs. Mutações de CNPJ no mock administrativo sincronizam a prévia no mesmo tenant.
- O mock administrativo já validava os campos novos com `SecuritySettingsSchema` após mesclar o PATCH; o comportamento foi preservado e coberto por teste de incoerência parcial.
- 28 testes novos de componente/dados; um teste anterior atualizado para a publicação idempotente exigida pela tarefa. 12 cenários novos Playwright escritos.

## 2. Arquivos criados/alterados — lista completa

Criados:

1. `apps/web/src/features/patients/consent-fields.tsx`
2. `apps/web/src/features/patients/consents.tsx`
3. `apps/web/src/features/patients/initial-consents.tsx`
4. `apps/web/src/features/admin/settings/security.tsx`
5. `apps/web/src/features/admin/settings/terms.tsx`
6. `apps/web/tests/patients/consents.test.tsx`
7. `apps/web/tests/patients/consents-data.test.ts`
8. `apps/web/tests/admin/settings.test.tsx`
9. `apps/web/e2e/patients-consents.spec.ts`
10. `apps/web/e2e/settings.spec.ts`
11. `.ai/handoffs/T-0006-codex.md`

Alterados:

12. `apps/web/src/features/patients/detail.tsx`
13. `apps/web/src/features/patients/form.tsx`
14. `apps/web/src/features/admin/settings.tsx`
15. `apps/web/src/mocks/patients/data.ts`
16. `apps/web/src/mocks/patients/store.ts`
17. `apps/web/src/mocks/patients/README.md`
18. `apps/web/src/mocks/admin/data.ts`
19. `apps/web/tests/patients/data.test.ts`

## 3. Telas e componentes

| Tela | Componentes | Comportamento |
|---|---|---|
| `/pacientes/[id]` | `PatientConsents`, `ConsentBoard`, `RecordConsent`, `ConsentHistory` | Quadro, registro por finalidade, revogação e histórico |
| `/pacientes/novo` | `InitialConsents` | Consentimentos opcionais na transação do cadastro, com responsável por índice |
| Ambas as telas de pacientes | `ChannelChoices`, `TermSelect`, `TermText` | Canais explícitos e leitura da versão publicada com CNPJs |
| `/configuracoes` | `SecurityForm` | Sessões, confirmação do MFA e limites validados |
| `/configuracoes` | `ConsentTerms`, `DraftForm`, `PublishTerm` | Rascunhos, versões, prévia de controladores e confirmação de publicação |

## 4. Decisões de UX e justificativas

- Seções no detalhe e nas configurações preservam a navegação da T-0005/T-0003. Não foi necessário alterar páginas protegidas nem o shell.
- Quadro em cinco colunas em telas largas; lista por finalidade nas menores. Cada canal mantém o nome acessível, estado com ícone/texto, “Pode contatar? Sim/Não”, motivo e data. Usa tokens existentes para os dois temas.
- Nenhum canal novo vem marcado por padrão. Na alteração, as caixas começam no estado atual; o texto explica que o envio substitui o conjunto completo.
- Sem responsável legal efetivo, novos canais ficam indisponíveis, mas retirar canais continua possível. Para essa revogação, o formulário identifica “Solicitante da revogação” e envia `givenBy: self`, permitido pela API para retirar canais de menor sem legal efetivo.
- Termo obrigatório apenas com canais. Na revogação total o campo desaparece e o envio usa `termId: null`.
- A leitura do termo usa diálogo com texto integral e CNPJs. A impressão pode ser feita pelo navegador; não foi criada rota nem integração de impressão.
- Confirmação do MFA altera o interruptor localmente; o texto esclarece que a exigência entra em vigor depois de salvar. Cancelar não altera o valor.
- Publicar exige outro diálogo, com texto e prévia dos CNPJs. Versões anteriores permanecem visíveis; não há edição/exclusão de publicados.
- Reutilizados `FormField`, `Button`, `Input`, `Textarea`, `Switch`, diálogo e estados existentes. Nenhuma mudança em UI/DS ou dependência.

## 5. Validações executadas

Resultados da última execução de cada comando:

| Comando | Resultado | Nº de testes |
|---|---|---|
| `pnpm --filter @sl/web lint` | Aprovado, código 0; sem erros/avisos ESLint | — |
| `pnpm --filter @sl/web typecheck` | Aprovado, código 0; geração de tipos Next e TypeScript | — |
| `pnpm --filter @sl/web test` | Aprovado, código 0; 44 arquivos; 16,30 s | **557 aprovados** |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.ts"` | Aprovado, código 0; todos os arquivos correspondentes formatados | — |
| `WEB_PORT=3206 pnpm --filter @sl/web test:e2e` | **Bloqueado pelo sandbox**, código 1: Next não conseguiu abrir `0.0.0.0:3206`, `listen EPERM: operation not permitted` | **0 executados** |
| `pnpm --filter @sl/web exec playwright test --list` | Aprovado, código 0; descoberta/carregamento das specs | 130 listados em 9 arquivos; não executados |
| `node scripts/scope-guard.mjs` | Aprovado, código 0; política específica T-0006 | 19 arquivos no escopo |
| `git diff --check` | Aprovado, código 0 | — |

Os TSX novos/alterados também foram formatados explicitamente com Prettier, pois o glob obrigatório de `tests` inclui apenas `.ts`.

Cobertura nova de Vitest (28 testes):

- 15 de pacientes/UI: os quatro `blockedBy`; revogação parcial/total e recarga; menor e legal efetivo; ausência de legal; termo obrigatório; erros do catálogo em campo; inativo; origem do histórico; criança e mãe no mesmo `create`; leitura sem escrita; versão mais recente e texto/CNPJs.
- 8 de mocks: revogação parcial de inativo; contatos/WhatsApp; maioridade; publicação idempotente e isolamento de tenant; sincronização dos CNPJs; limites parciais; responsável alheio; erro aninhado e atomicidade do cadastro inicial.
- 5 de configurações/UI: MFA com confirmar/cancelar/salvar; limites/faixas; erro de API em campo; rascunho/publicação; `controllersOutdated`.

Playwright novo, ainda não executado: fluxo de registrar/revogar; fluxo de publicar termo; axe/ausência de overflow em claro/escuro, consentimentos em 375/768/1440 px e configurações em 375/1440 px, incluindo diálogos. As verificações rejeitam violações axe `serious` ou `critical`; **não se afirma que passaram**.

## 6. Desvios do escopo e motivo

Nenhum arquivo fora do escopo. Fachadas, contratos, backend, segurança, UI/DS, dependências, suporte E2E e specs reservadas ao Claude permaneceram sem alterações. Sem rede externa e sem commits.

O único desvio de validação é o E2E não executado por restrição de abertura de porta do sandbox, expressamente previsto na tarefa.

## 7. Pendências e limitações

- Executar os E2E e inspecionar visualmente os temas/larguras fora deste sandbox. Não houve captura nem validação visual real; contraste, overflow e zero violações axe permanecem sem comprovação em navegador.
- A fachada de pacientes desta worktree ainda apontava para o mock. A integração C-07 e o suporte HTTP E2E são do Claude; validar os mesmos fluxos após integrá-los. Nenhuma fachada foi alterada.
- O mock usa estado em memória por tenant e não substitui os testes de banco, auditoria e autorização da API real.
- Texto do termo é fictício; revisão jurídica é uma etapa operacional anterior à publicação de termos reais.

## 8. Solicitações ao Claude

- Rodar `WEB_PORT=3206 pnpm --filter @sl/web test:e2e` em ambiente que permita abrir a porta, conferir axe e larguras e revisar visualmente as telas/diálogos.
- Integrar a C-07 e conferir particularmente o `create` com `initialConsents`, os erros aninhados e os controladores ativos nas respostas dos termos.
- Nenhuma solicitação de alteração em design system, contratos ou dependências. As assinaturas atuais foram suficientes.

## 9. Riscos percebidos

- **Acessibilidade:** teclado, foco, rótulos e erros associados reutilizam os componentes existentes; falta evidência do navegador por bloqueio do E2E. Não declarar homologação WCAG com base apenas em Vitest.
- **LGPD:** consentimento autorizado pode estar impedido de contato. A tela exibe `canContact`/`blockedBy` da fachada; não calcula autorização de envio nem envia comunicações. Histórico e textos publicados são somente leitura.
- **Segurança:** visibilidade por permissão é UX; autorização efetiva continua na API. Formulários mantêm `method="post"`; componentes novos não chamam `fetch`, não persistem dados pessoais no navegador e não registram dados pessoais no console. CSP e sessão não foram alteradas.
- **Controladores:** a lista no diálogo de publicação é prévia. A publicação deve gravar os CNPJs ativos no momento da operação (API/mock); mudanças concorrentes na rede podem alterar essa lista entre leitura e confirmação.

## Rodada 2

Data: 12/11/2026. Correções aplicadas sobre o checkpoint da T-0006, na mesma worktree e branch, sem commits, rede ou dependências novas. Esta seção substitui as descrições anteriores do diálogo único e da revogação parcial com `self`: esse comportamento foi removido.

### Correções por item da revisão

1. **Ações separadas por finalidade.** `AuthorizeConsent` inicia com todos os canais desmarcados, termo publicado mais recente, forma vazia e autor pré-selecionado apenas quando há exatamente uma opção válida. Menores só oferecem responsáveis legais efetivos; adultos oferecem o titular e curadores efetivos. A ação só aparece para pessoa ativa e, no caso de menor, com legal efetivo. `WithdrawConsent` mostra somente os canais do último evento, todos inicialmente marcados, com atalho “Retirar todos”. Autor, data e versão original aparecem como texto. Na retirada parcial, o envio preserva exatamente `givenBy`, `givenByGuardianId` e `termId`; na total, envia `channels: []`, `termId: null` e identifica quem solicitou entre titular e responsáveis atuais/anteriores. Para menor, o padrão é o responsável do último evento. A forma começa vazia em ambos os formulários. A retirada permanece acessível para inativo e menor sem legal efetivo. O aviso de autorização sem efeito usa também o histórico, a idade atual no fuso da unidade e os vínculos, inclusive quando `blockedBy` é `inactive`; “Autorizar” recebe destaque quando disponível.
2. **Consentimento inicial.** Forma obrigatória sem valor inicial, validada antes do `create`. O estado do formulário permite a forma ainda não escolhida; o envio é validado pelo contrato. Pré-seleção de responsável restrita à existência de exatamente um legal no formulário. A seleção de pessoa já cadastrada guarda seu nome exibido por ID no estado local e o mostra na escolha do autor, sem rótulo genérico “Responsável N”.
3. **Mock alinhado à regra dos três registros.** Revogação total aceita inativo/menor sem legal, exigindo vínculo atual ou histórico se o solicitante for responsável. Parcial exige mesmo autor e termo do último evento, sem reativar canais sem efeito. Troca de autor ou canal novo aplica as regras de autorização, mesmo com menos canais. Ordem de bloqueio: `inactive`, `not_authorized`, `giver_no_longer_valid`, `no_contact`. Republicar recalcula `controllersOutdated` sem mudar snapshot, autor ou data da publicação. Controladores ordenados por razão social e CNPJ na prévia, listagem e publicação. README e testes de dados atualizados.
4. **Configurações.** MFA exige confirmação tanto para ligar como para desligar; desligar informa “Desligar reduz a proteção dos dados de pacientes”. Ligar avisa que o próprio administrador sem autenticador também será levado ao cadastro na próxima ação após salvar. Cancelar preserva o valor anterior. A confirmação de publicação fica desabilitada quando a prévia não contém CNPJ controlador, com explicação para cadastrar/ativar CNPJ e atualizar a prévia.
5. **Robustez e acessibilidade.** Retirada parcial e total independem do carregamento dos termos. Select de responsável não aparece quando não há opções legais. Contador do texto ligado ao campo por `aria-describedby`, preservando ajuda e erros existentes. Regiões de status dos consentimentos, configurações e avisos de responsável/formulário ficam montadas antes das mensagens. Histórico de revogação total usa “Quem solicitou”.

### Arquivos alterados nesta rodada

- `apps/web/src/features/patients/consents.tsx`
- `apps/web/src/features/patients/consent-fields.tsx`
- `apps/web/src/features/patients/initial-consents.tsx`
- `apps/web/src/features/patients/fields.tsx`
- `apps/web/src/features/patients/form.tsx`
- `apps/web/src/features/admin/settings/security.tsx`
- `apps/web/src/features/admin/settings/terms.tsx`
- `apps/web/src/mocks/patients/data.ts`
- `apps/web/src/mocks/patients/README.md`
- `apps/web/tests/patients/consents.test.tsx`
- `apps/web/tests/patients/consents-data.test.ts`
- `apps/web/tests/admin/settings.test.tsx`
- `apps/web/e2e/patients-consents.spec.ts`
- `.ai/handoffs/T-0006-codex.md`

### Testes e resultados

Regressões cobertas: jovem que fez 18 anos retira SMS preservando mãe/termo e mantém todos os canais sem contato; autorização seguinte começa desmarcada e grava `self`; menor sem legal retira canais mesmo com falha nos termos; antigo responsável e titular podem solicitar revogação total; troca de autor com menos canais exige nova autorização válida; troca de termo em parcial é recusada; inativo tem prioridade no bloqueio e mantém o aviso de perda de efeito; forma inicial ausente impede cadastro; múltiplos legais exigem escolha; nome vindo da busca aparece no consentimento; MFA liga/desliga com confirmação; publicação sem controladores é bloqueada; contador acessível e regiões de status presentes antes das mensagens. A spec Playwright foi adaptada às duas ações e à escolha obrigatória da forma.

Resultados da última execução dos comandos:

| Comando | Resultado | Nº de testes |
|---|---|---|
| `pnpm --filter @sl/web lint` | Aprovado, código 0; sem erros/avisos ESLint | — |
| `pnpm --filter @sl/web typecheck` | Aprovado, código 0; Next typegen e TypeScript | — |
| `pnpm --filter @sl/web test` | Aprovado, código 0; 44 arquivos; 16,71 s | **572 aprovados** |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.ts"` | Aprovado, código 0 | — |
| `WEB_PORT=3206 pnpm --filter @sl/web test:e2e` | **Bloqueado pelo sandbox**, código 1: `listen EPERM: operation not permitted 0.0.0.0:3206` ao iniciar o Next | **0 executados** |
| `pnpm --filter @sl/web exec playwright test --list` | Aprovado, código 0; descoberta das specs | 130 listados em 9 arquivos, não executados |
| `node scripts/scope-guard.mjs` | Aprovado, código 0; escopo específico T-0006 | 20 arquivos da entrega acumulada no escopo |
| `git diff --check` | Aprovado, código 0 | — |

Os três arquivos de testes TSX/TS de consentimentos e configurações também passaram isoladamente (42 testes). Os TSX alterados foram formatados explicitamente, além do glob obrigatório. Uma primeira execução de tipos apontou a opção `exact` incompatível com Testing Library em dois seletores novos; removida, a verificação de tipos passou. As falhas intermediárias de seletores/expectativas dos testes foram corrigidas antes da execução completa final.

### Pendências, limites e solicitações ao Claude

- Executar `WEB_PORT=3206 pnpm --filter @sl/web test:e2e` fora do sandbox e conferir os dois formulários nos temas/larguras previstos. Nenhum resultado de axe ou validação visual em navegador é declarado como aprovado nesta rodada.
- Nenhum desvio de escopo ou solicitação de dependência, design system, fachada ou contrato. Fachadas, backend, autenticação, autorização, segurança e dependências não foram alterados.
- A permissão exibida na tela continua sendo UX; as regras efetivas pertencem à API. A tela não envia comunicações nem usa dados reais. Os CNPJs no diálogo continuam sendo uma prévia: a publicação captura os ativos no momento da operação.
