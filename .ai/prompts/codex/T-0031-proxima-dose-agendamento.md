# T-0031 — Novo agendamento com a sugestão da próxima dose (sem o cartão de vacinas)

Você é o especialista de frontend do SAÚDE LIVRE CRM.

- **Onde trabalhar:** a worktree `../codex-T-0031`, na branch `feature/codex-T-0031-proxima-dose`. A base é `feature/claude-proxima-dose`, não o `develop`.
- **Leia antes:** `AGENTS.md`, a seção 3 de `.ai/architecture/M07-agendamentos.md` e o relatório da T-0028 (`.ai/handoffs/T-0028-codex.md`), em que você mesmo apontou esta pendência (seção 8, item 2).

## Contexto

Na tela "Novo agendamento" (`apps/web/src/features/appointments/new.tsx`), a sugestão de data vem hoje de duas leituras:

- `applications.record(patient.id)`, que é o cartão de vacinas inteiro e pede `applications.read`;
- `catalog.getVaccine(id)`, que pede `stock.read`.

A Recepção agenda (`appointments.manage`), mas não tem essas permissões, e por isso não vê sugestão nenhuma.

O Claude criou uma leitura própria da agenda: `GET /appointments/next-doses?unitId&patientId`. Ela pede `appointments.manage`, é auditada e está nos contratos 0.13.2. Na fachada: `api.nextDoses({ unitId, patientId })` em `features/appointments/data.ts`, que é só leitura para você. A resposta é `C.AppointmentNextDoses`:

- `patientId`;
- `evaluatedOn`: o dia da unidade;
- `unavailable`: `"no_birth_date"` ou `null`;
- `items[]`, uma linha por esquema, cada uma com:
  - `group`: a linha do cartão; o rótulo está em `C.VACCINE_CARD_GROUP_LABELS`;
  - `dose`: o rótulo está em `C.APPLICATION_DOSE_LABELS`;
  - `status`: `due` (já pode tomar) ou `upcoming` (a partir de `dueFrom`);
  - `dueFrom` e `note`;
  - `vaccineIds`: as vacinas ativas do catálogo naquela linha.

A resposta não traz o histórico nem dados da pessoa.

## O que fazer

1. **Na tela "Novo agendamento":**
   - **A troca da fonte:** saem `applications.record`, `catalog.getVaccine` e as condições `can("applications.read")` e `can("stock.read")` desta tela. No lugar, entra `api.nextDoses({ unitId, patientId: patient.id })`, carregado quando a pessoa é escolhida. A página já exige `appointments.manage`, então qualquer pessoa que chegue até ela vê a sugestão. Tire os imports que ficarem sem uso.
   - **A sugestão em cada dose escolhida:** a linha é a que tem `vaccineIds` com a vacina da dose. Mostre "Pelo cartão: já pode tomar" quando `status` for `due`, e "Pelo cartão: a partir de dd/mm/aaaa" quando for `upcoming`. Se a vacina não estiver em nenhuma linha, não mostre nada.
   - **A lista de todas as linhas:** mantenha a seção recolhível, agora para todos e com o título "Próximas doses pelo cartão de vacinas". Cada item mostra a linha do cartão, a dose e "já pode tomar" ou "a partir de dd/mm/aaaa".
   - **Os outros estados:**
     - com `unavailable: "no_birth_date"`, mostre "Sem data de nascimento para calcular sugestões.";
     - sem linhas, mostre "Nenhuma dose prevista pelo calendário.";
     - erro e carregamento usam os componentes de estado que a tela já usa.
   - **O que não muda:** a sugestão é só informativa. Não bloqueia o agendamento, e o aviso `before_due_date` continua vindo da API depois de criar. Não mude o resto da tela.
2. **No mock (`apps/web/src/mocks/appointments/data.ts`):**
   - `createAppointmentsMock` implementa `nextDoses` com as regras da API:
     - pede `appointments.manage` na unidade ativa;
     - pessoa desconhecida dá `resource.not_found`;
     - valida a consulta com `C.AppointmentNextDosesQuerySchema`;
     - devolve `C.AppointmentNextDosesSchema`.
   - A base sintética ganha a linha do cartão de cada vacina e as próximas doses de cada pessoa, com pelo menos uma `due` e uma `upcoming`, para a tela e os testes. O campo `due` de `MockPatient` pode servir de base. Mantenha os dados sintéticos e atualize o README do mock.
3. **Testes** em `apps/web/tests/appointments/**`:
   - a Recepção, sem `applications.read` e sem `stock.read`, vê "Pelo cartão: …" na dose escolhida e a lista recolhível;
   - a tela não chama mais o cartão nem o catálogo;
   - os estados `no_birth_date` e "sem linhas";
   - o mock de `nextDoses`: permissão, 404 e esquema.

## Regras

- Só os arquivos de `.ai/scope/T-0031.json`.
  - Proibidos: `features/*/data.ts`, `src/lib/**`, `src/test/**`, `src/components/ui/**`, `e2e/**`, `tests/api/**` e `packages/**`.
  - Os E2E e a API fictícia são do Claude.
- Sem dependências novas, sem commits, sem rede e só dados sintéticos.
- Nenhum dado pessoal ou clínico em URL, console ou armazenamento local.
- Antes de terminar, rode e mostre a saída de:
  - `pnpm --filter @sl/web lint`
  - `pnpm --filter @sl/web typecheck`
  - `pnpm --filter @sl/web test`
  - `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"`
  - `node scripts/scope-guard.mjs --base feature/claude-proxima-dose --branch feature/codex-T-0031-proxima-dose`
- Relatório em `.ai/handoffs/T-0031-codex.md`, no modelo de sempre: o que mudou, os arquivos, as validações com os números e as pendências.
