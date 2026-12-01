# Roadmap — SAÚDE LIVRE CRM

Cada etapa percorre as fases A–J (ver `CLAUDE.md`) e **só começa com aprovação do proprietário**.

## Situação em 28/11/2026

Legenda: ✅ homologada pelo proprietário · 🔨 implementada (código, testes e telas), esperando homologação · 🏗️ em arquitetura ou em construção · ⏳ pendente de decisão ou de terceiros · — não iniciada.

- **Homologado:** Fundação e Etapas 1 a 3 (M01 a M04) e a Etapa 4a (M05 e a base do M06). Todos estão na `main`.
- **Implementado, esperando homologação:**
  - Etapa 4b e a revisão do financeiro (C-22a e C-22b);
  - M08 e M07a;
  - M09 completo;
  - M11 modo A;
  - parte do M13 (fila, emissor simulado e certificado A1).
- **Integração:** o `develop` de 28/11 (15ff125) junta pacotes, financeiro e certificado A1. Testes: contratos 212, web 2.082, API 1.162, E2E 247 e de ponta a ponta 60.
- **Percentual estimado.** Peso igual por módulo: 15 módulos, mais a Fundação e a migração do ERP, somam 17 partes. O valor de cada parte é estimado pelo Claude:
  - **implementado:** cerca de **61%** (10,5 de 17);
  - **homologado:** cerca de **35%** (6 de 17).
  - O que falta pesa mais em integrações externas, que dependem de contratação, certificado ou jurídico: WhatsApp oficial, emissor nacional, RNDS real e a migração do SuaERPWeb.

| Parte | Peso | Situação |
|---|---|---|
| Fundação, M01 a M05 | 6 | ✅ homologadas |
| M06 Financeiro | 0,9 | 🔨 4b e revisão implementadas; faltam as telas da revisão (T-0033) e a homologação |
| M07 Agendamentos | 0,6 | 🔨 M07a; ⏳ M07b e o WhatsApp oficial |
| M08 Aplicações | 0,9 | 🔨 implementado |
| M09 Pacotes | 0,95 | 🔨 implementado; ⏳ P8, P10 e o termo |
| M10 Multiunidade | 0,2 | 🏗️ Fase A e decisões M10-1 a M10-7 aprovadas em 29/11; API da transferência entre unidades (M10a, ADR-0024) e da dose avulsa e do pagamento em outra unidade do mesmo CNPJ (M10b) feitas em 29/11; entre CNPJs (M10c, ADR-0030: chave da rede, repasse, extrato e fechamento mensal) em 01/12, numa branch sem merge e com as perguntas Q1 a Q4 ao proprietário; sem telas (partes adiantadas no M09) |
| M11 CRM | 0,35 | 🔨 modo A; ⏳ modos B e C |
| M12 Dashboard | 0,15 | 🏗️ painel gerencial em construção |
| M13 Fiscal | 0,5 | 🔨 fila, simulado e A1; ⏳ emissor nacional e contábil |
| M14 Automações e IA, M15 SaaS | 0 | 🏗️ Fase A e decisões aprovadas em 29/11 (M14-1 a M14-4, M15-1 a M15-4) |
| Migração do SuaERPWeb | 0,15 | 🔨 cadastro de pacientes: comando `patients:import` pronto (ADR-0023, 28/11); a carga na produção espera os pré-requisitos de dados reais (`infra/production/importar-pacientes.md`). Importação das planilhas de pacientes e de fornecedores pela tela (ADR-0033, 01/12; a tela na T-0057): os pacientes só com `DATA_ENVIRONMENT=real` |

| Etapa | Entrega | Módulos | Status |
|---|---|---|---|
| 0 | Fundação | Repositório, monorepo, CI, Docker, protocolo `.ai`, esqueletos da API e do web, design system + App Shell (T-0001) | ✅ **Homologada em 06/11/2026** |
| 1 | Núcleo | 01 Núcleo administrativo (+ base de 10 Multiunidade): tenants, CNPJs, unidades, usuários, papéis/permissões, login + MFA, sessões, auditoria, seletor de unidade | ✅ **Homologada em 12/11/2026** (`.ai/architecture/M01-nucleo-administrativo.md`; roteiro de teste no `README.md`, "Testar o Módulo 01 sozinho") |
| 2 | Pessoas | 02 Pacientes e clientes (responsável legal, deduplicação por CPF, consentimentos) | ✅ **Homologada em 12/11/2026** (`.ai/architecture/M02-pacientes-clientes.md`, ADR-0009; roteiro de teste no `README.md`, "Testar o Módulo 02 sozinho") |
| 3 | Suprimentos | 03 Fornecedores e compras + 04 Estoque de vacinas (NF, recebimento, lotes/validade, FEFO, perdas, bloqueios) | ✅ **Homologada em 13/11/2026** (`.ai/architecture/M03-M04-suprimentos-estoque.md`, ADR-0010; revisão final em `.ai/reports/etapa3-revisao-final.md`; roteiro de teste no `README.md`, "Testar a Etapa 3 sozinho") |
| 4 | Comercial | 05 Vendas e frente de caixa + 06 Financeiro (base), com **empresas clientes** (vacinação in company: contrato, preço e faturamento; decisão 2 do M02). Dividida em **4a** (vendas, caixa, pagamentos, devoluções, livro-razão e recebíveis do balcão) e **4b** (empresas e contratos, contas a receber e a pagar, notas do M04, fluxo de caixa), cada uma com homologação | ✅ **4a homologada em 14/11/2026** (vendas, caixa, pagamentos, devoluções, livro-razão e recebíveis). 🔨 **4b implementada**, falta a homologação: empresas e contratos, contas a pagar e a receber, notas do M04, fluxo de caixa, aprovações e teto acumulado (até 21/11). 🔨 **Revisão do financeiro de 27/11** (`.ai/architecture/M06-revisao-financeiro.md`, decisões 34 a 41): receita extra e estorno no caixa (C-22a), receita recebida, despesa já paga e despesa fixa (C-22b) implementadas em 28/11; as telas (T-0033) esperam a liberação |
| 5 | Clínico | 07 Agendamentos + 08 Registro de aplicações | 🔨 **Implementada, falta a homologação.** **M08 Registro de aplicações** (ADR-0013): aplicação com triagem, lote e estorno, cartão de vacinas, doses de outro local e consulta de CPF (até 22/11). **M07a Agendamentos** (ADR-0018 e ADR-0019): grade, agenda do dia e da semana, reserva de estoque a 7 dias, chegada, falta, venda na chegada, pendências, WhatsApp **simulado** (T-0028) e a próxima dose para a Recepção (T-0031, 27/11). ⏳ **M07b (domicílio)**: AG8–AG10 respondidas em 24/11; espera a conferência do RT. O WhatsApp oficial espera a contratação (custo, decisão do proprietário) |
| 6 | Pacotes | 09 Pacotes de vacinação | 🔨 **Implementada em 28/11/2026, falta a homologação** (`.ai/architecture/M09-pacotes.md`, ADR-0016): catálogo com versões, termo do pacote, venda, aplicação paga, troca de vacina, cancelamento com devolução (P4), condições do modelo, prazo e uso entre unidades, "Meus pacotes", relatórios, demanda para as compras e envio à RNDS **simulado** (C-18 a C-28; telas T-0027 e T-0036). Aceite do pedido 10 de 10. Pendentes: P8 (lista do SuaERPWeb), P10 (contador) e o termo aprovado pelo jurídico |
| 7 | Rede | 10 Gestão multiunidade (transferências, aplicação em outra unidade, repasses) | 🏗️ **Fase A feita em 29/11/2026** (`.ai/architecture/M10-multiunidade.md`), decisões M10-1 a M10-7 aprovadas: transferência com conferência cega, dose avulsa e pagamento em outra unidade do mesmo CNPJ e, a pedido do proprietário, o fluxo entre CNPJs já (NF-e de transferência obrigatória, repasse pelo custo do lote + taxa e títulos no fim do mês, com a chave da rede desligada até o contador). Partes adiantadas no M09: o uso do pacote e a agenda entre unidades |
| 8 | Gestão | 12 Dashboard e relatórios | 🏗️ **Painel gerencial adiantado a pedido do proprietário** (27/11/2026; decisões 38 a 40 em `.ai/architecture/M06-revisao-financeiro.md`): no Dashboard, com permissão própria, competência e caixa, comparação e detalhamento; em construção na frente 3 da revisão do financeiro. Já existem o resumo de vendas, os alertas e os cartões do painel. A exportação de planilhas continua aqui |
| ★ | **Substituição do ERP atual** | Migração do SuaERPWeb (inventário desde a etapa 2; virada por unidade após 1–6 homologadas; rollback com ERP antigo em modo leitura) | — |
| 9 | Relacionamento | 11 CRM comercial (LGPD + regras de publicidade em saúde) | 🔨 **Modo A implementado, falta a homologação** (`.ai/architecture/M11-chatbot.md`, ADR-0017, C9–C12): lista de contatos da recepção pelo cartão de vacinas (doses compradas e oportunidades), registro do contato sem texto livre e histórico (telas T-0026, 27/11). O uso das ofertas espera o termo aprovado pelo jurídico. ⏳ Modos B e C (WhatsApp e chatbot com IA): decisões C1, C5, C6 e C8 |
| 10 | Fiscal | 13 Fiscal e contábil (NFS-e, integração contábil) | 🔨 **Em construção** (`.ai/architecture/M13-fiscal.md`, ADR-0015 e ADR-0020; decisões F1–F7): configuração por CNPJ, NFS-e na fila quando a venda fica paga, emissor **simulado** e telas (T-0024), até 22/11. **Certificado A1 cifrado por CNPJ** (C-21a, 28/11). **DPS v1.01 montada e assinada, com a configuração do emissor nacional por CNPJ** (C-21b, 29/11). **Adaptador do emissor nacional** (C-21c, 29/11, testado contra uma Sefin falsa). **Exportação contábil mensal por CNPJ** (C-35, 01/12, ADR-0032; as telas na T-0055). ⏳ Primeiro envio à Produção Restrita, com o A1 e o OK do proprietário e do contador. A emissão real em produção só depois da homologação do proprietário |
| 11 | Inteligência | 14 Automações e IA | 🏗️ **Fase A feita em 29/11/2026** (`.ai/architecture/M14-automacoes-ia.md`), decisões M14-1 a M14-4 aprovadas: central de avisos no sistema, sugestão de compra com rascunho pelo botão e rotinas prontas. IA externa não agora |
| 12 | Plataforma | 15 Administração SaaS | 🏗️ **Fase A feita em 29/11/2026** (`.ai/architecture/M15-administracao-saas.md`), decisões M15-1 a M15-4 aprovadas: redes criadas pela equipe, e-mail por rede, comandos no servidor e marca por rede. Sem cobrança |

## Decisões de negócio pendentes (bloqueiam etapas futuras)

- Escopo do MVP e ordem final dos módulos.
- Regra de repasse financeiro entre unidades (venda em A, aplicação em B), recebimento em outra unidade e transferência entre CNPJs — etapa 7 (decisão 5 da Etapa 4).
- ~~**NFS-e antes da virada do ERP** (decisão 16 da Etapa 4)~~ **Resolvida em 21/11/2026:** o SuaERPWeb emite hoje, então a NFS-e (M13) vem antes da virada (★), pelo emissor nacional, na emissão no pagamento (`.ai/architecture/M13-fiscal.md`, seção 4).
- Base legal para a empresa cliente receber a lista nominal dos funcionários vacinados (decisão 10 da Etapa 4) — assessoria jurídica, antes do M08.
- ~~Regra de validade das doses compradas e de crédito do cliente (decisões 4 e 15 da Etapa 4)~~ **Decidida em 22/11/2026** (M09, P3 e P5): as doses não vencem e não há crédito do cliente por ora. O jurídico valida o termo do pacote.
- Responsável técnico confirmar faixas de conservação, frequência do registro de temperatura, procedimento de perdas e descarte (RDC 197/2017 e 222/2018) — antes da homologação da etapa 3.
- Contador confirmar o que compõe o custo de aquisição da vacina (frete, seguro, IPI, ICMS-ST) — antes da homologação da etapa 3.
- Responsável técnico/jurídico para RDC ANVISA 197/2017, RNDS/SI-PNI, retenção de registros, publicidade em saúde e RIPD/LGPD — antes da etapa 5.
- Documentos da assessoria jurídica para a LGPD — antes de qualquer uso com dados reais:
  - textos dos termos de consentimento;
  - aviso de privacidade;
  - acordo entre os CNPJs do grupo, que são controladores do cadastro único (decisão 9 do M02);
  - encarregado (DPO), RIPD, política de retenção e fluxo dos direitos do titular (exportação, anonimização; LGPD art. 18).
- Ligar o **"Exigir MFA de todos os usuários"** em Configurações (decisão 8 do M02) — antes de qualquer uso com dados reais de pacientes.
- Exportações e portabilidade de dados do fornecedor do SuaERPWeb — antes do marco ★.
- Medir de novo a busca de pacientes por nome com o tamanho real da base do SuaERPWeb; acima de ~500 mil pessoas, aplicar o plano B da seção 3.3 do M02 — antes do marco ★.
- Unificação completa de cadastros duplicados (com vendas, aplicações e pacotes; o M02 traz a versão simples) — antes do marco ★.
- Ambiente de homologação/produção (local, provedor, topologia do proxy para o `TRUST_PROXY`) e orçamento de serviços externos — antes de qualquer uso com dados reais.
- Identidade visual oficial (logo, tipografia, confirmação da paleta).
