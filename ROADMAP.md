# Roadmap — SAÚDE LIVRE CRM

Cada etapa percorre as fases A–J (ver `CLAUDE.md`) e **só começa com aprovação do proprietário**.

## Situação em 02/12/2026

Legenda: ✅ homologada pelo proprietário · 🔨 implementada e publicada (código, testes e telas), esperando homologação · 🏗️ em arquitetura ou em construção · ⏳ pendente de decisão ou de terceiros · — não iniciada.

- **Homologado:** Fundação, M01 a M04 e a Etapa 4a (M05 e a base do M06), na `main` desde 14/11/2026.
- **Implementado e publicado no ccasaude.com, esperando homologação:**
  - Etapa 4b e a revisão do financeiro (frentes 1 e 2, com o "Alterar" e "Excluir" em todas as telas);
  - M07a com o calendário e o link `.ics`;
  - M08, com o envio ao DataSUS simulado;
  - M09 completo;
  - M10 inteiro (transferência, dose e pagamento em outra unidade, acerto entre CNPJs);
  - M11 modo A;
  - M12 (painel gerencial e relatórios em tabela);
  - M13 até a exportação contábil (o emissor nacional só testado contra uma Sefin falsa);
  - M14 (avisos, rotinas prontas e sugestão de compra);
  - M15 sem a eliminação da rede;
  - a importação de planilhas e a redefinição de senha por e-mail.
- **Roteiros de homologação:** 12 roteiros em [`docs/homologacao/`](docs/homologacao/README.md), com a preparação do ambiente local, a ordem sugerida e como registrar o "homologado".
- **Falhas achadas ao escrever os roteiros:**
  - a tela de aplicação não acha a dose vendida em outra unidade, o que trava o teste de aceite 5 do M09 e a aplicação do M10;
  - o Aplicador não aplica em menor de idade.

  As duas estão em "Técnico", abaixo. A homologação desses passos espera a correção.
- **Integração:** `develop` 8154548 (02/12), contratos 0.36.0, publicado pela release 3e04847 da `main`. A última verificação completa (T-0061) teve: contratos 289, web 2.915, API 1.463 (30 ignorados), E2E com mocks 278 e a fila de ponta a ponta com 30 de 30.
- **Percentual estimado.** O método é o mesmo de 28/11: 15 módulos, a Fundação e a migração do ERP somam 17 partes de peso 1. Em cada parte, o Claude estima a fração implementada e a homologada (de 0 a 1):
  - **implementado:** cerca de **81%** (13,8 de 17; era 61%, ou 10,5, em 28/11);
  - **homologado:** cerca de **35%** (6 de 17), sem mudança desde 14/11;
  - com os 12 roteiros homologados, o homologado chega perto do implementado, a cerca de 81%.
  - O que falta pesa mais em terceiros: o WhatsApp oficial, o credenciamento na RNDS, a emissão real da NFS-e, o jurídico, o responsável técnico, o contador e a virada do SuaERPWeb.

| Parte | Implementado | Homologado | Situação em 02/12/2026 |
|---|---|---|---|
| Fundação | 1 | 1 | ✅ 06/11 |
| M01 Núcleo administrativo | 1 | 1 | ✅ 12/11. Acréscimos esperando homologação: o mesmo e-mail em várias redes (M15b, roteiro 10) e a redefinição de senha por e-mail (ADR-0035, roteiro 12) |
| M02 Pacientes e clientes | 1 | 1 | ✅ 12/11. Acréscimo esperando: a consulta de CPF simulada (ADR-0012, roteiro 02); a real depende do Serpro |
| M03 Fornecedores e compras | 1 | 1 | ✅ 13/11. Acréscimos esperando: a planilha de fornecedores (roteiro 11) e a sugestão de compra (roteiro 08) |
| M04 Estoque de vacinas | 1 | 1 | ✅ 13/11 |
| M05 Vendas e caixa | 1 | 1 | ✅ 14/11 (Etapa 4a) |
| M06 Financeiro | 0,95 | 0 | 🔨 4b e a revisão (caixa, receitas, despesas, despesa fixa, estornos, "Alterar" e "Excluir"); roteiro 01. Faltam: o reparcelamento (decisão 33), o estorno da linha de ajuste da maquininha (D12), o cancelamento por origem no banco e o campo do limite da receita extra na tela |
| M07 Agendamentos | 0,7 | 0 | 🔨 M07a, o calendário do mês e o link `.ics`; roteiro 03. ⏳ M07b (domicílio, espera o RT) e o WhatsApp oficial |
| M08 Aplicações | 0,9 | 0 | 🔨 aplicação com triagem, cartão de vacinas, doses de outro local, situação vacinal, envio ao DataSUS simulado (o transmissor RIA-R 2.0 está pronto e desligado); roteiro 02. Faltam: a falha do Aplicador no menor, o ESAVI, o frasco multidose, os alertas de intervalo e de idade e a configuração da triagem (com o RT). ⏳ credenciamento na RNDS |
| M09 Pacotes | 0,9 | 0 | 🔨 completo, com os 10 testes de aceite automatizados; roteiro 05. Falta a falha da aplicação em outra unidade autorizada (teste de aceite 5 pela tela). ⏳ P8, P10 e o termo pelo jurídico |
| M10 Multiunidade | 0,8 | 0 | 🔨 M10a, M10b e M10c, com as telas; roteiro 06. Faltam: a falha da aplicação em outra unidade, a sugestão de transferência, o relatório "Doses entre unidades", os avisos na agenda, na aplicação e no caixa e o acerto no painel. ⏳ contador e acordo entre os CNPJs para ligar a chave da rede |
| M11 CRM | 0,35 | 0 | 🔨 modo A; roteiro 04. ⏳ modos B e C (decisões C1, C5, C6 e C8 e o WhatsApp oficial) e o termo pelo jurídico |
| M12 Dashboard e relatórios | 0,6 | 0 | 🔨 painel gerencial por competência e 9 relatórios com CSV e impressão; roteiro 09. Faltam: os relatórios gerenciais REL-10 a REL-16, a exportação do fluxo de caixa, o caixa por unidade e os cartões no painel e os blocos do dia (G9). ⏳ os regulatórios REL-20 a REL-23 (modelos do RT) |
| M13 Fiscal | 0,8 | 0 | 🔨 fila, emissor simulado, A1 cifrado, DPS assinada, adaptador nacional, XML e DANFSe e exportação contábil; roteiro 07. Faltam: o cancelamento automático na devolução, a nota da fatura da empresa cliente, o resumo fiscal do mês, o XML do evento de cancelamento e o fechamento do mês. ⏳ A1 real, códigos do contador, Produção Restrita e produção |
| M14 Automações e IA | 0,75 | 0 | 🔨 central de avisos, rotinas prontas e sugestão de compra; roteiro 08. Faltam: o rascunho de compra semanal, os títulos "vencendo em N dias" e a sugestão de transferência. A IA (M14d) está fora por decisão (M14-3) |
| M15 Administração SaaS | 0,75 | 0 | 🔨 comandos da plataforma, exportação da rede, e-mail por rede, marca e limites; roteiro 10. Faltam: a eliminação da rede encerrada (ADR-0034, em revisão), o usuário de suporte com prazo, o E2E com duas redes e o aviso da suspensão na sessão aberta. A cobrança está fora do escopo |
| Migração do SuaERPWeb | 0,3 | 0 | 🔨 comando `patients:import` (ADR-0023) e importação de planilhas pela tela (ADR-0033, roteiro 11). ⏳ carga dos dados reais, P8, exportações do fornecedor, unificação completa dos duplicados e virada por unidade |
| **Total** | **13,8 de 17 (81%)** | **6 de 17 (35%)** | |

| Etapa | Entrega | Módulos | Status |
|---|---|---|---|
| 0 | Fundação | Repositório, monorepo, CI, Docker, protocolo `.ai`, esqueletos da API e do web, design system + App Shell (T-0001) | ✅ **Homologada em 06/11/2026** |
| 1 | Núcleo | 01 Núcleo administrativo (+ base de 10 Multiunidade): tenants, CNPJs, unidades, usuários, papéis/permissões, login + MFA, sessões, auditoria, seletor de unidade | ✅ **Homologada em 12/11/2026** (`.ai/architecture/M01-nucleo-administrativo.md`; roteiro no `README.md`, "Testar o Módulo 01 sozinho"). Acréscimos esperando homologação: a redefinição de senha por e-mail (ADR-0035, 02/12; roteiro 12) e o cartão CNPJ com o endereço da unidade (ADR-0022, 28/11; roteiro 10) |
| 2 | Pessoas | 02 Pacientes e clientes (responsável legal, deduplicação por CPF, consentimentos) | ✅ **Homologada em 12/11/2026** (`.ai/architecture/M02-pacientes-clientes.md`, ADR-0009; roteiro no `README.md`, "Testar o Módulo 02 sozinho") |
| 3 | Suprimentos | 03 Fornecedores e compras + 04 Estoque de vacinas (NF, recebimento, lotes/validade, FEFO, perdas, bloqueios) | ✅ **Homologada em 13/11/2026** (`.ai/architecture/M03-M04-suprimentos-estoque.md`, ADR-0010; roteiro no `README.md`, "Testar a Etapa 3 sozinho") |
| 4 | Comercial | 05 Vendas e frente de caixa + 06 Financeiro, com as empresas clientes. Dividida em **4a** (vendas, caixa, pagamentos, devoluções, livro-razão e recebíveis do balcão) e **4b** (empresas e contratos, contas a receber e a pagar, notas do M04, fluxo de caixa) | ✅ **4a homologada em 14/11/2026**. 🔨 **4b** (até 21/11) e a **revisão do financeiro** (`.ai/architecture/M06-revisao-financeiro.md`, decisões 34 a 41: C-22, T-0033, C-23, T-0034, T-0049 e T-0051, até 29/11) implementadas; **roteiro 01**. A frente 3 da revisão, o painel gerencial, está na etapa 8 |
| 5 | Clínico | 07 Agendamentos + 08 Registro de aplicações | 🔨 **M08** (ADR-0013 e ADR-0014: aplicação, cartão de vacinas, doses de outro local, situação vacinal; envio ao DataSUS no modelo RIA-R 2.0, simulado, com o painel dos envios da T-0045) — **roteiro 02**. **M07a** (ADR-0018 e ADR-0019: grade, agenda, reserva a 7 dias, chegada, falta, pendências, WhatsApp simulado, próxima dose) e o **calendário** (mês e semana, link `.ics`, T-0058 e T-0060) — **roteiro 03**. ⏳ **M07b** (domicílio): AG8–AG10 respondidas em 24/11, espera a conferência do RT. O WhatsApp oficial espera a contratação |
| 6 | Pacotes | 09 Pacotes de vacinação | 🔨 **Implementada em 28/11/2026** (`.ai/architecture/M09-pacotes.md`, ADR-0016; telas T-0027, T-0036 e T-0043), com o aceite do pedido em 10 de 10 nos testes automáticos — **roteiro 05**. Pendentes: a falha da aplicação em outra unidade autorizada, P8, P10 e o termo pelo jurídico |
| 7 | Rede | 10 Gestão multiunidade (transferências, aplicação em outra unidade, repasses) | 🔨 **Implementada** (`.ai/architecture/M10-multiunidade.md`): M10a (ADR-0024) e M10b em 29/11, com as telas T-0046 e T-0047; M10c (ADR-0030; Q1 a Q4 respondidas em 01/12) com a tela T-0056 em 02/12 — **roteiro 06**. O fechamento do acerto só pode ser homologado a partir de 01/01/2027 (precisa de um mês encerrado) |
| 8 | Gestão | 12 Dashboard e relatórios | 🔨 **Relatórios** (ADR-0021: 9 relatórios, CSV e impressão; T-0040 a T-0043, 28/11) e **painel gerencial** (C-24, T-0053 e T-0060, até 02/12) — **roteiro 09**. Faltam os relatórios gerenciais REL-10 a REL-16 e, depois do RT, os regulatórios |
| ★ | **Substituição do ERP atual** | Migração do SuaERPWeb (inventário desde a etapa 2; virada por unidade após 1–6 homologadas; rollback com ERP antigo em modo leitura) | 🔨 Ferramentas da carga prontas: `patients:import` (ADR-0023) e a importação de planilhas pela tela (ADR-0033, T-0057) — **roteiro 11**. ⏳ A carga e a virada (ver abaixo) |
| 9 | Relacionamento | 11 CRM comercial (LGPD + regras de publicidade em saúde) | 🔨 **Modo A** (`.ai/architecture/M11-chatbot.md`, ADR-0017; telas T-0026 e a anulação do contato na T-0034) — **roteiro 04**. ⏳ Modos B e C (WhatsApp e chatbot): decisões C1, C5, C6 e C8 |
| 10 | Fiscal | 13 Fiscal e contábil (NFS-e, integração contábil) | 🔨 **Implementado até a exportação contábil** (`.ai/architecture/M13-fiscal.md`, ADR-0015, ADR-0020 e ADR-0032): fila e emissor simulado (T-0024), A1 cifrado, DPS v1.01 assinada, adaptador nacional testado contra uma Sefin falsa (T-0048), XML e DANFSe (T-0050) e "Exportar para o contador" (T-0055) — **roteiro 07**. ⏳ Primeiro envio à Produção Restrita, com o A1 e o OK do proprietário e do contador; a emissão real só depois da homologação |
| 11 | Inteligência | 14 Automações e IA | 🔨 **M14a, M14b e M14c** (`.ai/architecture/M14-automacoes-ia.md`, ADR-0025; telas T-0052 e T-0054) — **roteiro 08**. A IA externa fica fora (decisão M14-3) |
| 12 | Plataforma | 15 Administração SaaS | 🔨 **M15a a M15e** (`.ai/architecture/M15-administracao-saas.md`, ADR-0026 a ADR-0029 e ADR-0031; telas T-0059) — **roteiro 10**. 🏗️ A eliminação da rede encerrada (ADR-0034) está em revisão, sem junção. Sem cobrança |

## O que falta

### Depende do proprietário ou de terceiros

- **Homologação dos 12 roteiros** (`docs/homologacao/`): é o passo do proprietário em todas as partes 🔨 acima.
- **Jurídico (LGPD), antes de qualquer uso com dados reais:**
  - textos dos termos de consentimento, inclusive "Ofertas pelo histórico vacinal" (M11; minuta em `.ai/legal/termo-historico-vacinal-minuta.md`);
  - o termo do pacote (M09; minuta em `.ai/legal/termo-pacote-vacinas-minuta.md`);
  - aviso de privacidade;
  - acordo entre os CNPJs do grupo, que são controladores do cadastro único (decisão 9 do M02);
  - encarregado (DPO), RIPD, política de retenção e o fluxo dos direitos do titular (LGPD art. 18);
  - base legal da lista nominal dos funcionários vacinados para a empresa cliente (decisão 10 da Etapa 4);
  - base legal das mensagens do serviço sem consentimento (M07);
  - uso do preço nas ofertas, pelas regras de propaganda de imunobiológicos (decisão C7);
  - contrato SaaS e documentos da LGPD para uma rede de fora do grupo (M15-1).
- **Responsável técnico:**
  - a triagem, as linhas do cartão, as regras da situação vacinal e os códigos do SI-PNI (M08);
  - a vacinação em domicílio (M07b);
  - as regras sanitárias da transferência (tempo de trânsito, identificação da caixa e do termômetro, M10);
  - os modelos dos relatórios regulatórios (REL-20 a REL-23, M12);
  - as faixas de conservação, o registro de temperatura, as perdas e o descarte (RDC 197/2017 e 222/2018);
  - o ESAVI e o frasco multidose (M08).
- **Contador:**
  - P10 (nota e contabilidade do pacote);
  - o documento fiscal do acerto entre CNPJs e a palavra para ligar a chave da rede (M10c);
  - os códigos fiscais: serviço, NBS, CST, classificação, alíquotas da CBS e do IBS, série da DPS;
  - o OK para o primeiro envio à Produção Restrita;
  - o custo de aquisição da vacina (frete, seguro, IPI, ICMS-ST);
  - o formato da exportação contábil.
- **WhatsApp oficial:** contratação (custo a decidir), verificação da empresa na Meta, aprovação dos modelos e contrato de operador. Destrava a confirmação da agenda (M07) e os modos B e C do CRM.
- **Credenciamento na RNDS:** o CNES das unidades em nome da CCA, o certificado, o credenciamento no DATASUS (primeiro a homologação, depois a produção), o identificador do solicitante e a autorização do proprietário e do RT. Até lá, o envio fica simulado fora de produção e desligado nela.
- **Emissão real da NFS-e:** o certificado A1 real de cada CNPJ, enviado pela tela; os códigos do contador; o primeiro envio à Produção Restrita; e a liberação da produção depois dessa homologação.
- **Carga dos dados reais:** o ccasaude.com passou a ser a produção com dados reais em 01/12/2026, com banco e chaves novos. A carga dos pacientes e dos fornecedores do SuaERPWeb é feita pelo dono do servidor (`infra/production/carga-inicial.md` e `importar-pacientes.md`, ou pela tela de importação), com a decisão do proprietário sobre os adultos sem CPF válido, que ficam de fora.
- **Virada do SuaERPWeb (★):**
  - as exportações e a portabilidade dos dados com o fornecedor do SuaERPWeb;
  - P8 (a lista atual de pacotes);
  - a virada por unidade, com o ERP antigo em modo leitura, depois das etapas 1 a 6 homologadas.
- **Decisões do proprietário:**
  - C1 (canal e número), C5 (quem atende as respostas), C6 (limites de mensagens) e C8 (contratar a API do WhatsApp), para os modos B e C do M11;
  - o M07b (domicílio), que já tem AG8 a AG10 respondidas e espera o RT;
  - a contratação do Serpro para a consulta de CPF real;
  - o envio do logotipo da rede em **Configurações → Marca da rede**: sem ele, o cartão de vacinas e os recibos mostram o nome da rede;
  - a aprovação do logotipo pelo departamento de publicidade.

### Técnico

- **Falhas achadas ao escrever os roteiros (corrigir antes de homologar os passos afetados):**
  1. A fila de aplicação (`features/applications/queue.tsx`) busca as doses sem a pessoa, e a API só devolve a dose vendida em outra unidade quando a recebe (`sales.service.ts`, `dosesUsableAt`). Por isso a dose de pacote em unidade autorizada (M09 Q1) e a dose avulsa em outra unidade do mesmo CNPJ ou de outro CNPJ (M10-2 e M10c) são agendadas, mas não são aplicadas pela tela. Afeta o roteiro 05, passo 32, e o roteiro 06, passos 25 e 36 a 44.
  2. O fluxo da aplicação (`features/applications/flow.tsx`) lê a ficha do paciente para achar o responsável do menor, e o papel Aplicador não tem `patients.read`. O Aplicador não registra aplicação em menor. Afeta o roteiro 02, Parte E.
  3. A sessão aberta de uma rede suspensa cai em "Não foi possível carregar esta página": o web não trata `auth.tenant_suspended` (`lib/api/session-redirect.ts`).
  4. Textos da tela: "1 agendamentos", "1 vendas", "Quem fechou" com o código do usuário, os botões **Ações** dos consentimentos sem a finalidade, a marca de aprovação dispensada no título da despesa fixa, o sinal da baixa de conta a pagar, a exportação da rede que cita só o 7-Zip e a saída do `platform tenant-export`, que aponta "Administração > Exportação da rede".
- **Eliminação da rede encerrada (ADR-0034, M15-6):** está na branch `feature/claude-m15-eliminacao-da-rede`, sem junção. A terceira revisão deixou 19 achados (`.ai/reports/ADR-0034-revisao-3.md`, na branch). Para retomar:
  - o estado "encerrando", que congela a rede a partir do retrato;
  - o webhook pelo lacre;
  - a eliminação sem DDL;
  - o restante (seed, `admin:recover`, cargas e o lacre que reaproveita a exportação antiga);
  - o ensaio numa cópia da maior rede.

  A conferência da rede em cada transação das filas já entrou no `develop` em 01/12 (correção do ADR-0026). A tabela `password_reset_tokens` entra na eliminação.
- **Dependências com data:**
  - **12/12/2026:** trocar o aviso ignorado GHSA-ghv9-86vm-4v8m (cross-spawn, só no Windows) por um override 7.1.x no `pnpm-workspace.yaml`, quando a correção passar da idade mínima de 14 dias;
  - `node-forge` 1.4.4 (GHSA-w73w-hhm4-q25p, aviso baixo), quando passar da idade mínima.
- **Partes técnicas que faltam nos módulos:**
  - M06: o reparcelamento (decisão 33), o estorno da linha de ajuste da maquininha (D12), o cancelamento por origem no banco e o campo do limite da receita extra na tela;
  - M10: a sugestão de transferência, o relatório "Doses entre unidades", os avisos na agenda, na aplicação e no caixa e o acerto no painel;
  - M12: os relatórios REL-10 a REL-16, a exportação do fluxo de caixa, o caixa por unidade e os cartões no painel e os blocos do dia (G9);
  - M13: o cancelamento automático na devolução, a nota da fatura da empresa, o resumo fiscal do mês, o XML do evento de cancelamento e o fechamento do mês;
  - M14: o rascunho de compra semanal e os títulos "vencendo em N dias";
  - M15: o usuário de suporte com prazo, o tamanho de cada rede na listagem e o E2E com duas redes;
  - migração: a unificação completa dos cadastros duplicados, com vendas, aplicações e pacotes, e a nova medida da busca por nome com o tamanho real da base (acima de ~500 mil pessoas, o plano B da seção 3.3 do M02), antes do ★.
- **Varredura de segurança (HawkScan):** precisa da `HAWK_API_KEY`.
- **Limpeza:** as colunas legadas `users.failed_attempts`, `locked_until` e `last_failed_at`; o texto de ajuda do `catalog:import-vaccines`, que ainda fala em 26 vacinas (são 29).
- **Documentos:** alinhar as arquiteturas aos nomes do código (`DEVELOPMENT_STATUS.md`, "Situação em 02/12/2026") e o `infra/production/README.md`, que ainda descreve o ccasaude.com como homologação só com dados fictícios.

### Decisões já tomadas (para não reabrir)

- **NFS-e antes da virada do ERP** (decisão 16 da Etapa 4): resolvida em 21/11/2026 pelo emissor nacional, com a emissão no pagamento.
- **Validade das doses e crédito do cliente** (decisões 4 e 15 da Etapa 4): em 22/11/2026, as doses não vencem e não há crédito do cliente (M09, P3 e P5). O prazo de uso do pacote é por modelo (Q2, 28/11).
- **Repasse entre unidades e entre CNPJs** (decisão 5 da Etapa 4): M10-1 a M10-7 em 29/11/2026 e Q1 a Q4 do M10c em 01/12/2026.
- **M14 e M15:** M14-1 a M14-4 e M15-1 a M15-4 em 29/11/2026; M15-5 a M15-8 em 01/12/2026.
- **Catálogo:** em 22/11/2026, a raiva e os anticorpos contra o VSR entraram; a BCG ficou de fora.
- **Ambiente:** a VPS com Coolify (ccasaude.com), decidida em 27/11/2026, é a produção com dados reais desde 01/12/2026.
- **MFA:** em 01/12/2026, o proprietário decidiu deixar o MFA opcional na produção.
- **Identidade visual:** manual da marca e logotipo oficial (T-0019 e T-0020, 21/11/2026). Cada rede envia o próprio logotipo.
