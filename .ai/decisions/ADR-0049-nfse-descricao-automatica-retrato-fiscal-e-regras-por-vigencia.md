# ADR-0049 — NFS-e: descrição automática, retrato fiscal da nota e regras por vigência

- **Situação:** etapa 1 no ar desde 16/12/2026 (publicação 119). Etapa 2 (IBPT) com a API pronta em 18/12/2026, sem tela e
  sem publicar; o teste com a API real espera o token (pergunta 6). As etapas 3 e 4 esperam as respostas do proprietário
  (seção 7).
- **Amplia:** ADR-0015 (fila e emissor simulado), ADR-0020 (emissor nacional e certificado A1) e ADR-0032 (exportação
  contábil). Não muda o estoque (ADR-0045) nem a baixa por aplicação.
- **Pedido do proprietário (15/12/2026), em 13 itens:** configuração fiscal por CNPJ (matriz Serraria e filial Ponta
  Verde); descrição automática da nota com as vacinas, os lotes, as validades e os valores da venda; vínculo permanente
  venda → item → vacina → lote → validade → nota; tela de descrição com variáveis e prévia; IBS/CBS da LC 214/2025 com
  regras por vigência; tributos aproximados do IBPT (Lei 12.741/2012); série e numeração da DPS por CNPJ e ambiente;
  prévia antes de emitir; painel de diagnóstico; compatibilidade com Maceió; tela em 11 abas; testes; nada de nota real.

## 1. O que já existe (M13, ADR-0015, ADR-0020, ADR-0032)

| Parte | Situação hoje |
|---|---|
| Configuração por CNPJ (`fiscal_settings`) | Regime, município, código de serviço, ISS, CBS e IBS com alíquota fixa, ambiente nacional (`disabled`, `homologation`, `production`), NBS, regime especial, série e próximo número da DPS, alíquota na DPS, tributos aproximados (pTotTrib), CST, cClassTrib e cIndOp. Auditoria `fiscal.settings_updated` |
| Fila | A venda paga entra na fila pelo gatilho `fiscal_enqueue_paid_sale` (F4: emissão no pagamento). Uma nota ativa por venda. Tentativas com espera 1/5/15/60 min |
| Emissores | `disabled` (padrão), `simulated` (fora de produção) e `national` (Sefin Nacional, leiaute v1.02 desde 21/12/2026). Produção só com `NFSE_PRODUCTION_ENABLED=true` |
| DPS | Número reservado com trava por CNPJ, Id reusado no reenvio, consulta `/dps/{id}` antes de reenviar, cancelamento pelo evento 101101 |
| Nota | `fiscal_documents` imutável depois de autorizada (`fiscal_documents_guard`). XML cifrado. DANFSe do ADN |
| Certificado A1 | Cifrado (`sl:fiscal-cert:v1`), nunca devolvido, vencimento avisado |
| Lote | Escolhido **na aplicação**: lista os lotes da unidade com saldo, por FEFO, com o frasco aberto primeiro; bloqueia vencido e bloqueado; fora do FEFO exige motivo; baixa uma vez só (`vaccine_applications.lot_id`) |
| Venda | `sale_items` com desconto rateado pelo maior resto; uma dose por linha em `dose_entitlements` (avulsa, pacote, antecipada) |

## 2. O que falta, item por item

| Item | Falta |
|---|---|
| 1 | CNAE, código de tributação municipal, ISS retido (padrão), natureza da operação, município de incidência e canal do emissor por CNPJ |
| 2 | A descrição é um texto fixo (`serviceDescription`). Não traz vacina, lote, validade nem valor |
| 3 | A nota não guarda as vacinas e os lotes que descreveu. Se o cadastro mudar depois, não há como provar o que saiu |
| 4 | Não há tela nem modelo da descrição |
| 5 | CBS e IBS são uma alíquota fixa sobre o total: sem redução de 60%, sem tirar o ISS da base, sem vigência |
| 6 | Não há IBPT. O pTotTrib é digitado à mão |
| 7 | Um só "próximo número" por CNPJ, sem separar homologação de produção e sem histórico. O índice único do Id da DPS não tem o ambiente |
| 8 | Não há prévia antes de emitir |
| 9 | Não há diagnóstico |
| 10 | O emissor é só o nacional (ver a seção 3: Maceió não aceita hoje) |
| 11 | A tela é uma seção por CNPJ, sem abas |

## 3. O que as fontes oficiais dizem (pesquisa de 15/12/2026)

**Maceió — o ponto mais importante.**
- A FAQ da SEFAZ Maceió (V.01.2026, 07/01/2026, oficial) diz que **o GISS Online continua como emissor de notas em
  Maceió**. Só o MEI usa o Emissor Nacional.
- A regra **E0039** do Anexo I v1.02 (10/12/2026) recusa a DPS quando o município não está parametrizado para os
  emissores públicos nacionais. As exceções são só o MEI e a ME/EPP (competência a partir de 01/11/2026). **A empresa é do
  Lucro Real (F7): hoje a API nacional recusaria as notas.**
- A LC 214/2025, art. 62, §1º, I, obriga o município a autorizar o padrão nacional desde 01/01/2026, mas quem tem emissor
  próprio pode só compartilhar as notas com o ADN. O Decreto municipal 10.002/2025 (art. 33) prevê uma portaria para
  migrar ao emissor nacional. Essa portaria: **não confirmada**.
- Maceió (2704302) não está no arquivo oficial de alíquotas do sistema nacional (extração de 03/09/2026).
- O caminho oficial hoje é o webservice do GISS Online (lotes de até 50 RPS, Decreto 10.002/2025, art. 12). O manual e o
  credenciamento: **não confirmados** (a página da prefeitura não traz o link).
- **Consequência:** a decisão F2 (emissor nacional) não funciona em Maceió para o Lucro Real enquanto a prefeitura não
  liberar. O canal do emissor passa a ser configurável por CNPJ (seção 4.6), e nada é inventado para o GISS.

**Códigos do pedido.**
- **cTribNac 04.03.03:** "clínicas, sanatórios, manicômios, casas de saúde, prontos-socorros, ambulatórios e congêneres"
  (Anexo B v1.01). Não há código só para vacinação. Enquadramento: **a confirmar com o contador**.
- **NBS 1.2301.19.00:** existe ("serviços hospitalares não classificados em subposições anteriores") e está no Anexo III
  da LC 214, item 6. Mas o **item 20 do Anexo III, "Serviços de vacinação", cita a NBS 1.2301.99.00**. As duas têm a
  redução de 60%.
  **Decisão do proprietário (15/12/2026):** para vacinação, a NBS é a **1.2301.99.00 (`123019900`)**, conforme o Anexo III,
  item 20. A 1.2301.19.00 (`123011900`) é de serviços hospitalares e não serve de padrão para vacinação (ver 4.10).
- **cClassTrib 200029** ("fornecimento dos serviços de saúde humana do Anexo III", redução de 60% no IBS e na CBS, desde
  01/01/2026) e **CST 200** (alíquota reduzida): confirmados na tabela oficial (IT 2025.002 v1.71, 30/10/2026).
- **cIndOp 030101:** confirmado (Anexo VII). O 030102 é para serviço em casa ou na empresa.
- **Séries 10001 e 10002:** cabem na faixa do aplicativo próprio (00001–49999, regra E0010). As outras faixas são do
  Emissor Móvel (50000–69999), do Emissor Web (70000–79999) e da transcrição manual (80000–89999).
- **ISS de 3%** para os itens 4.01 a 4.21: Lei municipal 6.685/2017, art. 49, III (fonte secundária). **A confirmar.**
- **Código municipal "004":** não há fonte pública. **A confirmar** (no GISS o código pode ser outro).

**IBS e CBS (LC 214/2025).**
- Redução de 60% para vacinação: art. 128, II, art. 130 e Anexo III, item 20. Confirmada.
- 2026: CBS de 0,9% (art. 346), IBS estadual de 0,1% (art. 343), IBS municipal de 0%. A redução vale também em 2026
  (art. 348, III, "a"). Efetivas: 0,36%, 0,04% e 0%.
- A base de 2026 a 2032 tira o ISS, o ICMS, o PIS e a COFINS (art. 12, §2º, V). **O exemplo do pedido (base de R$ 562,60
  sobre R$ 580,00) só fecha se o PIS e a COFINS não forem informados na DPS.** Pergunta ao contador.
- Quem calcula o IBS e a CBS da nota é a Sefin (a DPS não leva alíquota; NT 009 §2.16). O cálculo local serve para a
  prévia e para conferir. Não é somado ao valor cobrado.
- 2027: PIS e COFINS acabam (art. 542); CBS de referência de 10,5% (Resolução do Senado 61/2026) menos 0,1 ponto (art.
  347); IBS de 0,05% + 0,05% (art. 344). **Do leiaute: a partir de 2027 o total da nota soma a CBS e o IBS.** Isso muda o
  preço? Pergunta ao contador antes de 01/01/2027.
- O arredondamento é no fim, com 2 casas. O modo (meio para cima): **não confirmado**; usamos meio para cima.

**IBPT (De Olho no Imposto).**
- API oficial `https://apidoni.ibpt.org.br/api/v1/servicos` (token, CNPJ, código, UF, descrição, unidade e valor, todos
  obrigatórios; o token vai na URL, então nunca entra em log). Gratuito pelos Termos de Uso (2.1 e 2.6), com cadastro por
  e-mail e SMS e o CNPJ da empresa, que recebe o token. Sem garantia de disponibilidade (2.2.1).
- Tabela vigente 26.2.D, até 31/12/2026. O código de serviço aceito é a NBS ou o item da LC 116 (Swagger oficial, parâmetro
  `codigo`, conferido em 18/12/2026). **Não confirmado** até o primeiro teste com o token: os status de erro e o formato das
  datas. O leitor aceita a data brasileira e a ISO, e recusa o resto.
- **Primeira consulta real (21/12/2026, Serraria):** o token foi aceito, e o leitor recusou a resposta. Token ou CNPJ errado dá
  403 (conferido com dados falsos). O Swagger promete uma lista, mas as bibliotecas que usam a API (`nfephp-org/sped-ibpt`,
  `OCA/l10n-brazil`) leem **um objeto só**, com a data brasileira; código ausente vem com 200 e o serviço vazio, zerado. O
  leitor passou a aceitar o objeto e a tratar o vazio como "código ausente". O IBPT também estende a vigência sem mudar a versão
  (a 26.2.D passou de 20/12 para 31/12/2026): a vigência nova entra como outra linha do histórico.
- CSV oficial ("TabelaIBPTax" + estado + versão): 13 colunas separadas por ponto e vírgula; `tipo` 0 = NCM, 1 = NBS e
  2 = LC 116. O estado só aparece no nome do arquivo. Fonte: guia de importação da Senior, não do próprio IBPT; o primeiro
  arquivo real confirma.

**Leiaute da NFS-e nacional.** A v1.02 (NT 009) está em produção desde 08/12/2026; a v1.01 continua, sem data de fim, e o
gov.br recomenda adequar até 01/01/2027. A descrição (xDescServ) continua com até 2000 caracteres nas duas. **A Produção
Restrita só aceita a v1.02** (4.11), e o emissor passou para ela em 21/12/2026:

- A DPS que emitimos não muda de campos, só a versão. No XSD, o que é novo (`emitRepres`) é opcional.
- **A chave de acesso muda** (NT 009 v1.02, item 2.17): no lugar dos 9 números sorteados do fim vêm a série da DPS (5) e 4
  caracteres que podem ter letras. O sistema aceita as duas formas na emissão, no cancelamento e na busca do ADN (ADR-0050).

## 4. Decisão

### 4.1 Dados do estabelecimento (item 1)

- Colunas novas em `fiscal_settings`: `cnae`, `municipal_tax_code` (cTribMun, 3 dígitos), `iss_withheld` (padrão `false`),
  `operation_nature` (`taxable`, `immune`, `export`, `non_incidence`), `incidence_municipality_code` (IBGE),
  `issuer_channel` (`national_api` ou `municipal_system`) e `application_wait_minutes` (seção 4.4).
- **Os dados do pedido são reais e não entram no repositório, em seed nem em teste.** O administrador os cadastra pela
  tela em produção. Nada já gravado é sobrescrito pela migração.

### 4.2 Descrição automática (itens 2 e 4)

- Funções puras em `@sl/contracts` (`fiscal-description.ts`), usadas pela API e pela tela, para a prévia ser igual à
  nota.
- **Configuração por CNPJ** (`fiscal_description_settings`): modelo da nota, modelo da linha de cada vacina, campos
  ligados e "agrupar iguais". Campos ligados no padrão: descrição padrão, nome, quantidade, lote, validade, valor unitário
  e total. Desligados no padrão: fabricante, data da aplicação e **os dados do paciente (nome, CPF e nascimento), pela
  LGPD**. O CPF, se ligado, sai mascarado na prévia.
- Variáveis: `{{descricao_servico}}`, `{{vacinas}}`, `{{valor_total_venda}}` no modelo da nota; `{{numero_item}}`,
  `{{nome_vacina}}`, `{{quantidade}}`, `{{lote}}`, `{{validade}}`, `{{fabricante}}`, `{{valor_unitario}}`,
  `{{desconto_item}}`, `{{valor_total_item}}`, `{{data_aplicacao}}`, `{{nome_paciente}}`, `{{cpf_paciente}}` e
  `{{data_nascimento}}` na linha. Variável desconhecida, fora do lugar ou `{{vacinas}}` repetida é recusada.
- **Regras:**
  - só itens da venda, um por dose; mesma vacina com lotes diferentes sai em linhas separadas; iguais (produto, lote,
    validade e preço unitário) podem ser agrupados;
  - o desconto é o já rateado na venda; a soma das linhas tem de bater com o total da nota, senão a nota não sai;
  - **o lote vem só da aplicação registrada**. Dose ainda não aplicada sai com "Lote: a registrar na aplicação" e sem
    validade. Nunca se inventa lote;
  - o título é "VACINAS APLICADAS" só quando todas foram aplicadas; "VACINAS CONTRATADAS" quando nenhuma; "VACINAS" no
    caso misto;
  - custo de aquisição, margem e saldo de estoque nunca entram;
  - limite de 2000 caracteres: tenta a versão completa, depois a compacta, depois continua nas informações complementares
    (`xInfComp`, também até 2000) com "(continua nas informações complementares)". Se nem assim couber, a nota não sai e
    o erro diz por quê. **Nunca corta lote em silêncio.**

### 4.3 Retrato fiscal imutável (item 3)

- Na hora de emitir, a fila monta o **retrato**: `fiscal_document_snapshots` (descrição, informações complementares,
  modo, competência, ISS, IBS/CBS por parte, tributos aproximados e a versão das regras) e
  `fiscal_document_snapshot_items` (item da venda, vacina, produto, lote, nome comercial, fabricante, número do lote,
  validade, aplicada ou não, data, pacote, quantidade, preço, desconto e total). Cada item guarda também o direito de
  dose e a aplicação de onde veio (`entitlement_id`, `application_id`), em vez de uma terceira tabela de doses.
- As duas tabelas **só recebem INSERT**. Mudar a vacina, o lote ou o preço depois não muda o que a nota descreveu.
- `fiscal_documents` ganha `snapshot_id` (gravável só antes da autorização; limpo no reenvio, que monta um retrato novo)
  e `dps_environment`. A trava `fiscal_documents_guard` é reescrita para isso.

### 4.4 Venda, lote e aplicação (item 3) — o que entra agora e o que espera

- **Agora:** a nota usa o lote da aplicação, que já segue o FEFO, bloqueia vencido e bloqueado, registra o motivo fora do
  FEFO e baixa uma vez só. A nota não toca o estoque.
- **Opção de espera** (`application_wait_minutes`, padrão 0 = como hoje): a nota de dose para aplicar na hora espera a
  aplicação até X minutos, para sair com o lote. Pacote, venda antecipada e aplicação futura saem no pagamento (F4), com
  "VACINAS CONTRATADAS" e sem lote. Uma nota por venda: o pacote não gera nota por dose.
- **Espera decisão (etapa 3):** escolher o lote já na venda (sugestão por FEFO), com a aplicação já trazendo esse lote
  marcado. Toca a venda e a aplicação; nunca baixa o estoque duas vezes.

### 4.5 IBS/CBS por vigência (item 5)

- **Sem alíquota no código.** Duas tabelas por rede, só com INSERT e revogação:
  - `fiscal_tax_rates`: vigência (início e fim), município (opcional), CBS, IBS estadual e IBS municipal nominais, se a base
    tira o ISS e o PIS/COFINS, se o IBS/CBS soma ao total da nota, base legal e fonte;
  - `fiscal_tax_classifications`: CST, cClassTrib, descrição, reduções da CBS e dos IBS, NBS permitidas (opcional),
    vigência e base legal.
- A competência da nota escolhe a regra vigente. Duas regras vigentes ao mesmo tempo para o mesmo município são recusadas.
- O administrador cadastra os valores de 2026 pela tela (os do pedido: 0,90%, 0,10%, 0%, redução de 60%). A tela sugere,
  mas não grava sozinha.
- Conta: base = serviço − desconto incondicionado − ISS (e − PIS/COFINS, se a regra mandar); efetiva = nominal × (1 −
  redução); valor = base × efetiva, arredondado no fim. A redução entra uma vez só. O valor local é **informativo**: a
  Sefin calcula o da nota.
- Teste de regressão do pedido: R$ 580,00 → ISS 17,40; base 562,60; CBS 2,03; IBS estadual 0,23; total 2,26; líquido
  580,00. Passou (seção 6).

### 4.6 Canal do emissor por CNPJ (item 10)

- `issuer_channel`: `national_api` (o emissor nacional que já existe) ou `municipal_system` (sistema da prefeitura).
- O `municipal_system` **não tem adaptador**: o diagnóstico fica vermelho ("emissor municipal ainda não integrado") e a
  fila não emite. O adaptador do GISS Online só depois do manual e do credenciamento oficiais (etapa 4).

### 4.7 Série e numeração da DPS (item 7)

- `fiscal_dps_sequences`: rede, CNPJ, ambiente (`homologation` ou `production`), série e próximo número, que **só
  avança**. A migração copia o que existe hoje (`dps_next_number`) e o maior número já usado, sem voltar nada.
- O índice único do Id da DPS passa a ter o ambiente.
- A tela mostra a série, o próximo número, o último usado, o último autorizado (com o número da NFS-e, que é outro), a
  data da última transmissão, o ambiente e o histórico.
- Sem reinício na virada do ano. DPS autorizada nunca é reusada. No erro de rede, consulta antes de reenviar (já existe).
- A série é conferida na faixa do aplicativo próprio (00001–49999, E0010).

### 4.8 Prévia, diagnóstico e histórico (itens 8, 9 e 11)

- `POST /fiscal/previews` monta a prévia de uma venda com as mesmas funções da emissão, sem reservar número e sem gravar.
  Traz "PRÉVIA — SEM VALOR FISCAL" e o ambiente. O CPF do tomador vem mascarado.
- `GET /fiscal/diagnostics` (um painel por CNPJ da rede): certificado e validade, inscrição municipal, regime, código de
  serviço, NBS, série, numeração, ISS, IBS/CBS, classificação, IBPT, descrição, canal do emissor, município e ambiente.
  🟢 ok, 🟡 atenção, 🔴 erro, ⚪ desligado. Sem chamada externa na etapa 1.
- O histórico usa a auditoria que já existe (entidade `fiscal_settings` e as novas), sem tabela nova.

### 4.9 IBPT (item 6) — etapa 2

- A consulta de serviço usa a NBS gravada na configuração do CNPJ (`123019900` para vacinação), nunca um código fixo no
  programa.

- `fiscal_ibpt_settings` (por CNPJ, token cifrado como o A1, nunca devolvido) e `fiscal_ibpt_rates` (histórico: API, CSV
  ou manual autorizado, com versão, vigência e fonte).
- **Qual percentual a nota usa, na competência dela:** o preenchimento manual do IBPT, se houver; depois a tabela mais nova
  (API ou CSV) que cobre o dia, para a NBS e o estado do CNPJ; depois os percentuais digitados na configuração. Sem nenhum,
  não há percentual inventado nem zero: com o emissor nacional ligado a nota não sai, como já era; nos outros casos, sai sem
  a linha dos tributos aproximados.
- **A nota nunca consulta o IBPT.** A tabela guardada é o cache: a queda do IBPT não atrasa a emissão. O retrato congela os
  percentuais, a fonte e a versão; uma tabela nova não muda a nota que já saiu.
- **Rotina:** a cada hora, só os CNPJs na hora de consultar. Uma consulta por dia com a tabela em dia; depois de falha, 1 h,
  2 h, 4 h… até 24 h. Token recusado ou código ausente: 24 h.
- **O que sai da clínica:** só o token, o CNPJ, a NBS e o estado. A descrição, a unidade e o valor, que a API exige, são
  fixos e genéricos. O token vai na URL (a API não tem outra forma), então a URL, o corpo e a causa do erro nunca entram em
  log, e a consulta não segue redirecionamento.
- **O que é recusado:** linha de outro código ou estado, percentual fora de 0 a 100, federal zerado, vigência ausente ou
  vencida, versão ausente e linha repetida no CSV. A alíquota de importado é ignorada (o serviço é nacional).
- **CSV:** só a linha da NBS do CNPJ é guardada. O nome do arquivo tem de ser o original, porque é o único lugar com o
  estado.
- **Sem simulador:** fora de produção a consulta fica desligada (`IBPT_PROVIDER=disabled`). Percentual fictício não entra em
  nota. Em produção o padrão é `ibpt`, mas nada é consultado até alguém colar o token e ligar, CNPJ por CNPJ.
- **Avisos:** o diagnóstico mostra a fonte, a versão e o prazo, e fica amarelo a 7 dias do fim sem outra tabela carregada, ou
  quando ela vence.
- O teste com a API real só depois que o proprietário colar o token na tela.

### 4.10 Correção da NBS de vacinação e cópias de dados rede a rede (15/12/2026)

- **Onde a 123011900 tinha entrado:** só no botão "Preencher com os valores de 2026" da aba das regras do IBS/CBS
  (`apps/web/src/features/fiscal/tax-rules.tsx`) e nos testes. A emissão nunca teve NBS fixa: a DPS (`cNBS`) leva a NBS
  gravada na configuração de cada CNPJ. O botão e os testes passaram a usar a `123019900`. Os testes antigos de vacinação,
  que usavam a `123012100`, também.
- **Valores já gravados:** a NBS pode estar na configuração do CNPJ (`fiscal_settings.nbs_code`, na tela desde a 0.24.0) e
  nas classificações (`fiscal_tax_classifications.nbs_codes`, a partir da 0.60.0). O script avulso
  `infra/production/correcoes/20261215-nbs-vacinacao.sql` troca a 123011900 pela 123019900 só nos perfis de vacinação
  (CNAE 8630-5/06, ou a descrição do serviço com "vacin" ou "imuniz"). Ele simula por padrão, pode rodar mais de uma vez,
  audita cada troca, deixa para depois o CNPJ com nota em envio e não toca nota autorizada nem o retrato. As classificações
  só são contadas: uma regra só se revoga por quem está na sessão (a guarda pede o usuário), então se refazem pela tela. Não
  roda sozinho no deploy: só com o OK do proprietário, depois do backup.
- **Cópias de dados rede a rede:** o `sl_owner` não passa pelo RLS forçado (NOBYPASSRLS). Um comando de migração sem
  `app.tenant_id` não vê nenhuma linha e não grava nada. Por isso as cópias da 20261216100000 (o ambiente da DPS já
  reservada e a numeração em uso nas sequências) não faziam nada. A migração `20261216110000_m13_numeracao_dps_por_rede`
  refaz as cópias com a rede definida, uma de cada vez, só nas redes que operam. Ela pode rodar mais de uma vez: preenche
  só o ambiente vazio, e a sequência só sobe. O script da NBS segue o mesmo jeito.

### 4.11 Nota de teste na Produção Restrita, por CNPJ (21/12/2026)

O proprietário autorizou em 21/12/2026 validar o XML de cada CNPJ em homologação. Trocar o ambiente do CNPJ para Produção Restrita não serve
para isso: a emissão automática da Serraria está ligada, e as vendas pagas, com o nome do paciente, iriam para o ambiente de testes do governo.

- **Ação separada**, na aba Integrações: "Enviar nota de teste". Uma DPS fictícia de R$ 1,00, sem tomador, com a descrição começando por
  "TESTE DE INTEGRAÇÃO - SEM VALOR FISCAL.", a configuração salva e o A1 do CNPJ. Só o administrador da rede, com confirmação.
- **O destino é sempre a Produção Restrita** (`NFSE_SEFIN_URL_HOMOLOGATION`, `tpAmb` 2). O serviço nem lê o endereço de produção.
- **Nada muda no CNPJ:** não cria nota, não usa a fila, não mexe no ambiente, na emissão automática nem na numeração de produção. O número sai da
  sequência de homologação e é gasto antes do envio: um teste sem resposta não reusa o número.
- **Sem inventar:** faltando o A1, um código da configuração ou os tributos aproximados (IBPT ou digitados), nada é enviado e a tela lista o que
  falta.
- **A descrição do erro da Sefin aparece na tela** só aqui, porque a DPS não leva dado pessoal (mesmo assim, sequências de 11 dígitos saem
  mascaradas). Nas notas de verdade continua só o código com a orientação local.
- **Só regras do município** (E0037, E0038 ou E0039, contratos 0.82.0) quer dizer que o município ainda não aceita o emissor nacional para o CNPJ:
  fora do convênio, convênio inativo ou emissor não liberado. A tela diz o que falta pela primeira delas e avisa que outras regras só podem ser
  conferidas depois da liberação. Até 0.81.0, só a E0039 sozinha.
- A auditoria guarda quem testou, o resultado, o Id da DPS e os códigos. O XML volta na resposta, para baixar, e não é gravado como nota.
- **Primeiro envio real (21/12/2026, 15h21, Serraria, DPS 10001/1):** o certificado foi aceito, e a Sefin leu o pedido e recusou com
  **E1235**, porque o XSD dela só tem a versão 1.02. Isso confirmou o caminho `POST /nfse`, o campo `dpsXmlGZipB64` e os nomes `erros`,
  `codigo`, `descricao` e `complemento` de `sefin-api.ts`. Os campos da nota autorizada ainda não foram confirmados.
- **Segundo envio (21/12/2026, 18h24, Serraria, DPS 10001/2), com a v1.02 no ar (publicação 141):** sem E1235, e a Sefin recusou com
  **E0037**: o município emissor (`cLocEmi` 2704302, Maceió) não existe no cadastro de convênio municipal do sistema nacional. No Anexo I v1.02
  (regras 173 a 175), E0037, E0038 e E0039 são as regras do município, nessa ordem. Maceió não está conveniado na Produção Restrita; se está em
  produção, **não confirmado**. Com isso, a tela passou a explicar também a E0037 e a E0038 (contratos 0.82.0).

## 5. Etapas e prazos

| Etapa | Conteúdo | Depende de | Prazo |
|---|---|---|---|
| 1 | Dados do estabelecimento, descrição automática, retrato, prévia, série por ambiente, IBS/CBS por vigência, diagnóstico. Contratos 0.60.0, migração, API e testes (Claude); telas em abas T-0090 (Codex) | nada | API 16/12; telas 17/12; `develop`/`main` 18/12 |
| 2 | IBPT: estrutura, CSV, manual autorizado, consulta à API e rotina (contratos 0.63.0, prontos em 18/12); tela T-0093 | cadastro gratuito e token (pergunta 6) | API e tela 18/12; teste real quando o token estiver na tela |
| 3 | Lote na venda e espera da aplicação: **cancelada** pela resposta 7 (a nota sai no pagamento) | — | — |
| 4 | Emissor em Maceió: só o nacional, quando a prefeitura liberar. A nota de teste por CNPJ (4.11) confere o caminho; em 21/12, recusa E0037 (Maceió fora do convênio na Produção Restrita) | convênio e liberação da prefeitura | sem data |

Produção restrita do emissor, homologação e produção: só com o OK do proprietário. Nada é publicado no ccasaude.com por
esta sessão.

## 6. Testes já executados

`packages/contracts`, `npx vitest run src/fiscal-description.test.ts`: **28 de 28 passaram** (15/12/2026). Cobrem: uma
vacina, várias, mesmo produto com lotes diferentes, agrupamento, desconto, pacote e aplicação futura, aplicação parcial,
lote sem validade, aplicada sem lote, total que não bate, modo compacto, continuação, texto longo demais, modelos
inválidos, CPF mascarado, efetivas, regressão de R$ 580,00, redução uma vez só e parâmetros de 2027. Os demais (estoque
insuficiente, lote vencido, concorrência, cancelamento, matriz e filial separadas, DPS duplicada, API fora do ar) entram
nos testes da API, no banco de teste.

**API, no `sl_test`, um arquivo de cada vez (15/12/2026, à tarde):**
- `test/fiscal/fiscal-description.e2e.test.ts`: **12 de 12**. Cobrem:
  - a espera pela aplicação, adiada e depois autorizada com o lote;
  - a nota sem espera ("VACINAS CONTRATADAS", "Lote: a registrar na aplicação") e o fim da espera;
  - o reenvio com retrato novo;
  - a regressão de R$ 580,00 na nota e na prévia;
  - as regras por vigência (sobreposição, revogação, auditoria);
  - a numeração por série sem reuso, com a volta e a exclusão recusadas pelo banco, e 8 reservas ao mesmo tempo;
  - a prévia, a descrição por CNPJ com versão e LGPD, o CPF mascarado no banco e o diagnóstico.
- Os outros testes fiscais: emissor nacional 12/12, fila 4/4, configuração nacional 6/6, exportação contábil 6/6,
  certificado 7/7.
- Isolamento: das tabelas (RLS) 646/646; das rotas do OpenAPI 10/10, com as 11 rotas novas.
- Purga da rede 22/22; exportação da rede 5/5; pagamentos 3/3; estoque 11/11.
- `packages/contracts`: 478/478. `apps/web`: 3.696/3.696, com a API fictícia nova.

## 7. Perguntas ao proprietário (com o contador)

Situação em 21/12/2026. As respostas são do proprietário; o que é do contador continua aberto.

1. ~~**Maceió:** qual caminho?~~ **Respondida em 21/12/2026: só o emissor nacional.** Pedir à prefeitura a liberação e não integrar o GISS
   Online. Até lá, as notas continuam saindo pelo sistema da prefeitura. Texto do pedido: `docs/fiscal/pedido-prefeitura-emissor-nacional.md`.
2. ~~**NBS:** 1.2301.19.00 ou 1.2301.99.00?~~ **Respondida em 15/12/2026:** 1.2301.99.00 (`123019900`), Anexo III, item 20 (ver 4.10). Gravada
   nos dois CNPJs pela tela em 21/12/2026, com o histórico de quem mudou; o script de correção não é mais necessário.
3. **Aberta, com o contador — códigos e ISS:** o 04.03.03 vale para vacinação? O código municipal é mesmo "004"? O ISS é 3%?
4. **Aberta, com o contador — PIS e COFINS na nota de 2026:** vão informados? Se forem, a base do IBS/CBS fica menor que a do exemplo.
5. ~~**2027:** o preço de tabela passa a incluir a CBS e o IBS ou o valor soma por fora?~~ **Respondida em 21/12/2026: o preço já inclui.** O
   paciente paga o mesmo valor, e o imposto sai de dentro dele. **Falta no código:** `noteTaxes` ainda calcula a CBS e o IBS por fora, sobre o
   preço inteiro menos o ISS, e a opção "Soma ao total da nota" da regra só é exibida. A mesma conta alimenta a prévia da nota, a antecipação
   (ADR-0055) e a apuração (ADR-0057), então ela muda uma vez para todas, antes do primeiro fechamento de 2027.
   **Aberta, com o contador:** em 2027 o ISS incide sobre o preço inteiro ou sobre o preço sem a CBS e o IBS? A LC 214/2025 tira o ISS da base da
   CBS e do IBS até 2032, mas não há regra federal no sentido contrário. Os fiscos divergem, há sentenças contra a inclusão, e a posição de
   Maceió é **não confirmada** (pesquisa de 21/12/2026, em fontes secundárias).
6. **Com o proprietário — IBPT:** ele faz o cadastro gratuito e cola o token na tela, um por CNPJ.
7. ~~**Quando a nota sai na venda para aplicar na hora?**~~ **Respondida em 21/12/2026: no pagamento, como hoje** (espera de 0 minuto). A nota
   pode sair sem o lote.
8. ~~**Lote na venda?**~~ Segue a resposta 7: a venda não sugere nem reserva lote.
9. ~~**Pacote e venda antecipada?**~~ **Respondida em 19/12/2026 (ADR-0055 §4):** no pagamento, "VACINAS CONTRATADAS", sem lote, uma nota só;
   o momento é configurável por CNPJ.
10. ~~**Ordem das etapas?**~~ Superada pelo plano do Lucro Real (ADR-0052). A etapa do GISS sai pela resposta 1.

## 8. Riscos

- **Sem emissão real em Maceió** até a prefeitura liberar o nacional ou o GISS ser integrado. A etapa 1 vale para os dois
  caminhos.
- ~~**Leiaute v1.02:** o emissor precisa migrar até a data de fim da v1.01.~~ Resolvido em 21/12/2026 (3, "Leiaute da NFS-e
  nacional").
- **IBPT sem garantia de disponibilidade:** cache com vigência, aviso de tabela vencida e preenchimento manual autorizado.
- **Classificação errada (cTribNac, código municipal e ISS):** a nota pode sair com o enquadramento errado. Por isso a
  pergunta 3 vem antes da produção. A NBS já foi decidida (pergunta 2).
- **Texto longo:** vendas com muitas vacinas usam a versão compacta ou a continuação; acima de ~60 doses a nota não sai e
  pede para dividir a venda.
- **Dose cancelada depois do pagamento e antes da emissão:** a soma das linhas deixa de bater com o valor da nota (o valor
  é gravado quando a nota nasce na fila) e a nota fica rejeitada com o código `description_invalid` e a mensagem do motor (a soma não fecha), na tela. Hoje a
  devolução já gera o cancelamento ou a nota nova pela tela; o ajuste automático entra com o cancelamento automático na
  devolução (lista do M13).
- **CPF do paciente na nota:** só com o interruptor ligado pelo administrador. O banco guarda o texto com o CPF mascarado
  e o inteiro só cifrado (mesma chave do XML); a tela e a auditoria nunca o mostram.

## 9. Fontes

- LC 214/2025 e LC 227/2026 (planalto.gov.br), Anexo III; Decreto 12.955/2026; Resolução do Senado 61/2026.
- gov.br/nfse: documentação atual (Anexo I v1.01 e v1.02, Anexo B v1.01, Anexo VII, Anexo VIII v1.02.00, XSD v1.01 e
  v1.02, NT 009), notícia "Releases 1, 2 e 3 em produção", monitoramento de adesões, arquivo de alíquotas.
- Tabela do cClassTrib e IT 2025.002 v1.71 (nfe.fazenda.gov.br).
- SEFAZ Maceió, FAQ da Reforma Tributária V.01.2026; Decreto municipal 10.002/2025 (cópia secundária); Lei municipal
  6.685/2017 (cópia secundária).
- IBPT: Swagger oficial `deolhonoimposto.ibpt.org.br/Content/apideolhonoimposto.json` e Termos de Uso.
