# T-0058 — Revisão do Claude (rodada 1, 02/12/2026)

**Parecer:** aprovada, com o teste antigo da semana atualizado, a agenda no calendário na API fictícia dos E2E e o
E2E de ponta a ponta.

- **Base:** as tarefas anteriores revisadas, com a T-0053 (`7e9046b`), porque o Dashboard é das duas.
- **Escopo:** `scope-guard --base HEAD` com os 14 arquivos, todos no escopo.
  - Nos arquivos que já existiam, o mínimo:
    - a "Visão" (Lista, Semana e Mês) em `features/appointments/list.tsx`; a lista continua com os detalhes e as
      ações, e a semana antiga (de segunda a domingo, um botão) passou a ser a visão nova, de domingo a sábado;
    - o cartão "Agenda do mês" em `dashboard.tsx` e a seção "Calendários" em `profile-screen.tsx` (uma linha cada).
  - O resto são arquivos novos: `features/appointments/calendar/**`, `features/dashboard/month-calendar.tsx`,
    `features/profile/calendars/**`, `/agendamentos/calendarios-assinados` e os testes.
- **Segurança e LGPD (CE1 a CE5):**
  - o mês, na Agenda e no Dashboard, usa só a fachada de contagens, nunca a lista com nomes: um teste garante isso
    mesmo quando a fachada da lista tem nomes;
  - antes de gerar, a confirmação mostra o aviso de LGPD (o evento vai sem o nome do paciente; quem tiver o endereço
    vê os horários);
  - o endereço do link fica só no estado do diálogo: nunca em `href`, URL, `localStorage`, `sessionStorage` ou
    `console`; ao fechar o painel ou trocar de unidade, ele sai da memória da tela, e uma resposta tardia é
    descartada;
  - as mensagens de erro das ações são fixas, para não repetir um detalhe que possa conter o segredo;
  - `Idempotency-Key` uma vez por pedido, a mesma nas novas tentativas, e trava contra o clique duplo;
  - a página do administrador só com `admin.users.manage`, e o link na Agenda com a mesma regra.
- **Pedidos do Codex:**
  1. as unidades com `appointments.read` além da ativa: a sessão não traz as permissões por unidade. Sem a permissão
     de rede, a tela oferece só a unidade ativa. Está certo para hoje; completar pede o alcance por unidade na
     sessão, e fica para quando o proprietário pedir;
  2. o teste antigo `tests/appointments/screens.test.tsx` procurava o botão "Semana" de segunda a domingo: agora
     confere o link `?visao=semana`, e a semana de domingo a sábado está nos testes novos. Feito.
- **Ajuste do Claude:** a API fictícia dos E2E com mocks responde `GET /appointments/calendar` (as contagens, sem
  agendamentos inventados) e `/calendar-feeds(/network)` vazios. Sem isso, o Dashboard e o Meu perfil mostrariam o
  erro.
- **Web:** lint, `typecheck`, `prettier --check` e testes verdes na branch da T-0058, que reúne as cinco tarefas: 159 arquivos e 2.858 testes (contratos 281, API 1.426).
- **E2E com dados simulados:** 278 de 278 (build de produção, porta 3191). Os E2E com mocks acharam, e o Claude corrigiu: o `aria-label` em `div` sem papel nos gráficos do painel (`role="group"`), o teste antigo "sem números inventados" do Dashboard (o painel traz valores da API) e a troca de unidade, que passou a ver também a opção do filtro do painel.
- **E2E de ponta a ponta** (`e2e/calendar-real.spec.ts`, projeto `fullstack-calendar`, no `sl_integ_test`, web 3191 e
  API 3391): verde, 2 de 2.
  - cobre o cartão "Agenda do mês", a Visão de mês e de semana na URL (só a visão e a data), o link de assinatura com
    o aviso de LGPD, o endereço uma vez só e o "Copiar", o `.ics` buscado de verdade (um iCalendar, sem CPF), o painel
    fechado sem o endereço na página, "Calendários assinados" e a revogação, depois da qual o `.ics` não responde;
  - roda o axe e a conferência de rolagem horizontal em cinco situações, em 375, 768 e 1440 px, claro e escuro.
- **Fica para depois:** a assinatura de verdade no Google Agenda e no Calendário da Apple, para conferir na
  homologação.

- **E2E de ponta a ponta em fila:** os sete specs das telas de 02/12 entram como o administrador, e cada login gasta um passo
  TOTP diferente (30 s). Em paralelo com os outros, o `multiunit` passou dos 180 s esperando a vez. Agora eles rodam numa
  fila (`fullstack-saas` → `imports` → `dashboard` → `fiscal-export` → `intercompany` → `purchase-suggestions` → `calendar`),
  depois do `multiunit` e do `notifications`: 26 de 26 na última rodada, e os outros projetos verdes na rodada completa.
