# Roadmap — SAÚDE LIVRE CRM

Cada etapa percorre as fases A–J (ver `CLAUDE.md`) e **só começa com aprovação do proprietário**.

## Situação em 05/12/2026

Legenda: ✅ homologada pelo proprietário · 🔨 implementada e publicada (código, testes e telas), esperando homologação · 🏗️ em arquitetura ou em construção · ⏳ pendente de decisão ou de terceiros · — não iniciada.

- **Homologado:** Fundação, M01 a M04 e a Etapa 4a (M05 e a base do M06), na `main` desde 14/11/2026. Nenhum dos 12 roteiros foi homologado depois disso.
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
  - M15, com a eliminação da rede encerrada (ADR-0034), no ar desde 03/12;
  - a importação de planilhas e a redefinição de senha por e-mail.
- **Acréscimos de 03 e 04/12, no ar e esperando homologação:**
  - a lista completa de pacientes (ADR-0036);
  - a leitura de documentos em Contas a pagar (ADR-0037) e a da DANFE em foto ou PDF no recebimento do estoque, com
    o botão "Enviar a nota (XML, PDF ou foto)" (ADR-0037, etapa 2). A IA continua desligada no ar;
  - o "Adicionar" no cartão de vacinas (T-0064);
  - a conferência do estoque físico e o frasco multidose aberto (ADR-0038);
  - a consulta do CEP no cadastro do paciente e no da unidade (ADR-0039). O proprietário conferiu no ar em 05/12:
    o CEP preenche o endereço;
  - o login sem MFA no Firefox e a marca da Saúde Livre quando a rede não tem logotipo.
- **Acréscimos de 05/12:**
  - a mãe já cadastrada como responsável legal do menor (ADR-0040): a prévia e o "Ligar N mães" em Importar
    planilhas e a sugestão no cadastro do menor;
  - a consulta do CEP com a BrasilAPI, o ViaCEP e a AwesomeAPI ao mesmo tempo (ADR-0039), depois que a BrasilAPI
    passou a responder "não encontrado" para CEPs que existem;
  - o cadastro mais simples (T-0069): sem os consentimentos no cadastro novo, Contatos com Telefone, WhatsApp e E-mail
    e sem a unidade do cadastro nas telas;
  - "Confirmar por telefone" na lista de pendências da agenda enquanto o WhatsApp está desligado (melhoria A1 da
    análise do eAgenda, contratos 0.44.0);
  - a carteira de vacinas do adulto, igual ao modelo impresso da rede (T-0070, contratos 0.45.0). O modelo é
    "Infantil · Adulto", com a frente, a capa e o verso, e a impressão é em duas folhas.
- **Acréscimos de 06/12** (análise do eAgenda, pergunta E2: "A5 e A2"):
  - faltas e ocupação à vista (melhoria A5, ADR-0041, contratos 0.46.0, T-0071): a nota das faltas ao agendar,
    "Faltou: remarcar" nas pendências e a ocupação da grade no painel e no REL-05;
  - agendar o esquema inteiro (melhoria A2, ADR-0042, contratos 0.47.0, T-0072): a proposta das doses seguintes, pelo
    calendário ou pelo pacote, e a marcação de todas de uma vez.
- **O cadastro autoriza a comunicação (06/12, ADR-0043, contratos 0.48.0, T-0073):** sem consentimento na ficha nem
  termos em Configurações; as listas do CRM valem pelo cadastro, e só sai quem pediu para não receber.
- **Agenda automática, encaixe e fila (M07c, 08/12, ADR-0044, contratos 0.49.0, T-0074), fase 1 no ar desde 08/12 às
  16h54 (`producao` cf39d19b):**
  - horário padrão da rede sem cadastro (seg–sex 08–18, sáb 08–12, 30 min, 1 vaga) e a grade própria como exceção;
  - domingo e feriados (nacionais, de Alagoas e de Maceió, com a lei) sempre fechados;
  - encaixe no horário livre, extraordinário com autorização e demanda espontânea; fila com "em atendimento" e "saiu";
  - "Próximo horário disponível", indicadores do dia e a tela nova no estilo do Google Agenda (Codex, T-0074).
  - Fases 2 a 5 no ADR-0044 (profissional, transferência, prioridade legal, integrações, lembretes com o WhatsApp
    oficial e relatórios).
  - Escolher a vacina ao agendar (contratos 0.52.0, T-0077), no ar desde 09/12 às 01h32 (`producao` 2f6e202f): o
    catálogo inteiro, com ou sem preço na unidade, também para a Recepção; conferida pelo proprietário
    ("Abriu certa").
  - Cadastrar a pessoa sem sair do agendamento (T-0080, sem contrato novo): "Cadastrar nova pessoa" em "1. Pessoa",
    com o formulário de Pacientes na própria tela e a pessoa salva já escolhida; no ar desde 09/12 às 12h08
    (`producao` c6e8bbee); conferido pelo proprietário ("Abriu certa").
- **Carga inicial da rede real (03/12):** a unidade Ponta Verde (MCZ-02), os 4 fornecedores e 2.364 pacientes, pela
  tela de importação.
- **Roteiros de homologação:** 12 roteiros em [`docs/homologacao/`](docs/homologacao/README.md), com a preparação do ambiente local, a ordem sugerida e como registrar o "homologado".
- **Falhas achadas ao escrever os roteiros:** as três foram corrigidas (contratos 0.37.0) e estão no ar desde 03/12:
  - a dose vendida em outra unidade, aberta pela agenda;
  - o Aplicador em menor de idade;
  - a rede suspensa com a tela aberta.

  Os ajustes de texto continuam em "Técnico".
- **Integração e produção:**
  - `develop` 6c05a5d, contratos 0.42.0;
  - `main` 5238484;
  - `producao` d8586a1, no ar desde 04/12/2026 às 23h29.

  A última verificação completa (a junção da DANFE com o CEP, 04/12) teve:
  - contratos 345, web 3.110 e API 1.601 (30 ignorados);
  - a CI do `develop` e da `main` verde;
  - a fila de ponta a ponta com 87 de 90 (3 ignorados), antes da junção.
- **Percentual estimado.** O método é o mesmo de 28/11: 15 módulos, a Fundação e a migração do ERP somam 17 partes de peso 1. Em cada parte, o Claude estima a fração implementada e a homologada (de 0 a 1):
  - **implementado:** cerca de **83%** (14,2 de 17). Era 81% (13,8) em 02/12 e 61% (10,5) em 28/11;
  - **homologado:** cerca de **35%** (6 de 17), sem mudança desde 14/11;
  - com os 12 roteiros homologados, o homologado chega perto do implementado, a cerca de 83%.
  - O que falta pesa mais em terceiros: o WhatsApp oficial, o credenciamento na RNDS, a emissão real da NFS-e, o jurídico, o responsável técnico, o contador e a virada do SuaERPWeb.

| Parte | Implementado | Homologado | Situação em 05/12/2026 |
|---|---|---|---|
| Fundação | 1 | 1 | ✅ 06/11 |
| M01 Núcleo administrativo | 1 | 1 | ✅ 12/11. Acréscimos esperando homologação: o mesmo e-mail em várias redes (M15b, roteiro 10), a redefinição de senha por e-mail (ADR-0035, roteiro 12) e o login sem MFA no Firefox (04/12) |
| M02 Pacientes e clientes | 1 | 1 | ✅ 12/11. Acréscimos esperando: a consulta de CPF só pelo CPF, pela Assertiva (ADR-0046, T-0086; no ar desde 14/12 e ligada às 22h48; roteiro 02), que passa a preencher também a mãe, os telefones e o endereço (ADR-0047, T-0088; no ar desde 15/12) e o sexo e o e-mail (ADR-0048, T-0089), a lista completa de pacientes (ADR-0036), a consulta do CEP (ADR-0039) e a mãe já cadastrada como responsável legal (ADR-0040) e a ficha nova de cadastro e edição, com o vínculo do responsável logo no começo (ADR-0065, T-0102: no ar desde 22/12, ligada só na Serraria) e a lista com a busca junto (ADR-0073, contratos 0.96.0, T-0110: na `develop` desde 23/12, desligada por `PATIENTS_LIST_REDESIGN_UNITS`) |
| M03 Fornecedores e compras | 1 | 1 | ✅ 13/11. Acréscimos esperando: a planilha de fornecedores (roteiro 11) e a sugestão de compra (roteiro 08) |
| M04 Estoque de vacinas | 1 | 1 | ✅ 13/11. Acréscimos esperando: a conferência do estoque físico e o frasco multidose aberto (ADR-0038), o recebimento pela DANFE em foto ou PDF (ADR-0037, etapa 2) e a central do estoque, etapas 1 a 5 (ADR-0045, T-0075, T-0076, T-0078, T-0079, T-0081 a T-0085; no ar, a 1ª desde 08/12, a 2ª e a 3ª desde 09/12; a 4ª desde 11/12; a 5ª desde 12/12) e o cadastro pendente no saldo inicial (ADR-0045, contratos 0.57.0, T-0087; no ar desde 14/12, para a carga da Ponta Verde) e o custo médio por CNPJ gravado em cada saída (ADR-0053, contratos 0.67.0: etapa 2 do Lucro Real; no ar desde 18/12) e o catálogo de vacinas novo, com busca única, ficha, comparação e informação clínica (ADR-0060, contratos 0.79.0, T-0097; no ar desde 20/12) e a tela nova do estoque, com a entrada da nota por etapas e a conferência guardada (ADR-0061, contratos 0.81.0, T-0098: no ar desde 21/12, ligada nas duas unidades) e o recebimento de vacinas novo, com conferência e recusa por item (ADR-0070, contratos 0.93.0, T-0107): na `develop`, sem publicar; liga por unidade com `RECEIVING_REDESIGN_UNITS` |
| M05 Vendas e caixa | 1 | 1 | ✅ 14/11 (Etapa 4a). Acréscimo esperando: a tela nova de "Preços e serviços", com busca, histórico em painel e a diferença do preço novo antes de gravar (ADR-0062, contratos 0.83.0, T-0099: no ar desde 21/12, ligada na Serraria com `PRICES_REDESIGN_UNITS`) e Vendas e Caixa (PDV), com venda, recebimento, caixa e envio à sala no mesmo atendimento (ADR-0063, T-0100: no ar desde 22/12 (publicação 146), ligada só na Serraria; liga por unidade com `SALES_PDV_UNITS`) e Empresas e contratos, com a importação do contrato em PDF, preço por vigência, aditivo e convênio na venda (ADR-0067, contratos 0.89.0, T-0104: no ar desde 23/12, desligada por `COMPANIES_REDESIGN_UNITS`) |
| M06 Financeiro | 0,95 | 0 | 🔨 4b e a revisão (caixa, receitas, despesas, despesa fixa, estornos, "Alterar" e "Excluir") e a leitura de contas em Contas a pagar (ADR-0037); roteiro 01. Receita por dose aplicada, adiantamento de clientes e painel pela aplicação (ADR-0055, contratos 0.74.0: etapa 4 do Lucro Real): no ar desde 19/12/2026 (publicação 128). Contábil com DRE por CNPJ e consolidada, diário em débito e crédito, balancete, fechamento do mês, perdas com laudo e plano de contas (ADR-0056, contratos 0.75.0: etapa 5 do Lucro Real): no ar desde 19/12/2026 (publicação 129). Retenções por tributo no contrato, na conta e na baixa (ADR-0057, contratos 0.76.0: etapa 8 do Lucro Real): no ar desde 20/12/2026 (publicação 130). Imobilizado com depreciação, mudança de unidade e baixa (ADR-0058, contratos 0.77.0: etapa 6 do Lucro Real): no ar desde 20/12/2026 (publicação 130). Conciliação do extrato do banco (OFX) e dos cartões, com o estorno do ajuste da maquininha (ADR-0059, contratos 0.78.0: etapa 7 do Lucro Real): no ar desde 20/12/2026 (publicação 132). Faltam: o reparcelamento (decisão 33), o cancelamento por origem no banco e o campo do limite da receita extra na tela. Leitura do documento da conta refeita (campos, parcelas, PDF protegido, código de barras das fotos e vínculo com a conta que já existe) e as dez telas novas do Financeiro (ADR-0064, contratos 0.85.0 e 0.86.0, T-0101): no ar desde 22/12, com a leitura nas duas unidades e as telas ligadas só na Serraria; as telas ligam por unidade com `FINANCE_REDESIGN_UNITS`. Boletos vinculados à nota que já está em Contas a pagar, com a conferência guardada, "Parcelar saldo", troca e desfazer (ADR-0071, contratos 0.94.0, T-0108): na `develop`, sem publicar; liga por unidade com `BOLETO_LINKING_UNITS` |
| M07 Agendamentos | 0,7 | 0 | 🔨 M07a, o calendário do mês e o link `.ics`; roteiro 03. ⏳ M07b (domicílio, espera o RT) e o WhatsApp oficial |
| M08 Aplicações | 0,93 | 0 | 🔨 aplicação com triagem, cartão de vacinas (com o "Adicionar", T-0064), doses de outro local, situação vacinal, frasco multidose aberto (ADR-0038), envio ao DATASUS pelo guia oficial RIA-R 1.0.0, com tela nova e credencial por unidade (ADR-0066, T-0103; no ar desde 23/12, desligado e **não homologado**; `docs/envio-datasus/`), com a correção de dose como retificação oficial e o prazo no sino (ADR-0072, T-0109, no ar desde 23/12) e a tela da matriz (ADR-0075, T-0112, no ar e ligada na Serraria desde 23/12, por `OFFICIAL_RECORDS_MATRIX_UNITS`); roteiro 02. O Aplicador aplica no menor desde 03/12. Central de Vacinação no lugar da tela Aplicações, com fila única, atendimento em quatro etapas, retornos, reações (ESAVI anotado, sem envio ao e-SUS Notifica) e correção do registro (ADR-0068, contratos 0.90.0, T-0105): no ar desde 23/12, desligada por `VACCINATION_CENTER_UNITS`. Sala por atendimento e Visão geral da gestão (ADR-0074, contratos 0.97.0, T-0111) e a aba Doses pendentes nova (T-0113): no ar desde 24/12, ligadas só na Serraria, por `VACCINATION_ROOM_REDESIGN_UNITS`. Faltam: a aprovação das regras do calendário e a configuração da triagem (com o RT). ⏳ credenciamento na RNDS |
| M09 Pacotes | 0,95 | 0 | 🔨 completo, com os 10 testes de aceite automatizados; roteiro 05. A aplicação em outra unidade autorizada (teste de aceite 5 pela tela) foi corrigida em 03/12. A contratação de cada pacote (quem contrata, representa, paga e assume a dívida) e o termo preenchido pelo cadastro, com o texto oficial como modelo (ADR-0065, contratos 0.87.0, T-0102): no ar desde 22/12, ligados só na Serraria (`PATIENTS_REDESIGN_UNITS`). ⏳ P8, P10, o termo pelo jurídico e o provedor de assinatura |
| M10 Multiunidade | 0,85 | 0 | 🔨 M10a, M10b e M10c, com as telas; roteiro 06. A aplicação em outra unidade foi corrigida em 03/12. Faltam: a sugestão de transferência, o relatório "Doses entre unidades", os avisos na agenda, na aplicação e no caixa e o acerto no painel. ⏳ contador e acordo entre os CNPJs para ligar a chave da rede |
| M11 CRM | 0,35 | 0 | 🔨 modo A; roteiro 04. ⏳ modos B e C (decisões C1, C5, C6 e C8 e o WhatsApp oficial) e o termo pelo jurídico |
| M12 Dashboard e relatórios | 0,6 | 0 | 🔨 painel gerencial por competência e 9 relatórios com CSV e impressão; roteiro 09. Menu em oito grupos com a Frente de caixa em `/caixa` (ADR-0052, etapa 1): no ar desde 18/12. Faltam: os relatórios gerenciais REL-10 a REL-16, a exportação do fluxo de caixa, o caixa por unidade e os cartões no painel e os blocos do dia (G9). ⏳ os regulatórios REL-20 a REL-23 (modelos do RT) |
| M13 Fiscal | 0,8 | 0 | 🔨 fila, emissor simulado, A1 cifrado, DPS assinada, adaptador nacional, XML e DANFSe e exportação contábil; roteiro 07. Etapa 1 no ar desde 16/12 (ADR-0049, contratos 0.60.0, T-0090): descrição automática com lote e validade, retrato imutável da nota, IBS/CBS por vigência, série da DPS por ambiente, prévia, diagnóstico e as 11 abas. Notas emitidas e recebidas do Ambiente Nacional (ADR-0050, contratos 0.62.0, T-0092): no ar desde 18/12, com a Serraria ligada; a primeira busca trouxe 13 recebidas e nenhuma emitida, e falta decidir a consulta das emitidas no GISS Online. Nota substituta depois da devolução parcial e Exportação contábil em tela própria (ADR-0052, etapa 1): no ar desde 18/12. Etapa 2, IBPT (contratos 0.63.0, T-0093): no ar desde 18/12 e desligada; falta o teste com o token real. Notas de entrada em XML e transferência Matriz → Filial com NF-e (ADR-0054, contratos 0.68.0): no ar desde 19/12. Catálogo fiscal, insumos no estoque e insumo na transferência (ADR-0054 §10 a §12, contratos 0.71.0): no ar desde 19/12. Nota recebida que vira conta a pagar a conferir (ADR-0054 §13, contratos 0.72.0) e créditos de CBS e IBS das compras (ADR-0054 §14, contratos 0.73.0): no ar desde 19/12. Nota do pacote em cada dose, por CNPJ, e antecipação de CBS e IBS (ADR-0055, contratos 0.74.0): no ar desde 19/12. Apuração mensal de CBS e IBS e retenções na fonte com a base da EFD-Reinf (ADR-0057, contratos 0.76.0, T-0094): no ar desde 20/12/2026 (publicação 130). Faltam: o lote na venda e o emissor de Maceió (GISS Online), que esperam o proprietário, o cancelamento automático na devolução, a nota da fatura da empresa cliente, o resumo fiscal do mês, o XML do evento de cancelamento e o fechamento do mês. ⏳ A1 real, códigos do contador, Produção Restrita e produção |
| M14 Automações e IA | 0,75 | 0 | 🔨 central de avisos, rotinas prontas e sugestão de compra; roteiro 08. As rotinas "título vencendo" e "sugestão de compra da semana" entraram em 23/12. Falta a sugestão de transferência. A IA (M14d) está fora por decisão (M14-3) |
| M15 Administração SaaS | 0,85 | 0 | 🔨 comandos da plataforma, exportação da rede, e-mail por rede, marca e limites; roteiro 10. A eliminação da rede encerrada (ADR-0034) está no ar desde 03/12, e o aviso da suspensão na sessão aberta foi corrigido no mesmo dia. Faltam: o ensaio da eliminação numa cópia da maior rede e o `lock_timeout` do `sl_app` (antes do primeiro encerramento real), o usuário de suporte com prazo, o tamanho de cada rede na listagem e o E2E com duas redes. A cobrança está fora do escopo |
| Migração do SuaERPWeb | 0,45 | 0 | 🔨 comando `patients:import` (ADR-0023) e importação de planilhas pela tela (ADR-0033, roteiro 11). Carga inicial da rede real feita em 03/12: a Ponta Verde (MCZ-02), os 4 fornecedores e 2.364 pacientes; a mesma planilha enviada por outra unidade não duplica. ⏳ P8, exportações do fornecedor, unificação completa dos duplicados e virada por unidade |
| **Total** | **14,2 de 17 (83%)** | **6 de 17 (35%)** | |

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
| ★ | **Substituição do ERP atual** | Migração do SuaERPWeb (inventário desde a etapa 2; virada por unidade após 1–6 homologadas; rollback com ERP antigo em modo leitura) | 🔨 Ferramentas da carga prontas: `patients:import` (ADR-0023) e a importação de planilhas pela tela (ADR-0033, T-0057) — **roteiro 11**. Carga inicial da rede real feita em 03/12 (Ponta Verde, 4 fornecedores e 2.364 pacientes). ⏳ A virada (ver abaixo) |
| 9 | Relacionamento | 11 CRM comercial (LGPD + regras de publicidade em saúde) | 🔨 **Modo A** (`.ai/architecture/M11-chatbot.md`, ADR-0017; telas T-0026 e a anulação do contato na T-0034) — **roteiro 04**. ⏳ Modos B e C (WhatsApp e chatbot): decisões C1, C5, C6 e C8 |
| 10 | Fiscal | 13 Fiscal e contábil (NFS-e, integração contábil) | 🔨 **Implementado até a exportação contábil** (`.ai/architecture/M13-fiscal.md`, ADR-0015, ADR-0020 e ADR-0032): fila e emissor simulado (T-0024), A1 cifrado, DPS v1.01 assinada, adaptador nacional testado contra uma Sefin falsa (T-0048), XML e DANFSe (T-0050) e "Exportar para o contador" (T-0055) — **roteiro 07**. ⏳ Primeiro envio à Produção Restrita, com o A1 e o OK do proprietário e do contador; a emissão real só depois da homologação |
| 11 | Inteligência | 14 Automações e IA | 🔨 **M14a, M14b e M14c** (`.ai/architecture/M14-automacoes-ia.md`, ADR-0025; telas T-0052 e T-0054) — **roteiro 08**. A IA externa fica fora (decisão M14-3) |
| 12 | Plataforma | 15 Administração SaaS | 🔨 **M15a a M15e** (`.ai/architecture/M15-administracao-saas.md`, ADR-0026 a ADR-0029 e ADR-0031; telas T-0059) — **roteiro 10**. A eliminação da rede encerrada (ADR-0034) está no ar desde 03/12; antes do primeiro encerramento real, o ensaio numa cópia da maior rede. Sem cobrança |

## O que falta

### Depende do proprietário ou de terceiros

- **Homologação dos 12 roteiros** (`docs/homologacao/`): é o passo do proprietário em todas as partes 🔨 acima. Também
  com ele: entrar no ccasaude.com pelo próprio Firefox, para conferir a correção do login de 04/12.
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
- **Carga dos dados reais:** o ccasaude.com é a produção com dados reais desde 01/12/2026. A carga inicial foi feita
  em 03/12, pela tela de importação: a unidade Ponta Verde (MCZ-02), os 4 fornecedores e 2.364 pacientes. Ficaram de
  fora 6 sem CPF válido. Falta a recepção conferir a lista de 03/12 (só os totais aqui): 4 prováveis óbitos, 14
  nascimentos diferentes da Receita, 6 adultos sem telefone e 14 prováveis cadastros repetidos.
- **Virada do SuaERPWeb (★):**
  - as exportações e a portabilidade dos dados com o fornecedor do SuaERPWeb;
  - P8 (a lista atual de pacotes);
  - a virada por unidade, com o ERP antigo em modo leitura, depois das etapas 1 a 6 homologadas.
- **Decisões do proprietário:**
  - o custo do repasse entre CNPJs (ADR-0045, decisão 7): manter só os recebimentos, como no M10c, ou usar também o custo do saldo inicial, como a central do estoque;
  - estoque, etapa 5: o canal dos relatórios programados (e-mail, ou WhatsApp depois da E3), o Excel nativo (.xlsx, pacote novo), a pergunta livre com IA no assistente (decisão 4) e se as transferências passam a ter uma etapa de aprovação;
  - C1 (canal e número), C5 (quem atende as respostas), C6 (limites de mensagens) e C8 (contratar a API do WhatsApp), para os modos B e C do M11;
  - o M07b (domicílio), que já tem AG8 a AG10 respondidas e espera o RT;
  - a folha de pagamento e o eSocial (análise em `docs/analises/folha-esocial.md`, 15/12): o proprietário decidiu em 15/12
    construir no CRM (opção B) mais tarde ("A folha iremos construir depois"); faltam FP2 a FP9; nada começa sem novo OK;
  - a consulta de CPF pela Assertiva (ADR-0046 e ADR-0047): ligada desde 14/12 às 22h48 (variáveis coladas pelo proprietário), com a mãe,
    os telefones e o endereço desde 15/12 (`producao` c36101e5); falta o primeiro teste real; continuam na lista o contrato de operadora com a Assertiva,
    o aviso na política de privacidade, o registro no inventário de dados e a confirmação de que a finalidade 1 cobre o preenchimento dos
    contatos (ADR-0047; com o sexo e o e-mail pelo ADR-0048);
  - o envio do logotipo da rede em **Configurações → Marca da rede**: sem ele, o cartão de vacinas e os recibos mostram o nome da rede;
  - a aprovação do logotipo pelo departamento de publicidade.

### Técnico

- **Falhas achadas ao escrever os roteiros:** as três que travavam a homologação foram corrigidas (contratos 0.37.0,
  no ar desde 03/12): a dose vendida em outra unidade, aberta pela agenda; o Aplicador em menor de idade; e a rede
  suspensa com a tela aberta, que agora leva ao login com o aviso. Falta só o ajuste de textos da tela, que não impede
  a homologação: "1 agendamentos", "1 vendas", "Quem fechou" com o código do usuário, os botões **Ações** dos consentimentos sem a finalidade, a marca de aprovação dispensada no título da despesa fixa, o sinal da baixa de conta a pagar, a exportação da rede que cita só o 7-Zip e a saída do `platform tenant-export`, que aponta "Administração > Exportação da rede".
- **Eliminação da rede encerrada (ADR-0034, M15-6):** no ar desde 03/12/2026 (producao f3ac19b). Antes do primeiro
  encerramento de uma rede real:
  - o ensaio numa cópia da maior rede;
  - o `lock_timeout` do `sl_app`.
- **Dependências com data:**
  - **12/12/2026:** trocar os três avisos ignorados do cross-spawn (GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh e GHSA-w3gc-668g-rf8f, só no Windows, pelo eslint) por um override 7.1.1 ou mais novo no `pnpm-workspace.yaml`, quando a correção passar da idade mínima de 14 dias;
  - `node-forge` 1.4.4 (GHSA-w73w-hhm4-q25p, aviso baixo), quando passar da idade mínima.
- **Partes técnicas que faltam nos módulos:**
  - central do estoque (ADR-0045), etapas 3 a 5:
    - 3: pronta (contratos 0.53.0, T-0078 e T-0079): a sugestão de compra corrigida (erro 7), as cotações, o comparativo de fornecedores, o mínimo sugerido, a ruptura, as sugestões de transferência, a rentabilidade com o simulador de preço, as margens por CNPJ e a curva ABC, sem compra, preço, transferência nem mínimo automáticos; no ar desde 09/12 às 14h02 (`producao` 5f6375cb), com a migração `20261209100000` aplicada e conferida pelo proprietário ("Abriu certa");
    - 4: pronta (contratos 0.54.0, T-0081 e T-0082): a quarentena com a avaliação técnica, o vencido bloqueado sem descarte automático, a rede de frio (cadastro, ocorrências, lotes no equipamento, gráfico), a central de perdas, os descartes com o comprovante, o rastreio do lote, o relatório do recolhimento, os arquivos e quatro relatórios sanitários; no ar desde 11/12 às 21h45 (`producao` 8f269dcf), com o backup do proprietário e a migração `20261209180000` aplicada, e conferida pelo proprietário ("Abriu certa");
    - 5: pronta (contratos 0.55.0, T-0083 a T-0085): a central de alertas com prioridades e regras, 12 rotinas automáticas com registro e reprocessamento, o resumo do dia, os relatórios programados (no sistema, com impressão e CSV), o histórico com o saldo antes e depois, os gráficos gerenciais e o assistente sem IA (lista fechada); nada sai do servidor e nenhuma rotina movimenta, compra, muda preço ou descarta; no ar desde 12/12 às 15h33 (`producao` be7938bb), com o backup do proprietário e a migração `20261212100000` aplicada, e conferida pelo proprietário ("Abriu certa");
  - M06: o reparcelamento (decisão 33), o cancelamento por origem no banco e o campo do limite da receita extra na tela;
  - M10: o relatório "Doses entre unidades", os avisos na agenda, na aplicação e no caixa e o acerto no painel;
  - M12: os relatórios REL-10 a REL-16, a exportação do fluxo de caixa, o caixa por unidade e os cartões no painel e os blocos do dia (G9);
  - M13: o cancelamento automático na devolução, a nota da fatura da empresa, o resumo fiscal do mês, o XML do evento de cancelamento e o fechamento do mês;
  - M15: o usuário de suporte com prazo, o tamanho de cada rede na listagem e o E2E com duas redes;
  - migração: a unificação completa dos cadastros duplicados, com vendas, aplicações e pacotes, e a nova medida da busca por nome com o tamanho real da base (acima de ~500 mil pessoas, o plano B da seção 3.3 do M02), antes do ★.
- **Varredura de segurança (HawkScan):** precisa da `HAWK_API_KEY`.
- **Limpeza:** as colunas legadas `users.failed_attempts`, `locked_until` e `last_failed_at`; o texto de ajuda do `catalog:import-vaccines`, que ainda fala em 26 vacinas (são 29).
- **Documentos:** alinhar as arquiteturas aos nomes do código (`DEVELOPMENT_STATUS.md`, "Documentos que divergem do código") e o `infra/production/README.md`, que ainda descreve o ccasaude.com como homologação só com dados fictícios.

### Decisões já tomadas (para não reabrir)

- **NFS-e antes da virada do ERP** (decisão 16 da Etapa 4): resolvida em 21/11/2026 pelo emissor nacional, com a emissão no pagamento.
- **Validade das doses e crédito do cliente** (decisões 4 e 15 da Etapa 4): em 22/11/2026, as doses não vencem e não há crédito do cliente (M09, P3 e P5). O prazo de uso do pacote é por modelo (Q2, 28/11).
- **Repasse entre unidades e entre CNPJs** (decisão 5 da Etapa 4): M10-1 a M10-7 em 29/11/2026 e Q1 a Q4 do M10c em 01/12/2026.
- **M14 e M15:** M14-1 a M14-4 e M15-1 a M15-4 em 29/11/2026; M15-5 a M15-8 em 01/12/2026.
- **Catálogo:** em 22/11/2026, a raiva e os anticorpos contra o VSR entraram; a BCG ficou de fora.
- **Ambiente:** a VPS com Coolify (ccasaude.com), decidida em 27/11/2026, é a produção com dados reais desde 01/12/2026.
- **MFA:** em 01/12/2026, o proprietário decidiu deixar o MFA opcional na produção.
- **Identidade visual:** manual da marca e logotipo oficial (T-0019 e T-0020, 21/11/2026). Cada rede envia o próprio logotipo.
- **Consulta de CPF:** em 14/12/2026, a Assertiva (Localize, finalidade 1) no lugar do Serpro; a tela busca só pelo
  CPF (ADR-0046). Em 15/12/2026, a mesma consulta passou a preencher também o nome da mãe, os telefones e o endereço
  (ADR-0047) e, depois, também o sexo e o e-mail (ADR-0048); a pessoa confere antes de salvar.
