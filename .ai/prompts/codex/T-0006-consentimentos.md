# T-0006 — Consentimentos e configurações (M02)

## 0. Leitura obrigatória antes de começar

1. `AGENTS.md` (raiz) e `apps/web/AGENTS.md` — regras e limites. Em caso de conflito, o AGENTS.md prevalece.
2. `.ai/scope/T-0006.json` — **escopo desta tarefa**. O Claude trabalha ao mesmo tempo na integração (fachada `features/patients/data.ts`, `e2e/support/**` e E2E de ponta a ponta). O scope guard reprova qualquer arquivo fora dos caminhos permitidos.
3. `.ai/architecture/M02-pacientes-clientes.md`:
   - 2.4.5 (consentimentos e "pode contatar?");
   - 2.4.6 (termos);
   - 2.4.9 (limites de uso);
   - 2.5 (vários CNPJs: os termos nomeiam todos os CNPJs controladores);
   - 3.5 ("MFA para todos");
   - 3.7 (integração);
   - 4.3 e 4.4 (rotas e esquemas).
4. `.ai/contracts/CHANGELOG.md`, entradas 0.3.0 e 0.3.1.
5. Contratos em `packages/contracts/src/` (SOMENTE LEITURA):
   - `consents.ts` (`ConsentRecordRequestSchema`, `InitialConsentInputSchema`, `ConsentStatus`, `CONTACT_BLOCK_REASONS`, `ConsentTerm` com `controllers` e `controllersOutdated`, catálogos e rótulos);
   - `settings.ts` (`SecuritySettingsSchema`, `UpdateSecuritySettingsRequestSchema`, `DEFAULT_SECURITY_SETTINGS`, coerência por hora ≤ por dia);
   - `patients.ts`, `br.ts` (`formatCnpj`), `problems.ts`, `permissions.ts`.
6. A entrega da T-0005 (já integrada em `develop`): `src/features/patients/**`, `src/mocks/patients/**`, `tests/patients/**`, `e2e/patients.spec.ts`. Reutilize os padrões dela.
7. Fachadas (do Claude, só importar):
   - `src/features/patients/data.ts` — `consents`, `recordConsent`, `consentTerms`, `draftConsentTerm`, `publishConsentTerm`, `create` (com `initialConsents`);
   - `src/features/admin/data.ts` — `getSecuritySettings`, `updateSecuritySettings`.
8. A tela atual de configurações: `src/features/admin/settings.tsx` (T-0003) e `src/app/(app)/configuracoes/page.tsx`.

## 1. Identificação

- Tarefa: **T-0006**
- Worktree: `../saude-livre-worktrees/codex-T-0006` (já criada, dependências instaladas)
- Branch: `feature/codex-T-0006-consentimentos` (base: `develop`)
- Responsável: Codex (frontend) · Revisor: Claude Code
- **Não faça commits.** Deixe as alterações na worktree.

## 2. Objetivo

Duas partes:
1. **Consentimentos de comunicação no cadastro da pessoa**, conforme a LGPD:
   - quadro com o estado atual e o "pode contatar?";
   - registro de autorização e de revogação;
   - histórico;
   - consentimentos iniciais no cadastro novo.
2. **Configurações da rede:**
   - termos de consentimento (rascunho, publicação, versões, CNPJs controladores);
   - limites de uso por usuário;
   - "MFA para todos os usuários".

## 3. Consentimentos no cadastro (`/pacientes/[id]`)

Uma seção **"Consentimentos de comunicação"** no detalhe (ou aba, se o detalhe já usar abas), lida por `consents(id)`.

### 3.1 Quadro por finalidade e canal

- **Uma linha por finalidade** (`CONSENT_PURPOSE_LABELS`: lembretes de vacinação; ofertas e promoções) e **uma coluna por canal** (`CONSENT_CHANNEL_LABELS`: WhatsApp, SMS, e-mail, ligação).
- **Cada célula** mostra:
  - autorizado ou não (`authorized`);
  - o **"pode contatar?"** (`canContact`) com o motivo quando não pode (`CONTACT_BLOCK_REASON_LABELS[blockedBy]`);
  - o "desde" (`since`) da finalidade.
- **Sem cor como único sinal:** ícone + texto.
- **No celular,** o quadro vira lista por finalidade, sem rolagem horizontal da página.
- **Avisos fixos:**
  - "Sem registro = não autorizado";
  - para menor: "Quem autoriza é o responsável legal";
  - para pessoa inativa: "Nenhum inativo recebe comunicação".

### 3.2 Registrar alteração (Dialog ou Sheet, só com `patients.write`)

- **Finalidade:** um registro por finalidade de cada vez.
- **Canais:** caixas com o **conjunto completo** de canais autorizados DEPOIS do registro, já marcadas com o estado atual. Desmarcar tudo = revogar tudo. O texto explica: "Marque todos os canais que continuam autorizados".
- **Termo:** select com as versões **publicadas** daquela finalidade (`consentTerms()`), sugerindo a mais recente.
  - Obrigatório quando há canal; numa revogação total, fica oculto ou opcional.
  - Botão "Ver texto" abre o termo (texto e CNPJs controladores) para leitura em voz alta ou impressão.
- **Quem autorizou:** "O próprio titular" ou "Responsável legal".
  - Para menor, só responsável legal, com a escolha entre os responsáveis com `legalEffective`.
  - Sem nenhum responsável legal efetivo: explique e não permita autorizar. A revogação continua permitida.
- **Forma:** `CONSENT_METHOD_LABELS` (verbal presencial, termo assinado, meio digital).
- **Erros** pelo catálogo:
  - `consent.guardian_required` e `consent.term_invalid` no campo (`problemFieldErrors`);
  - `patient.inactive` para autorização em pessoa inativa. **Revogação é sempre aceita.**
- Depois de salvar, recarrega o quadro e o histórico.

### 3.3 Histórico

- Lista cronológica (`history`), do mais recente: data e hora, finalidade, canais, quem autorizou, forma, termo (versão), unidade, quem registrou e a origem (`CONSENT_ORIGIN_LABELS`; "Unificação de cadastros duplicados" em destaque).
- Registros imutáveis: sem editar nem excluir.

### 3.4 Consentimentos iniciais no cadastro novo (`/pacientes/novo`)

- Seção opcional **"Consentimentos (opcional)"**: para cada finalidade, canais, termo publicado e forma.
- **Para menor,** "quem autorizou" é um dos responsáveis **legais** do próprio formulário (`givenBy: 'guardian'`, `givenByGuardianIndex` = posição em `guardians`).
- Vai no mesmo `create`, em `initialConsents`.
- **Sem canal marcado,** a finalidade não é enviada.

## 4. Configurações (`/configuracoes`)

A página é da rede (`admin.settings.manage`). Organize em abas ou seções:

### 4.1 Segurança (o que já existe, ampliado)

- Os três campos atuais.
- **"Exigir MFA de todos os usuários"** (`mfaRequiredForAll`): interruptor com explicação:
  - "Quando ligado, quem ainda não cadastrou o aplicativo autenticador precisa cadastrá-lo na próxima ação";
  - recomendação: "Ligue antes de usar dados reais de pacientes".
  - Ligar pede confirmação num Dialog.
- **Limites de uso por usuário** (2.4.9), com a ajuda de cada um e as faixas do contrato:
  - buscas de pacientes por hora;
  - buscas por documento sem resultado por dia;
  - cadastros diferentes abertos por dia;
  - "mostrar documentos completos" por hora e por dia.
- **Validação:** pelo esquema do contrato (inclui "por hora ≤ por dia"). Erros da API pelo catálogo.

### 4.2 Termos de consentimento

- **Lista por finalidade** (`consentTerms()`): versão, situação (`CONSENT_TERM_STATUS_LABELS`), publicado em e por quem.
- **CNPJs controladores** de cada versão com `formatCnpj`. Com `controllersOutdated`, aviso em destaque: "Há CNPJ ativo que não está nesta versão. Publique uma nova versão".
- **"Nova versão" (rascunho):** finalidade + texto, com contador e o limite do contrato.
  - Aviso: "Os textos precisam da revisão da assessoria jurídica antes da publicação".
  - Os rascunhos aparecem na lista.
- **"Publicar"** um rascunho: Dialog de confirmação que mostra o texto e os CNPJs que serão gravados (`controllers` do rascunho = prévia). Publicar não pode ser desfeito; a versão anterior fica guardada.
- O texto de um termo publicado **não é editável**.

## 5. Mock (`src/mocks/patients/**` e `src/mocks/admin/**`)

- **Mantenha a assinatura** `createPatientsMock(session: C.SessionContext): PatientsData` e o estado por tenant (`getPatientStore(tenantId)`). A API fictícia dos E2E (do Claude) cria uma massa por sessão usando um tenant próprio por sessão; **não crie estado global fora do store por tenant**.
- **Consentimentos e termos:** confira as regras que o mock já tem contra 2.4.5 e 2.4.6 e complete o que faltar, sempre igual à API real:
  - revogação (só retira canais) sempre aceita, também para inativo;
  - termo obrigatório quando há canal, publicado e da mesma finalidade;
  - menor só pelo responsável legal efetivo;
  - autorização do responsável perde efeito aos 18 anos (`giver_no_longer_valid`);
  - contato presente por canal: WhatsApp exige telefone marcado como WhatsApp; no menor, valem também os contatos dos responsáveis legais;
  - publicar grava os CNPJs ativos; publicar de novo devolve o termo como está;
  - nova versão = próxima da finalidade.
- **Configurações:** o mock de administração (`src/mocks/admin/**`) aceita e devolve os campos novos com a coerência do contrato.

## 6. Arquivos PERMITIDOS e PROIBIDOS

**Permitidos:** exatamente os de `.ai/scope/T-0006.json`:
- `src/app/(app)/pacientes/**` e `src/app/(app)/configuracoes/**`;
- `src/features/patients/**` (exceto `data.ts`);
- `src/features/admin/settings.tsx` e `src/features/admin/settings/**`;
- `src/mocks/patients/**` e `src/mocks/admin/**`;
- `tests/patients/**` e `tests/admin/settings*.test.tsx`;
- `e2e/patients-consents*.spec.ts`, `e2e/settings*.spec.ts` e o seu relatório.

**Proibidos:** todo o resto. Em especial:
- as fachadas `features/patients/data.ts` e `features/admin/data.ts`;
- `src/components/ui/**` e `src/components/ds/**` (peça mudanças pelo relatório);
- `e2e/support/**`, `e2e/patients.spec.ts` e `e2e/*-real.spec.ts`;
- `packages/**` e `apps/api/**`.

Sem dependências novas, sem rede e sem commits.

## 7. Critérios de aceite

1. O quadro mostra o estado e o "pode contatar?" com o motivo, nos temas claro e escuro, em 375, 768 e 1440 px, sem rolagem horizontal da página.
2. Os registros funcionam: autorizar, revogar parcialmente (fica só um canal) e revogar tudo; um menor autorizado pelo responsável legal; os erros do catálogo nos campos certos.
3. O consentimento inicial no cadastro de uma criança com a mãe cadastrada junto vai no mesmo `create` e aparece no quadro.
4. O histórico mostra a origem e é só leitura.
5. Configurações: "MFA para todos" com confirmação, limites com a coerência do contrato, termos com rascunho, publicação, CNPJs e o aviso de `controllersOutdated`.
6. Nenhum componente chama `fetch`; tudo pelas fachadas.
7. Lint, tipos e testes verdes, e zero violações axe "serious" ou "critical".
8. O scope guard aprova.

## 8. Testes obrigatórios

Execute e cole o resumo no relatório:

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.ts"
WEB_PORT=3206 pnpm --filter @sl/web test:e2e   # porta 3206; se o sandbox bloquear, registre
```

**Vitest** (`tests/patients/` e `tests/admin/settings*.test.tsx`, com `vi.mock` das fachadas apontando para os mocks):
- **quadro:** motivo de cada `blockedBy`;
- **registro:**
  - revogação parcial e total;
  - menor só com responsável legal efetivo;
  - termo obrigatório com canal;
  - erros nos campos;
- **consentimento inicial:** no cadastro de menor;
- **configurações:**
  - confirmação do "MFA para todos";
  - coerência dos limites;
  - publicação de termo;
  - aviso de `controllersOutdated`.

**Playwright** (`e2e/patients-consents.spec.ts` e `e2e/settings.spec.ts`):
- registrar e revogar um consentimento;
- publicar uma versão de termo;
- axe nas telas, em 375 e 1440 px, claro e escuro.

## 9. Relatório — `.ai/handoffs/T-0006-codex.md`

1. Resumo do que foi entregue
2. Arquivos criados/alterados (lista completa)
3. Telas e componentes (tabela)
4. Decisões de UX e justificativas
5. Resultado de cada comando da seção 8 (comando | resultado | nº de testes)
6. Desvios do escopo e o motivo
7. Pendências e limitações
8. Solicitações ao Claude (design system, contratos, fachadas, dependências)
9. Riscos percebidos (segurança, LGPD, acessibilidade)
