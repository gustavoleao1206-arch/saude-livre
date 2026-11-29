# T-0021 — Telas do Registro de aplicações (M08)

## Contexto

O M08 registra cada vacina aplicada. A API está pronta e testada (ADR-0013, contratos 0.8.0, `.ai/architecture/M08-aplicacoes.md`). A fachada `features/applications/data.ts` é do Claude: importe, não edite.

**Operações da fachada:**
- `screening()`, `options({ unitId, entitlementId })`;
- `apply(input)`, `reverse(id, { reason })`;
- `history(patientId)`;
- `professionalRegistry(userId)` e `setProfessionalRegistry(userId, { registry })`.

**Regras da API que a tela precisa refletir:**
- **Dose:** a aplicação consome um **direito de dose** pendente da venda (`DoseEntitlement`, M05) na unidade da venda. A fila vem de `entitlements({ unitId, status: 'pending' })` (`GET /dose-entitlements`, com cursor), que já existe na fachada de vendas (`features/sales/data.ts`).
- **Lotes:** chegam na ordem FEFO, e o primeiro é o sugerido. Outro lote exige `lotReason`.
- **Triagem** (versão e perguntas):
  - a resposta de risco de uma pergunta `blocking` impede aplicar (`application.screening_blocked`);
  - as outras respostas de risco pedem `riskConfirmation`, com motivo.
  - As perguntas são uma lista inicial "a validar pelo responsável técnico": mostre essa nota na tela.
- **Menor de idade** (`patient.isMinor`): `guardianId` obrigatório, escolhido entre os responsáveis com vínculo ativo da pessoa (fachada de pacientes).
- **Registro profissional:** sem ele, `application.registry_required`.
- **Estorno:** só por outra pessoa (`application.self_reversal`), com `applications.reverse`, que é do Gerente e do Administrador.
- **Dado de saúde (LGPD):**
  - respostas, motivos e histórico só no estado do componente;
  - nada em URL, console ou storage;
  - o histórico é uma leitura auditada: carregue só quando a pessoa abrir.

**Regras gerais:**
- escopo `.ai/scope/T-0021.json`;
- sem commits, sem rede e sem dependências novas;
- os textos em português claro;
- acessibilidade como nas telas anteriores;
- tablet: a sala de vacina usa telas de 768 px.

**Relatório:** `.ai/handoffs/T-0021-codex.md`.

## 1. Fila da unidade (`/aplicacoes`, hoje "Módulo em construção")

- Lista os direitos de dose **pendentes** da unidade ativa: pessoa, vacina, número da venda e quando foi vendida.
- Busca por nome na lista carregada.
- Ação **Aplicar** em cada item, que abre o fluxo da seção 2.
- Mostra só a quem tem `applications.write` na unidade. Sem a permissão, avisa e não mostra ações.

## 2. Fluxo de aplicação

Uma página ou um diálogo em passos, legível no tablet:

1. **Pessoa e vacina:** nome, vacina, doses anteriores (`previousDoses`) e, se for menor, a escolha do responsável presente.
2. **Triagem:** sim ou não em cada pergunta.
   - Resposta de risco com `blocking`: aviso claro e o botão de aplicar desativado.
   - Resposta de risco sem `blocking`: campo de motivo obrigatório.
3. **Lote:** o primeiro do FEFO já selecionado (número, validade, apresentação e doses disponíveis). Outro lote pede motivo.
4. **Dose, via e local:**
   - dose (`APPLICATION_DOSE_LABELS`), sugerida a partir das doses anteriores;
   - via (padrão = a da vacina);
   - local (`APPLICATION_SITE_LABELS`).
5. **Confirmar:** resumo e **Registrar aplicação**.
   - Sucesso: mostra o comprovante, com vacina, lote, validade, dose, local, data e hora e o vacinador com o registro.
   - Problemas da API: o `detail` no campo certo (`entitlementId`, `lotId`, `screening`, `guardianId`) ou no topo.
   - `application.screening_outdated`: recarregar as opções.

## 3. Caderneta da pessoa (no detalhe do paciente)

- No detalhe do paciente (`features/patients/detail.tsx`), uma seção **Vacinas aplicadas**, com o botão **Ver histórico**. O histórico é leitura auditada e só carrega no clique.
- **Lista:** data e hora, vacina, dose, lote, unidade e vacinador.
- **Estornadas:** riscadas, com quem estornou, quando e o motivo.
- **Estornar:** quem tem `applications.reverse`, numa aplicação de outra pessoa ainda não estornada, vê **Estornar**, com motivo obrigatório. Para quem aplicou, o botão não aparece, e uma explicação diz por quê.
- **Imprimir:** uma versão para impressão da caderneta, com nome, vacinas, datas, lotes e vacinador.

## 4. Registro profissional do usuário (`features/admin/users.tsx`)

- No detalhe do usuário, uma seção **Registro profissional**: conselho (COREN, CRM, CRF), número e UF.
- Botões **Salvar** e **Remover**.
- Explique que o registro é exigido para aplicar vacinas.

## 5. Navegação, auditoria e mock

- Mantenha **Aplicações** no menu para quem tem `applications.read` ou `applications.write`.
- **Auditoria** (`features/admin/audit-changes.ts`):
  - rótulo para `kind: "cpf_lookup"` (consulta de CPF) e para `origin: "catalog:import-vaccines"` (importação do catálogo SBIm);
  - rótulos para as ações novas: `application.*` e `user.professional_registry_updated` (os rótulos das ações vêm de `AUDIT_ACTION_LABELS`).
- **Mock** `mocks/applications/` com as mesmas regras da API, para os testes de componente:
  - consome o direito de dose e uma dose do lote;
  - triagem com bloqueio e com motivo;
  - menor com responsável;
  - estorno por outra pessoa.

## 6. Testes

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

- Testes de componente:
  - fila;
  - triagem (bloqueio e motivo);
  - lote fora do FEFO com motivo;
  - menor sem responsável;
  - sucesso com o comprovante;
  - caderneta com estornada;
  - estorno escondido para quem aplicou;
  - registro profissional.
- Os E2E e a API fictícia (`e2e/support/**`) são do Claude: não crie E2E nesta tarefa.

## 7. Critérios de aceite

- Fila, aplicação em passos, caderneta e estorno seguem as regras da API.
- Nenhum dado de saúde em URL, console ou storage.
- O histórico só carrega quando a pessoa pede.
- Tela utilizável em 768 px, acessível, com os textos em português.
- Lint, tipos, testes e prettier verdes. Nenhum arquivo fora do escopo.
