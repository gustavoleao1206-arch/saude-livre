# Etapa 11 — M14 Automações e IA (Fase A, análise)

> **Situação:** análise feita em 29/11/2026, a pedido do proprietário ("Inicie os módulos não iniciados").
>
> **Origem:** o plano inicial (`.ai/reports/DIAGNOSTICO_INICIAL.md`) só dá o nome do módulo. O escopo abaixo é proposta do Claude.
>
> **Decisões M14-1 a M14-4 aprovadas pelo proprietário em 29/11/2026**, todas como recomendadas (seção 8.1). A Fase B começa pela seção 9, depois do M10.

## 1. Objetivo

Tirar da equipe o trabalho repetitivo de olhar várias telas para saber o que fazer:
- juntar os avisos de todos os módulos num lugar só;
- sugerir a compra e a transferência pelos números da própria rede;
- ligar e desligar rotinas prontas, sem programar.

A IA só entra onde traz ganho claro e **sem dado de paciente em serviço de terceiros**.

## 2. O que já existe

| Peça | Onde | Situação |
|---|---|---|
| Rotinas no servidor | `setInterval` nos serviços: agenda (de hora em hora), conferência do razão do estoque e do financeiro (diária), despesas fixas, fila da NFS-e e da RNDS (30 s), fila de mensagens, limpeza | Prontas. Rodam por rede pela `job_tenant_ids()` |
| Alertas por módulo | `/stock/alerts` (12 tipos), `/finance/alerts`, `/sales/alerts`, alertas dos pacotes e da agenda | Prontos, calculados na hora. Cada tela mostra os seus; **não há caixa de avisos única** |
| Listas do CRM | M11 modo A (`/crm/contact-list`) | Prontas |
| Demanda para as compras | M09, C-27a (a entregar, agendadas e estoque por unidade) | Pronta. **Não sugere quantidade** nem cria pedido |
| Mínimos de estoque | M04 (`below_minimum`) | Prontos |
| Mensagens ao paciente | M07a: WhatsApp **simulado**, fila só de inclusão, das 8h às 20h | Pronto. O oficial espera a contratação (custo) |
| IA no chatbot | M11, decisão C3: "com IA desde o início", com contrato de operador e o mínimo de dado de saúde no prompt | Decidido, **não construído**. Depende do WhatsApp oficial (modo C) |
| Envio de e-mail | — | **Não existe** serviço de e-mail no projeto |

## 3. Escopo proposto

### 3.1 Central de avisos (M14a)

- Uma rotina, a cada 15 minutos, lê os alertas que os módulos já calculam e grava um aviso por unidade, com chave contra repetição.
- O sino na barra de cima mostra os avisos abertos de quem está logado. Cada um tem link para a tela que resolve, e a tela confere a permissão de novo.
- **Quem vê:** só os avisos dos módulos em que a pessoa tem a permissão de leitura, nas unidades do vínculo dela.
- **Ações:** "visto" e "resolvido". O aviso some sozinho quando a causa acaba (o lote saiu, o título foi baixado).
- **Sem dado pessoal:** o aviso traz contagens e o nome da vacina, do lote ou do título, nunca o nome do paciente. Por exemplo: "3 doses de pacote atrasadas na Serraria".
- Os avisos lidos são apagados depois de 90 dias.

### 3.2 Sugestão de compra (M14b)

Por unidade e por vacina, sem IA:

> sugerido = consumo médio (90 dias) × cobertura + doses agendadas + doses de pacote a entregar + mínimo − disponível − pedidos em aberto − transferências a chegar

- A **cobertura** é configurável pela rede, em dias (padrão 30).
- A tela mostra a conta de cada linha, para o Gerente entender e corrigir.
- **"Criar rascunho do pedido"** leva as linhas escolhidas para um pedido de compra do M03, com o Gerente como autor. As alçadas e a aprovação continuam as mesmas: o rascunho nunca é aprovado nem enviado sozinho.
- Junto, a **sugestão de transferência** do M10 (3.6): antes de comprar, ver se outra unidade tem sobra ou lote perto do vencimento.

### 3.3 Rotinas prontas (M14c)

Um catálogo fixo, com liga e desliga e parâmetros por rede. **Não é** um editor de regras livre, que seria caro de testar e fácil de errar:

| Rotina | O que faz | Padrão |
|---|---|---|
| Temperatura atrasada | Aviso à unidade quando a leitura do dia não foi feita até a hora configurada | Ligada, 10h e 16h |
| Lote perto do vencimento | Aviso com N dias de antecedência e a sugestão de transferência | Ligada, 30 dias |
| Rascunho de compra semanal | Aviso ao Gerente, no dia escolhido, para revisar a sugestão de compra | Desligada |
| Doses de pacote atrasadas | Aviso diário à Recepção com a contagem, que abre a lista do CRM | Ligada |
| Títulos vencendo | Aviso ao Financeiro com N dias de antecedência | Ligada, 3 dias |
| Caixa aberto no fim do dia | Aviso ao Gerente quando o caixa da unidade passa do horário sem fechar | Ligada |

### 3.4 IA (M14d, só com autorização e custo aprovados)

| Uso | Como protege os dados | Situação proposta |
|---|---|---|
| **"Pergunte aos relatórios"**: a pessoa escreve a pergunta ("quantas doses de HPV a Serraria aplicou em outubro?") | A IA recebe só a pergunta e o catálogo de relatórios (nomes e filtros). Ela devolve qual relatório rodar e com quais filtros, e o próprio sistema roda. **A IA nunca vê as linhas**. CPF, telefone e e-mail digitados na pergunta são removidos antes do envio | Proposta; precisa de fornecedor, custo e contrato aprovados |
| Chatbot com IA no WhatsApp | Decisão C3 do M11 | Fica no M11, modo C |
| Ler a foto da carteirinha de outro local | Mandaria dado de saúde a terceiros | **Fora**, sem base legal e sem contrato |
| Previsão de demanda | A estatística da 3.2 resolve sem IA | Sem IA |

## 4. Fora do escopo

- Editor livre de regras ("quando X, faça Y").
- Qualquer ação automática que mexa em dinheiro, estoque ou dado de paciente sem uma pessoa decidir: a rotina só avisa ou prepara um rascunho.
- Mensagens ao paciente: M07 e M11 (WhatsApp oficial).
- O painel e os relatórios: M12.

## 5. Segurança e LGPD

- **Avisos:** tabela com `tenant_id`, RLS forçado, as duas listas de limpeza e a matriz de RLS. Cada pessoa lê só os próprios avisos. As rotas entram na matriz de isolamento.
- **Configuração das rotinas:** permissão nova só de rede (Administrador), com auditoria de cada mudança.
- **Rotinas:** por rede, pela `job_tenant_ids()`. Sem leitura entre redes e com chave contra repetição, para não duplicar se o servidor reiniciar.
- **Sugestão de compra:** só números; o rascunho leva o autor real e passa pelas alçadas.
- **IA externa (se aprovada):**
  - **nenhum dado de paciente** no prompt;
  - o texto livre da pergunta passa pelo filtro de CPF, telefone e e-mail;
  - contrato de operador com o fornecedor e cuidado com a transferência internacional (LGPD, art. 33);
  - registro de cada uso sem o texto da pergunta: quem, quando, qual relatório e o custo;
  - teto de uso por mês configurável.
- **Logs:** nada da pergunta nem da resposta da IA nos logs (`REDACT_PATHS`).

## 6. Integrações e custos

| Item | Custo | Quem decide |
|---|---|---|
| Central de avisos, sugestões e rotinas | Nenhum: roda no servidor que já existe | — |
| Aviso por e-mail | Pede um serviço de envio: o e-mail do domínio (Hostinger) ou um serviço pago | O proprietário (M14-4) |
| IA para os relatórios | Custo por uso, cobrado pelo fornecedor. Fornecedor e orçamento a apresentar antes de contratar | O proprietário (M14-3) |
| Dependência nova | Nenhuma para a parte sem IA. A IA pediria o SDK do fornecedor, pelas regras do `pnpm-workspace.yaml` | O Claude, com a autorização do proprietário |

## 7. Ordem sugerida

Depois do M10, porque a sugestão de transferência e as transferências a chegar entram na sugestão de compra.

## 8. Decisões do proprietário

| # | Tema | Recomendação |
|---|---|---|
| M14-1 | O que entra na primeira entrega | Central de avisos, sugestão de compra e as rotinas prontas |
| M14-2 | Sugestão de compra | Lista com a conta e o botão "Criar rascunho do pedido"; o Gerente revisa e o pedido segue as alçadas |
| M14-3 | IA externa (paga) | **Não agora.** Reavaliar com o modo C do M11. "Pergunte aos relatórios" fica desenhado |
| M14-4 | Canal dos avisos | **Só dentro do sistema** (o sino), sem custo |

### 8.1 Respostas do proprietário (29/11/2026)

| # | Decisão |
|---|---|
| M14-1 | **Central de avisos, sugestão de compra e rotinas prontas** na primeira entrega. As tarefas da unidade ficam de fora |
| M14-2 | **O botão cria o rascunho**: o Gerente escolhe as linhas e o pedido segue as alçadas |
| M14-3 | **IA externa não agora.** O "Pergunte aos relatórios" fica só desenhado (3.4), para reavaliar com o modo C do M11 |
| M14-4 | **Só dentro do sistema** (o sino), sem e-mail |

## 9. Plano provisório

Números das tarefas e versão dos contratos definidos na hora da junção.

| Passo | Quem | O quê |
|---|---|---|
| Fase B | Claude | ADR-0025 (proposto em 29/11): avisos calculados na hora pelos alertas dos módulos, sem rotina gravando; só o "visto" por pessoa e a configuração das rotinas em tabela. Depois, contratos e migração |
| M14a | Claude | Rotina dos avisos, leitura e marcação, configuração das rotinas |
| M14b | Claude | Sugestão de compra e o rascunho do pedido |
| Telas | Codex | Sino e lista de avisos, sugestão de compra, configuração das rotinas |
| Integração | Claude | Fachadas na API real, E2E de ponta a ponta e o roteiro no README |

### 9.1 M14a e M14c: como ficou (29/11/2026, contratos 0.28.0 provisório, ADR-0025 aceito)

- **Leitura na hora:** `GET /notifications?unitId` junta os alertas do estoque (`stock.read`), do financeiro (`finance.read`) e de vendas e caixa (`sales.read`) da pessoa na unidade. Cada aviso tem a chave `módulo:tipo:entidade`, a mensagem pronta (sem pessoas), a gravidade, a data, a entidade e o "visto". Os não vistos vêm primeiro.
- **"Visto":** `POST /notifications/seen` grava as marcas da própria pessoa em `notification_seen`. O `sl_app` só inclui; a limpeza operacional apaga as marcas com mais de 90 dias por `cleanup_seen_notifications()`.
- **Rotinas prontas:**
  - `GET` e `PUT /notification-settings`, com `admin.settings.manage` (só de rede) e auditoria (`notifications.settings_updated`);
  - as rotinas: temperatura sem registro, lote perto do vencimento (1 a 90 dias, padrão 30), transferência a receber, dose de pacote atrasada, título vencido e caixa aberto de um dia anterior;
  - a desligada some para a rede inteira.
- **Banco:** migração `20261129140000_m14_central_de_avisos`. As duas tabelas estão nas listas de limpeza e na matriz de RLS, e as quatro rotas na matriz de isolamento.
- **Testes:**
  - `test/notifications/notifications.e2e.test.ts` (2 casos);
  - desempenho em `test/perf/notifications.perf.test.ts`: p95 de 30 ms com 9 avisos, numa meta de 500 ms;
  - a suíte da API inteira com 1.286 de 1.286.
- **Telas:** T-0052 aprovada (`.ai/reports/T-0052-review.md`): o sino na barra de cima, `/avisos` e `/configuracoes/avisos`. O web passou nos 2.491 testes, o E2E com dados simulados ficou verde e o de ponta a ponta deu 12 de 12.
- **Visto só da pessoa, também no banco:** a política restritiva `own_user_only` (migração `20261129141000`), testada em `notifications.e2e`.
- **Ficam para depois:** o rascunho de compra semanal (depende do M14b) e os títulos "vencendo em N dias" (consulta nova no financeiro).

### 9.2 M14b: como ficou (29/11/2026, contratos 0.28.1 provisório)

- **Rota:** `GET /purchase-suggestions?unitId&coverageDays`, com `purchases.write` na unidade; a cobertura vai de 7 a 180 dias, padrão 30.
- **Conta, por vacina ativa:**
  - consumo do razão nos últimos 90 dias × cobertura;
  - mais as doses agendadas na cobertura, as vendidas sem agendamento e o mínimo;
  - menos o disponível (físico menos bloqueado, nos lotes não vencidos), os pedidos em aberto (submetidos, aprovados, enviados ou em recebimento, menos o já recebido) e as transferências em trânsito para a unidade;
  - nunca negativa. Também traz as embalagens de cada apresentação ativa.
- **Rascunho do pedido:** a tela cria pela rota de pedidos de sempre (`POST /purchase-orders`). O Gerente é o autor e as alçadas não mudam; nada é aprovado nem enviado sozinho.
- **Testes:** `test/supplies/purchase-suggestions.e2e.test.ts` (2 casos), a rota na matriz de isolamento e a suíte da API com 1.289 de 1.289.
- **Telas:** na T-0054, com o Codex, se a cota permitir; senão, depois da junção com o financeiro.
