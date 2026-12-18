# Etapa 10 — M13 Fiscal e contábil (Fase A, análise)

> **Situação:** análise iniciada em 21/11/2026, a pedido do proprietário ("comece o módulo fiscal").
>
> **Posição no ROADMAP:** o fiscal está na Etapa 10, depois da virada do ERP (★). A decisão 16 da Etapa 4 pede para decidir até a Etapa 6 se a NFS-e é antecipada. Este documento serve para essa decisão e para a Fase B. Nenhum código fiscal começa antes das decisões da seção 4, porque elas envolvem o contador, um serviço pago e certificado digital.

> **Fase B iniciada em 22/11/2026** ("pode começar", com o emissor simulado): ADR-0015, contratos 0.11.0, a fila de NFS-e na venda paga e as telas na T-0024. F3 e F6 respondidas em 22/11 (tela de envio cifrado do certificado; exportação mensal).
>
> **Exportação contábil (F6) em 01/12/2026:** seção 5 e ADR-0032.
>
> **Notas emitidas e recebidas em 18/12/2026:** a busca no Ambiente Nacional está no ADR-0050.

## 1. Objetivo

Emitir as notas fiscais das vendas (NFS-e dos serviços e, se o contador exigir, NF-e da mercadoria), cancelar e substituir, guardar o XML e entregar ao contador os dados do mês. Tudo a partir das vendas e dos pagamentos do M05 e do M06, sem digitar de novo.

## 2. Fase A — Análise

### 2.1 Cenário legal em 2026 (a confirmar com o contador)

- **Padrão nacional:**
  - desde 1º/01/2026, os municípios são obrigados a permitir a NFS-e no padrão nacional;
  - a emissão é pelo emissor nacional gratuito ou por um sistema municipal que compartilha as notas com o Ambiente de Dados Nacional (ADN).
- **Reforma tributária (ano de teste):**
  - a NFS-e ganhou o grupo de IBS e CBS: classificação tributária, valor, alíquotas e local da operação;
  - em 2026 as alíquotas são de teste (CBS 0,9% e IBS 0,1%), e o ISS continua integral para o município;
  - as datas de obrigatoriedade por tipo de operação seguem atos conjuntos da Receita Federal e do Comitê Gestor do IBS, e as fontes divergem;
  - o contador confirma o que vale para clínica de vacinação.
- **Vacina: serviço, mercadoria ou os dois.**
  - A aplicação é serviço (ISS).
  - A vacina pode ser tratada como mercadoria (ICMS e NF-e) ou como parte do serviço, conforme o município, o estado e o enquadramento.
  - É a decisão F1, do contador.
- **Regime tributário de cada CNPJ** (Simples Nacional, Lucro Presumido ou Lucro Real): muda os campos e as alíquotas (F7).

### 2.2 Dentro do escopo (proposta)

| # | Item | Como |
|---|---|---|
| 1 | **Configuração fiscal por CNPJ** | Inscrição municipal, regime, código do serviço (LC 116 e código nacional), alíquota do ISS, classificação de IBS e CBS, certificado digital e município de cada unidade |
| 2 | **Emissão da NFS-e** | A partir da venda paga ou da aplicação (F4), com o tomador (pessoa ou empresa do M02 e do M05), o valor, os descontos e os tributos |
| 3 | **Fila de emissão** | Emissão assíncrona com novas tentativas. A nota rejeitada mostra o motivo e permite corrigir e reenviar. Uma venda gera no máximo uma nota de cada tipo (idempotência) |
| 4 | **Cancelamento e substituição** | Pelo cancelamento ou pela devolução da venda (M05), dentro do prazo do município, com motivo e controle duplo |
| 5 | **XML e PDF (DANFSe)** | Guardados por 5 anos ou mais (prazo do contador). Envio à pessoa ou à empresa por e-mail, numa integração futura |
| 6 | **Faturamento da empresa cliente** | A nota da fatura (contrato da Etapa 4b), por fatura ou por mês |
| 7 | **Integração contábil** | Exportação mensal para o contador: notas, recebimentos, contas a pagar e livro-razão financeiro (M06), no formato que o escritório usa (F6) |
| 8 | **Painel fiscal** | Notas do mês por CNPJ e unidade, situação (autorizada, rejeitada, cancelada) e pendências |

### 2.3 Fora do escopo

- Apuração e guia de impostos (DAS, ISS, DARF): continuam com o contador.
- SPED e escrituração contábil completa: o contador, com a exportação do item 7.
- NF-e de compra: a entrada da nota do fornecedor já existe no M04.

### 2.4 Segurança

- **Certificado digital A1:** um por CNPJ, com a senha.
  - Nunca no repositório, nunca no navegador, nunca em log.
  - Em produção, num cofre de segredos.
  - Só a API usa, para assinar ou para autenticar no emissor.
- **Permissões novas:** `fiscal.configure` (rede) e `fiscal.issue` (unidade), com controle duplo no cancelamento.
- **Auditoria:** emissão, rejeição, cancelamento e troca de certificado.
- **Livro fiscal:** nota autorizada é imutável. A correção é por cancelamento ou substituição, como no livro-razão.

### 2.5 Integrações

- **M05 e M06:** a venda, o pagamento, o cancelamento, a devolução e a fatura da empresa.
- **M02:** o tomador. O CPF e o CNPJ vão na nota com a base legal da obrigação fiscal (LGPD art. 7º, II).
- **M08:** a nota na aplicação, se a F4 for "na prestação".

## 3. Fase B — Arquitetura (esboço; fecha depois das decisões)

- **Tabelas:**
  - `fiscal_settings` (por CNPJ);
  - `fiscal_documents`: nota com tipo, situação, número, chave de acesso e XML cifrado;
  - `fiscal_document_events`: emissão, rejeição, cancelamento;
  - `fiscal_queue`.
- **Adaptador por emissor** (`FiscalProvider`), como na consulta de CPF (ADR-0012):
  - `simulated` para desenvolver sem custo e sem nota real;
  - o emissor escolhido na F2 para produção;
  - o ambiente de homologação do emissor nacional para testar antes da produção.
- **Contratos:** rotas da fila, da emissão, do cancelamento e da exportação, com `Idempotency-Key`.
- **Telas (Codex):** configuração fiscal, painel e fila, botão "emitir nota" na venda e na fatura, cancelamento.

## 4. Decisões do proprietário (com o contador)

**Respostas do proprietário em 21/11/2026:**

| # | Decisão |
|---|---|
| F1 | A vacina sai como **serviço**: só NFS-e, sem NF-e de mercadoria |
| F2 | **Emissor nacional gratuito** (API do Ambiente de Dados Nacional) |
| F3 | A empresa compra o certificado A1 e o guarda. **22/11: por uma tela de envio cifrado**: o administrador da rede envia o arquivo e a senha; o sistema guarda cifrado, nunca mostra de volta, avisa o vencimento e registra na auditoria. Nunca no repositório |
| F4 | Emissão **no pagamento** |
| F5 | O SuaERPWeb emite hoje, então **a NFS-e vem antes da virada do ERP** (decisão 16 da Etapa 4 resolvida) |
| F6 | **22/11: exportação mensal** por CNPJ (planilha CSV dos lançamentos e o XML das notas); a integração direta com o sistema do escritório fica para depois |
| F7 | **Lucro Real** em todas as unidades |


| # | Decisão | Recomendação do Claude |
|---|---|---|
| F1 | A vacina sai como serviço (NFS-e só), ou como mercadoria (NF-e) mais o serviço de aplicação (NFS-e)? | **Do contador.** Muda tudo na emissão |
| F2 | **Emissor:** o emissor nacional gratuito (API do ADN, com certificado A1), o sistema de cada prefeitura, ou um provedor pago (por exemplo, Focus NFe, NFE.io, PlugNotas)? | Comparar o custo do provedor com os municípios das unidades. Se todos já estão no padrão nacional, o emissor nacional é a opção sem custo por nota |
| F3 | **Certificado digital A1** por CNPJ: quem compra, quem renova e onde fica guardado em produção | Comprar um A1 por CNPJ e guardar num cofre de segredos da hospedagem, não em arquivo |
| F4 | **Quando emitir:** no pagamento da venda ou na aplicação (prestação do serviço)? | Do contador. Para venda antecipada (fluxo B), a regra fiscal pode exigir a nota no pagamento |
| F5 | **Antecipar** a NFS-e para antes da virada do ERP (decisão 16)? | Sim, se o SuaERPWeb emite hoje. A virada não pode deixar as unidades sem emitir |
| F6 | **Integração contábil:** qual sistema o escritório usa e em que formato quer os dados? | Começar com uma exportação mensal (CSV e XML das notas) e evoluir para a integração direta |
| F7 | **Regime tributário** de cada CNPJ e os municípios de cada unidade | Lista do contador, para a configuração fiscal |

## 5. Exportação contábil (item 7, decisão F6) — Fase B, 01/12/2026

> **Pedido:** a decisão F6 do proprietário (22/11): "exportação mensal por CNPJ (planilha CSV dos lançamentos e o XML das notas); a integração direta com o sistema do escritório fica para depois". A decisão técnica completa está no **ADR-0032**. Contratos 0.32.0 (provisório).

### 5.1 O que o contador recebe

Um ZIP por CNPJ e por mês, baixado em **Fiscal › Exportar para o contador**:

| Arquivo | Uma linha por | O que vem |
|---|---|---|
| `notas-fiscais.csv` | nota autorizada ou cancelada no mês | número, chave, ambiente, datas, valores e tributos, e o CPF ou CNPJ do tomador. O nome só da empresa; o da pessoa, só se o contador exigir (depois) |
| `recebimentos.csv` | pagamento de venda, devolução, baixa de título a receber (fatura, manual, saldo antigo) e seu estorno, receita extra do caixa | forma, venda, nota, valor e encargos. Cartão e PIX entram uma vez, no pagamento; a chegada ao banco está no razão |
| `contas-a-pagar.csv` | título a pagar lançado, pagamento e seu estorno, despesa do caixa | fornecedor e CNPJ, documento, descrição, categoria, vencimento, parcela, valor e encargos |
| `livro-razao.csv` | movimento das contas do CNPJ | conta, banco, agência e número, movimento, valor com sinal e o id do lançamento |
| `saldos-das-contas.csv` | conta | saldo anterior, entradas, saídas e saldo final, para conferir o extrato |
| `xml/autorizadas/`, `xml/canceladas/` | nota com XML guardado | lidos do armazenamento cifrado (ADR-0020 §5), sem consultar a Sefin |
| `LEIA-ME.txt` | — | CNPJ, competência, quem gerou e quando, contagens, totais e avisos (notas sem XML, notas na fila ou rejeitadas, mês em andamento) |

### 5.2 Regras

- **Formato:** como o M12, com BOM UTF-8, `;`, CRLF, vírgula decimal e proteção contra fórmula. Diferente dele, tem uma só linha de cabeçalho, datas em `AAAA-MM-DD` e CPF e CNPJ com máscara, para a importação.
- **Competência:** o mês `AAAA-MM`. Cada linha cai no mês pelo fuso da unidade dela. O mês corrente sai parcial e marcado; o mês futuro é recusado.
- **ZIP feito à mão**, sem dependência nova: deflate e CRC-32 do `node:zlib`, conferido nos testes com o `unzip` e o `zipfile` do Python.
- **Quem:** a permissão nova `fiscal.export`, sensível (MFA) e só de rede. O Administrador e o Financeiro a recebem pela regra dos papéis.
- **Segurança:** CSRF também na leitura e `Cache-Control: no-store`. Nada em disco. O nome do arquivo é `exportacao-contabil_<CNPJ>_<AAAA-MM>.zip`. São até 10 exportações por pessoa por hora e até 20.000 notas por pacote.
- **Auditoria:** `fiscal.accounting_exported`, com o mês, as contagens, o tamanho e o SHA-256 do ZIP, sem o conteúdo.

### 5.3 Entregas

| Passo | Quem | Entrega |
|---|---|---|
| C-35 | Claude | ADR-0032, contratos 0.32.0, a permissão, a migração do contador de uso, o gerador de ZIP, a rota e os testes |
| T-0055 | Codex | O botão "Exportar para o contador" na tela fiscal, com a escolha do CNPJ e do mês. Não roda antes de 02/12/2026, às 12h54 |

### 5.4 Fica para depois

- A integração direta com o sistema do escritório.
- O XML do evento de cancelamento.
- O nome do tomador pessoa, se o contador exigir.
- O fechamento do mês (G14 do M06): hoje a exportação é uma foto do momento, auditada com o SHA-256.

## 6. Descrição automática, retrato fiscal e regras por vigência — análise de 15/12/2026

> **Pedido do proprietário (15/12/2026):** configuração fiscal por CNPJ, descrição automática com vacinas, lotes,
> validades e valores, vínculo permanente venda → lote → nota, IBS/CBS da LC 214/2025, IBPT, série da DPS por ambiente,
> prévia, diagnóstico e tela em 11 abas. A análise completa, as etapas, os riscos e as perguntas estão no **ADR-0049**.

- **Achado principal:** a SEFAZ Maceió mantém o GISS Online como emissor; a regra E0039 da NFS-e nacional recusa a DPS
  do Lucro Real em município não parametrizado. A decisão F2 (emissor nacional) não funciona em Maceió hoje. O canal do
  emissor passa a ser configurável por CNPJ, e o adaptador do GISS só entra com o manual oficial (etapa 4).
- **Etapa 1 (sem decisão pendente):** dados do estabelecimento, descrição automática (funções puras em `@sl/contracts`),
  retrato imutável da nota, prévia, série por ambiente, IBS/CBS por vigência e diagnóstico. Contratos 0.60.0, T-0090.
- **Etapa 2, IBPT:** API e tela prontas em 18/12/2026 (contratos 0.63.0, migração `20261218120000`, sem publicar). Código em
  `apps/api/src/modules/fiscal/ibpt/`: consulta à API oficial, CSV, preenchimento manual e rotina diária. A tabela guardada
  é o cache; a nota nunca consulta o IBPT. Tela: aba 7, `apps/web/src/features/fiscal/ibpt.tsx` (T-0093).
- **Etapas 3 e 4:** lote na venda e emissor de Maceió. Esperam as respostas do
  proprietário (ADR-0049, seção 7).
- **Como a etapa 1 ficou no banco (migração `20261216100000`):**
  - seis tabelas novas, todas com `tenant_id`, RLS forçado e purga pela ADR-0034: `fiscal_description_settings`,
    `fiscal_dps_sequences`, `fiscal_tax_rates`, `fiscal_tax_classifications`, `fiscal_document_snapshots` e
    `fiscal_document_snapshot_items`;
  - o retrato e os itens só recebem INSERT. O item guarda o item da venda, o direito de dose, a aplicação, a vacina, o
    produto e o lote de onde veio;
  - **CPF do paciente no retrato** (só com o interruptor ligado): o banco guarda a descrição com o CPF mascarado
    (`***.xxx.xxx-**`) e o texto inteiro cifrado em `sealed_text` (mesma chave do XML da nota, `sl:fiscal-doc:v1`, com o
    retrato no AAD). A emissão e a exportação da rede abrem o cifrado; a tela e a auditoria nunca veem o CPF inteiro;
  - as alíquotas e as classificações não se sobrepõem no mesmo período (gatilho `fiscal_tax_rule_overlap`); corrigir é
    revogar e cadastrar de novo;
  - a sequência da DPS só avança (gatilho), por CNPJ, ambiente e série; o número da DPS é outro que o da NFS-e;
  - `fiscal_documents` ganhou `snapshot_id` e `dps_environment`, com a trava `fiscal_documents_guard` reescrita.

## Fontes consultadas (21/11/2026)

- [Thomson Reuters: NFS-e e reforma tributária](https://www.thomsonreuters.com.br/pt/tax-accounting/onesource-mastersaf/blog/nfs-e-reforma-tributaria.html)
- [EY: layouts da NFS-e 2026](https://www.ey.com/content/dam/ey-unified-site/ey-com/pt-br/campaigns/reforma-tributaria/documents/ey-serie-reforma-tributaria-layouts-da-nfs-e-2026.pdf)
- [Brasil61: IBS e CBS na NFS-e](https://brasil61.com/n/empresas-de-servicos-comecam-a-informar-ibs-e-cbs-na-nfs-e-a-partir-desta-quinta-1-bras2617195.amp)
- [Convergência Digital: ato conjunto RFB/CGIBS](https://convergenciadigital.com.br/?p=54343)
- Portal oficial da NFS-e: gov.br/nfse (notas técnicas vigentes)
