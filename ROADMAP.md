# Roadmap — SAÚDE LIVRE CRM

Cada etapa percorre as fases A–J (ver `CLAUDE.md`) e **só começa com aprovação do proprietário**.

| Etapa | Entrega | Módulos | Status |
|---|---|---|---|
| 0 | Fundação | Repositório, monorepo, CI, Docker, protocolo `.ai`, esqueletos da API e do web, design system + App Shell (T-0001) | ✅ **Homologada em 06/11/2026** |
| 1 | Núcleo | 01 Núcleo administrativo (+ base de 10 Multiunidade): tenants, CNPJs, unidades, usuários, papéis/permissões, login + MFA, sessões, auditoria, seletor de unidade | ✅ **Homologada em 12/11/2026** (`.ai/architecture/M01-nucleo-administrativo.md`; roteiro de teste no `README.md`, "Testar o Módulo 01 sozinho") |
| 2 | Pessoas | 02 Pacientes e clientes (responsável legal, deduplicação por CPF, consentimentos) | ✅ **Homologada em 12/11/2026** (`.ai/architecture/M02-pacientes-clientes.md`, ADR-0009; roteiro de teste no `README.md`, "Testar o Módulo 02 sozinho") |
| 3 | Suprimentos | 03 Fornecedores e compras + 04 Estoque de vacinas (NF, recebimento, lotes/validade, FEFO, perdas, bloqueios) | ✅ **Homologada em 13/11/2026** (`.ai/architecture/M03-M04-suprimentos-estoque.md`, ADR-0010; revisão final em `.ai/reports/etapa3-revisao-final.md`; roteiro de teste no `README.md`, "Testar a Etapa 3 sozinho") |
| 4 | Comercial | 05 Vendas e frente de caixa + 06 Financeiro (base), com **empresas clientes** (vacinação in company: contrato, preço e faturamento; decisão 2 do M02). Dividida em **4a** (vendas, caixa, pagamentos, devoluções, livro-razão e recebíveis do balcão) e **4b** (empresas e contratos, contas a receber e a pagar, notas do M04, fluxo de caixa), cada uma com homologação | 🔨 **Fases A–C aprovadas em 14/11/2026** (`.ai/architecture/M05-M06-vendas-financeiro.md`, 27 decisões). **4a homologada em 14/11/2026**; a seguir, a 4b |
| 5 | Clínico | 07 Agendamentos + 08 Registro de aplicações | 🏗️ **M08 em arquitetura:** Fase A e decisões D1–D7 aprovadas em 21/11/2026, Fase B e ADR-0013 propostos (`.ai/architecture/M08-aplicacoes.md`). **M07 desde 23/11/2026:** decisões AG1–AG7 respondidas (confirmação automática pelo WhatsApp oficial, com emissor simulado até a contratação; domicílio incluído na parte M07b). **M07a com Fase B, ADR-0018 e ADR-0019 e a API (C-20, contratos 0.13.0)** em 23/11/2026: grade, agenda, reserva de estoque a 7 dias, chegada, falta, venda na chegada, lista de pendências e o canal do WhatsApp simulado; telas na T-0028, aprovadas em 24/11/2026. AG8–AG10 respondidas em 24/11/2026; o M07b espera a conferência do RT (`.ai/architecture/M07-agendamentos.md`) |
| 6 | Pacotes | 09 Pacotes de vacinação | 🏗️ **Em arquitetura** desde 22/11/2026: Fase A e decisões P1–P7 aprovadas (`.ai/architecture/M09-pacotes.md`); termo do pacote com o jurídico, nota fiscal com o contador |
| 7 | Rede | 10 Gestão multiunidade (transferências, aplicação em outra unidade, repasses) | — |
| 8 | Gestão | 12 Dashboard e relatórios | — |
| ★ | **Substituição do ERP atual** | Migração do SuaERPWeb (inventário desde a etapa 2; virada por unidade após 1–6 homologadas; rollback com ERP antigo em modo leitura) | 🏗️ **Importador de pacientes (MIG-01) em arquitetura** desde 25/11/2026: fases A–C propostas (`.ai/architecture/MIG-01-importacao-pacientes.md`, ADR-0020 proposto), aguardando as decisões D1–D9. Testes só com dados fictícios; a base real espera a produção e os requisitos da LGPD abaixo |
| 9 | Relacionamento | 11 CRM comercial (LGPD + regras de publicidade em saúde) | 🏗️ **Modo A em arquitetura** desde 22/11/2026 (`.ai/architecture/M11-chatbot.md`, seção 3.1, decisões C9–C12): lista de contatos da recepção pelo cartão de vacinas. O uso das ofertas espera o termo aprovado pelo jurídico; o modo B (WhatsApp), as decisões C1, C5, C6 e C8 |
| 10 | Fiscal | 13 Fiscal e contábil (NFS-e, integração contábil) | 🔎 **Em análise** desde 21/11/2026 (`.ai/architecture/M13-fiscal.md`, decisões F1–F7, com o contador) |
| 11 | Inteligência | 14 Automações e IA | — |
| 12 | Plataforma | 15 Administração SaaS | — |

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
