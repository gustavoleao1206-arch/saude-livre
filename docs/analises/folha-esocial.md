# Folha de pagamento e eSocial no CRM: o que dá para fazer

> **Situação:** análise de 15/12/2026, só de leitura. Nenhum módulo novo começou, e nada será construído sem a
> aprovação do proprietário ("Não iniciar automaticamente novos módulos sem aprovação do proprietário").
>
> **Decisão do proprietário (15/12/2026):** "A folha iremos construir depois". A folha será construída no CRM (opção B),
> mas não agora: nenhuma etapa começa até um novo OK. Quando começar, faltam as respostas FP2 a FP9.
>
> **Pedido do proprietário (14/12/2026):** "Consigo neste CRM incluir módulo folha de pagamento e esocial?", e em
> 15/12, "Sim, analisar".
>
> **Como foi feita:**
> - **O nosso sistema:** pelos documentos e pelo esquema do banco no `develop` (15/12):
>   - `.ai/architecture/M01-nucleo-administrativo.md` (usuários, papéis, MFA);
>   - `.ai/architecture/M05-M06-vendas-financeiro.md` e `M06-revisao-financeiro.md` (a folha está fora do escopo,
>     seção 2.2);
>   - `.ai/architecture/M12-relatorios.md` (doses por aplicador e vendas por vendedor);
>   - `.ai/architecture/M13-fiscal.md` (o certificado A1 guardado cifrado);
>   - `apps/api/prisma/schema.prisma` (`LegalEntity`, `Unit`, `User`, `ProfessionalRegistry`,
>     `FinanceRecurringPayable`, `FiscalCertificate`).
> - **O eSocial e a folha:** pelas páginas oficiais do governo (seção 9), lidas em 15/12/2026. Valores e prazos
>   mudam; a construção, se aprovada, confere de novo cada um.
> - **Sem dados reais:** nenhuma informação de funcionário ou paciente foi lida.

## 1. Resumo

- **Dá para fazer.** O CRM já tem a base: os CNPJs e as unidades, o registro dos vacinadores, a produção por pessoa,
  as despesas com aprovação no Financeiro e o certificado digital A1 guardado cifrado (o mesmo tipo que o eSocial
  exige). Hoje a folha está fora do escopo (M05/M06, seção 2.2), e nada dela foi construído.
- **Dois caminhos:**
  - **A, integrar (recomendado para começar):** a contabilidade continua calculando a folha e enviando ao eSocial; o
    CRM manda o que já sabe (equipe, produção, entradas e saídas) e recebe os totais da folha como despesas de pessoal
    por unidade. Leva **2 a 3 semanas** e não traz risco de multa para a rede por cálculo do sistema.
  - **B, construir:** o CRM vira o departamento pessoal, com cálculo da folha, férias, 13º, rescisão, saúde e
    segurança do trabalho e o envio de uns 25 tipos de evento ao eSocial. Leva **4 a 6 meses**, em etapas, com
    atualização das tabelas todo ano e ajustes a cada nota técnica (houve duas em outubro e novembro de 2026). O erro
    de cálculo ou de prazo gera multa para a rede, e o contador continua precisando validar.
- **Recomendação:** começar pela A (etapas 1 e 2 da seção 7) e decidir a B depois de 2 ou 3 meses com o custo de
  pessoal por unidade já no Financeiro.
- **LGPD:** os exames e afastamentos dos funcionários são dados de saúde. Na A, ficam fora do CRM; na B, ficariam
  cifrados e visíveis só para um papel novo, "Departamento pessoal", com MFA.
- **Decisões do proprietário:** 9 perguntas na seção 8. A primeira é A ou B.

## 2. O que o CRM já tem e serve de base

| O que existe | Onde | Como serviria à folha |
|---|---|---|
| **Rede, unidades e CNPJs** (`LegalEntity`, `Unit`) | M01 e M10 | No eSocial, cada raiz de CNPJ é um empregador e cada unidade, um estabelecimento (seção 4.2) |
| **Pessoas com acesso** (`User`), papéis por unidade e MFA | M01 | Só uma parte da equipe; o empregado da folha é outro cadastro (muitos não usam o sistema) |
| **Registro profissional do vacinador** (COREN, UF, CNS cifrado) | M08 | Ajuda a identificar quem vacina, para a insalubridade e o PCMSO |
| **Agenda e aplicações**, com o profissional de cada atendimento | M07 e M08 | Dá a produção por pessoa; não é ponto (jornada) |
| **Relatórios** "doses por aplicador" (REL-01) e "vendas por vendedor" (REL-10) | M12 | Base para comissão ou prêmio por produção, se a rede pagar |
| **Despesas, despesa fixa e aprovação por outra pessoa** (`FinanceRecurringPayable`) | M06 | Onde entrariam os totais da folha: salários, INSS, FGTS, IRRF, benefícios |
| **Categorias de despesa** (dois níveis) | M06 | Criar "Pessoal" com salários, encargos e benefícios, para o resultado por unidade |
| **Certificado digital A1 por CNPJ**, guardado cifrado, com aviso de vencimento | M13 | O e-CNPJ da matriz de cada raiz pode assinar e enviar os eventos (seção 4.4) |
| **Cifragem de dados sensíveis, RLS por rede e auditoria só de inclusão** | Fundação | Os mesmos controles valem para os dados dos empregados |

**O que não existe:** cadastro de empregado (contrato de trabalho, cargo, CBO, salário, jornada, dependentes, conta
para pagamento), ponto, cálculo de folha, holerite, férias, 13º, rescisão, saúde e segurança do trabalho (ASO,
riscos) e qualquer envio ao eSocial. Comissões também ficaram fora do M06 e do M12.

## 3. Os dois caminhos

### Opção A: integrar com quem já faz a folha (recomendada para começar)

A folha continua com o escritório de contabilidade ou com um sistema de folha. O CRM passa a ser a fonte do que ele já
sabe e recebe de volta só os totais.

- **O CRM envia, todo mês, por CNPJ e por unidade:** quem trabalhou (cadastro mínimo do empregado), a produção por
  pessoa (doses aplicadas, vendas), as horas da agenda, se a rede quiser, e os eventos do mês (admissões, saídas e
  afastamentos informados pelo gerente). Formato: planilha ou arquivo padrão do escritório; depois, se o sistema de
  folha tiver, por API.
- **O CRM recebe:** os totais da folha por CNPJ e unidade (salários, INSS, FGTS, IRRF, benefícios, rescisões) e lança
  como despesas no M06, com vencimento e aprovação por outra pessoa, na categoria "Pessoal". O resultado por unidade
  (M06 e M12) passa a incluir o custo da equipe.
- **Quem calcula, assina e envia ao eSocial:** o escritório, que já tem o processo e responde pelo erro.
- **Prós:** prazo curto; sem risco de multa por cálculo nosso; nenhuma tabela de imposto para manter; dados sensíveis
  dos empregados (saúde ocupacional, dependentes) ficam fora do CRM.
- **Contras:** o custo do escritório ou do sistema de folha continua; a troca de dados é mensal (não em tempo real).

### Opção B: construir a folha e o envio ao eSocial dentro do CRM

O CRM passa a ser o sistema de departamento pessoal da rede.

- **O que precisaria ter:** cadastro completo do empregado e do contrato; ponto ou importação do ponto; cálculo da
  folha mensal, das férias, do 13º e das rescisões; holerites; tabelas oficiais atualizadas todo ano; saúde e
  segurança do trabalho (exames, riscos, CAT); geração, assinatura e envio dos eventos do eSocial, com o retorno de
  cada um; a ligação com o FGTS Digital e a DCTFWeb; e os documentos guardados pelo prazo legal (seção 4.8).
- **Prós:** tudo num lugar; custo de pessoal por unidade na hora; sem mensalidade de sistema de folha.
- **Contras:** é o maior módulo do sistema; o cálculo trabalhista tem muitas exceções (convenção coletiva, adicionais,
  médias, faltas, afastamentos); as regras mudam todo ano; erro gera multa e passivo trabalhista; o contador
  continua precisando validar e assinar; manutenção permanente.

### Comparação rápida

| | Opção A (integrar) | Opção B (construir) |
|---|---|---|
| Prazo até o primeiro uso | 2 a 3 semanas | 4 a 6 meses, em etapas |
| Risco de multa por erro do sistema | do escritório | da rede |
| Custo de serviço externo | continua o atual | some o sistema de folha; o contador continua |
| Dados de saúde dos empregados no CRM | não | sim (exames, afastamentos) |
| Manutenção das tabelas oficiais | não | todo ano, e a cada nota técnica do eSocial |
| Ganho para a gestão | custo de pessoal por unidade, por mês | o mesmo, mais o departamento pessoal inteiro |

Os prazos são estimativas, para a mesma equipe de hoje (Claude no backend, Codex nas telas), e dependem das
decisões da seção 8.

## 4. O que o eSocial e a folha exigem (para a Opção B)

Fatos lidos nas páginas oficiais em 15/12/2026 (seção 9). O que não foi confirmado em fonte oficial está marcado.

### 4.1 Versão em vigor

- Leiaute **S-1.3** em produção. A nota técnica mais recente é a **NT S-1.3 nº 08/2026** (24/11/2026), com mudanças na
  jornada (S-2200/S-2206, desde 01/12/2026) e no S-5001 (desde 14/12/2026). A NT 07/2026 trouxe a licença-paternidade
  da Lei 15.371/2026, com uma última etapa em 18/01/2027.
- Não há anúncio de uma versão S-1.4. Mesmo assim, saem várias notas técnicas por ano, e cada uma pede ajuste no
  sistema. Isso é manutenção permanente.

### 4.2 Eventos que a rede enviaria

| Grupo | Eventos | Quando |
|---|---|---|
| **Tabelas** | S-1000 (empregador), S-1005 (estabelecimentos), S-1010 (rubricas), S-1020 (lotações), S-1070 (processos) | No início e a cada mudança |
| **Funcionários** | S-2190 (registro preliminar), S-2200 (admissão), S-2205 e S-2206 (alterações), S-2230 (afastamento), S-2298 (reintegração), S-2299 (desligamento) | A cada fato |
| **Sem vínculo** (estagiário, autônomo) | S-2300, S-2306, S-2399 | A cada fato |
| **Folha do mês** | S-1200 (remuneração), S-1210 (pagamentos), S-1260, S-1270, S-1280, S-1298 (reabertura), S-1299 (fechamento) | Todo mês |
| **Saúde e segurança** | S-2210 (CAT), S-2220 (ASO), S-2240 (agentes nocivos) | A cada exame, acidente ou mudança de risco |
| **Retornos do governo** | S-5001, S-5002, S-5003, S-5011, S-5012, S-5013 | O sistema lê e confere |
| **Correções** | S-3000 (exclusão) | Quando precisar |

**Vários CNPJs:** o eSocial identifica o empregador pela **raiz do CNPJ** (8 dígitos). Unidades com a mesma raiz são
estabelecimentos de um só empregador (S-1005); raízes diferentes são empregadores separados, cada um com o seu S-1000
e o seu certificado. O CRM já guarda o CNPJ de cada unidade (`LegalEntity`).

### 4.3 Prazos principais

| O quê | Prazo |
|---|---|
| Admissão (S-2200) | Até o dia anterior ao início do trabalho (com o S-2190, até o dia 15 do mês seguinte) |
| Folha do mês (S-1200, S-1210, S-1299) | Dia 15 do mês seguinte; a folha do 13º, até 20/12 |
| Desligamento (S-2299) | Até 10 dias depois; se cair em dia não útil, antes |
| ASO (S-2220) e agentes nocivos (S-2240) | Dia 15 do mês seguinte ao exame, à admissão ou à mudança |
| Acidente (S-2210) | 1º dia útil seguinte; em caso de morte, de imediato |
| Afastamento (S-2230) | Acima de 15 dias, até o 16º dia; nos outros casos, dia 15 do mês seguinte |
| FGTS Digital | Guia (GFD) até o dia 20, paga por PIX; na rescisão, até 10 dias corridos |
| DCTFWeb | Entrega até o dia 15 (dia útil seguinte, se não for útil); DARF até o dia 20 |

### 4.4 Como se envia

- **Certificado digital ICP-Brasil A1 ou A3** (e-CNPJ ou e-CPF). No envio direto, o certificado é o do **CNPJ da
  matriz** de cada raiz. O A1 que o M13 já guarda cifrado serve, se for o e-CNPJ da matriz.
- **Procuração eletrônica no e-CAC:** é como a contabilidade envia hoje por terceiros.
- **Produção restrita:** ambiente de testes do governo, sem efeito jurídico. A Opção B começaria por ele.
- **Módulos web do governo** (Web Geral e SST, pelo gov.br): sem certificado, só valem para doméstico, segurado
  especial e ME/EPP/MEI com até 1 empregado. A rede precisa de certificado.
- **FGTS Digital** (desde a competência 03/2024) lê os dados direto do eSocial. **DCTFWeb** recebe os valores do
  fechamento (S-1299 e os totalizadores S-5011/S-5012), e o DARF sai no e-CAC.

### 4.5 Tabelas que mudam todo ano (valores de 2026)

- **Salário mínimo:** R$ 1.621,00 (Decreto 12.797/2025). Para 2027 ainda não há decreto.
- **INSS** (Portaria Interministerial MPS/MF nº 13/2026), progressivo: 7,5% até R$ 1.621,00; 9% até R$ 2.902,84;
  12% até R$ 4.354,27; 14% até o teto de R$ 8.475,55.
- **IRRF:** tabela mensal da Lei 15.191/2025 (isento até R$ 2.428,80; 27,5% acima de R$ 4.664,68), com a redução da
  Lei 15.270/2025 desde janeiro de 2026: imposto zero até R$ 5.000,00 e redução decrescente até R$ 7.350,00.
  Dependente: R$ 189,59. Desconto simplificado: R$ 607,20.
- **Salário-família:** R$ 67,54 por filho, para remuneração até R$ 1.980,38.
- Na Opção B, essas tabelas precisam ser atualizadas em janeiro de cada ano, e às vezes no meio do ano.

### 4.6 Saúde e segurança de quem vacina

- **Insalubridade (NR-15, Anexo 14):** postos de vacinação estão no **grau médio**, 20% do salário mínimo, para quem
  tem contato com pacientes. Quem tem direito é definido pelo laudo técnico, não pelo sistema.
- **NR-32:** o empregador vacina a equipe de graça (tétano, difteria, hepatite B e as do PCMSO).
- **NR-7 (PCMSO):** ASO admissional, periódico, de retorno, de mudança de risco e demissional; cada um vira um S-2220.
- **NR-1 (PGR):** o inventário de riscos, com os riscos psicossociais desde 26/05/2026.
- **S-2240:** a Tabela 24 traz só os agentes da aposentadoria especial (Anexo IV do Decreto 3.048). Risco biológico em
  estabelecimento de saúde é informado quando há exposição efetiva a pacientes infectocontagiosos; sem exposição, o
  código é 09.01.001. O código exato do agente biológico não foi confirmado em fonte oficial. O adicional de
  insalubridade (na folha) e o código do S-2240 são decisões diferentes, do médico do trabalho e do laudo.

### 4.7 Multas

- **Empregado sem registro (CLT, art. 47):** R$ 3.000 por empregado (R$ 800 para ME/EPP). **Dados de registro
  faltando (art. 47-A):** R$ 600 por empregado.
- **FGTS (Lei 8.036/1990):** atraso com TR, juros de 0,5% ao mês e multa de 5% (no mês) ou 10% (depois); na
  fiscalização, 30% do débito; informação errada ou omitida, R$ 100 a R$ 300 por empregado.
- **Declaração previdenciária atrasada (Lei 8.212, art. 32-A):** 2% ao mês, até 20%, mínimo de R$ 500.
- **CAT atrasada (Lei 8.213, art. 22):** entre o mínimo e o teto do salário de contribuição.
- A multa específica por atraso do S-2220 e do S-2240 não foi confirmada em fonte oficial.

### 4.8 Quanto tempo guardar

- **Trabalhista:** ações em até 2 anos depois do fim do contrato, cobrando os últimos 5 anos (CLT, art. 11).
- **FGTS:** 5 anos (STF, Tema 608, com regra de transição).
- **Previdenciário:** até prescreverem os créditos (Lei 8.212, art. 32, § 11).
- **Prontuário do PCMSO (NR-7):** 20 anos depois do desligamento. **Histórico do inventário de riscos do PGR (NR-1):**
  20 anos.

## 5. LGPD: os dados dos empregados

Os dados de empregados entram na mesma régua dos dados de pacientes, com três cuidados a mais:

- **Dados sensíveis:** exames ocupacionais (ASO), afastamentos por doença, CAT e deficiência são dados de saúde.
  Ficariam cifrados, num cadastro separado do usuário do sistema, visíveis só para um papel novo, "Departamento
  pessoal", com MFA, e para o próprio empregado no que é dele.
- **Base legal:** cumprimento de obrigação legal e execução do contrato de trabalho; não precisa de consentimento para
  a folha e o eSocial. Qualquer outro uso (por exemplo, comunicação) precisaria de base própria.
- **Quem vê o quê:** o gerente da unidade vê a escala e os eventos da equipe dele, sem salário de outros e sem exames;
  o financeiro vê totais, não holerites; o "Departamento pessoal" vê tudo da rede. Tudo com auditoria.
- **Na Opção A:** o CRM guarda só o mínimo (nome, CPF, cargo, unidade, datas de entrada e saída); o resto fica no
  escritório, que passa a ser operador e precisa de contrato com cláusula de proteção de dados.
- **Prazo de guarda:** os documentos trabalhistas têm prazos legais longos (seção 4.8); a eliminação de dados de quem
  saiu da rede segue esses prazos, não o pedido de exclusão.

## 6. Riscos

- **Multas e passivo:** registro atrasado, evento fora do prazo e FGTS errado geram multa (seção 4.7) e, pior, ação
  trabalhista. Na Opção B, o erro é da rede, mesmo que o sistema seja nosso.
- **Convenção coletiva:** piso, adicionais e benefícios da categoria (saúde, em Alagoas) mudam o cálculo; precisam ser
  conferidos pelo contador antes de qualquer cálculo automático.
- **Certificado:** o A1 do M13 vence todo ano; sem ele, nenhum evento sai. O aviso de vencimento já existe.
- **Responsabilidade técnica:** o contador continua assinando a escrituração e respondendo tecnicamente; o sistema não
  substitui essa função.

## 7. Etapas sugeridas

Cada etapa só começa com o OK do proprietário. A Opção A é o começo dos dois caminhos: as etapas 1 e 2 servem também
para a Opção B.

| Etapa | O que entrega | Tamanho | Depende de |
|---|---|---|---|
| **1. Cadastro mínimo do empregado** | Empregado por CNPJ e unidade (nome, CPF, cargo, CBO, admissão, saída, vínculo com o usuário do sistema, quando houver), papel "Departamento pessoal" | 2 semanas | FP1, FP3 |
| **2. Totais da folha no Financeiro** (Opção A) | Importar a planilha mensal do escritório e lançar as despesas de pessoal por unidade, com aprovação; resultado por unidade com o custo da equipe | 1 a 2 semanas | etapa 1, FP4 |
| **3. Produção e comissão** (opcional) | Relatório mensal por pessoa: doses, vendas e, se houver regra, o valor da comissão, para o escritório | 1 a 2 semanas | FP5 |
| **4. Departamento pessoal sem cálculo** (início da Opção B) | Contrato de trabalho completo, dependentes, documentos, férias programadas, exames ocupacionais com aviso de vencimento | 3 a 4 semanas | FP2 |
| **5. Cálculo da folha** (Opção B) | Folha mensal, férias, 13º e rescisão, com holerite, conferidos em paralelo com a folha do escritório por 2 ou 3 meses | 6 a 8 semanas | etapa 4, FP6, FP7 |
| **6. Envio ao eSocial** (Opção B) | Eventos assinados com o A1 do M13, primeiro no ambiente de testes do governo, depois em produção; retorno e reenvio | 6 a 8 semanas | etapa 5, FP8 |

**Recomendação:** etapas 1 e 2 agora (Opção A); a 3 se a rede paga comissão; decidir a Opção B depois de 2 ou 3 meses
com os totais da folha no Financeiro, já sabendo quanto custa o escritório e quanto pesa a folha por unidade.

## 8. Perguntas para o proprietário

| Nº | Pergunta | Por que importa |
|---|---|---|
| FP1 | **Opção A (integrar) ou B (construir)?** A recomendação é começar pela A | Define tudo o que vem depois |
| FP2 | Quem faz a folha hoje: escritório de contabilidade (qual) ou sistema próprio? Ele aceita receber e mandar planilha ou arquivo? | Formato da troca na Opção A |
| FP3 | Quantos empregados por CNPJ e unidade, e há estagiários, autônomos ou pessoas jurídicas na equipe? | Tamanho do cadastro e eventos diferentes (TSV) |
| FP4 | Os totais da folha entram por unidade ou só por CNPJ? | Resultado por unidade no M06 e no M12 |
| FP5 | A rede paga comissão ou prêmio por dose ou venda? Qual a regra? | Etapa 3 |
| FP6 | Qual convenção coletiva vale para a equipe, e há adicionais além da insalubridade? | Cálculo da Opção B |
| FP7 | Há ponto eletrônico hoje? Qual? | Horas extras e faltas na Opção B |
| FP8 | O contador aceita conferir a folha calculada pelo CRM em paralelo antes da virada? | Segurança da Opção B |
| FP9 | Quem, além do proprietário, terá o papel "Departamento pessoal"? | Acesso a dados sensíveis |

## 9. Fontes (páginas oficiais, lidas em 15/12/2026)

- eSocial, documentação técnica: https://www.gov.br/esocial/pt-br/documentacao-tecnica
- NT S-1.3 nº 08/2026: https://www.gov.br/esocial/pt-br/documentacao-tecnica/manuais/nota-tecnica-s-1-3-08-2026.pdf
- NT S-1.3 nº 07/2026 (rev. 20/10/2026):
  https://www.gov.br/esocial/pt-br/documentacao-tecnica/manuais/nota-tecnica-s-1-3-07-2026-rev-20-10-2026.pdf
- Manual de Orientação do eSocial S-1.3, consolidado até a NO 13/2026 (eventos, prazos, envio, Tabela 24):
  https://www.gov.br/esocial/pt-br/documentacao-tecnica/manuais/mos-s-1-3-consolidada-ate-a-no-s-1-3-13-2026.pdf
- Assinatura digital e procuração eletrônica:
  https://www.gov.br/esocial/pt-br/acesso-ao-sistema/orientacoes-assinatura-digital-e-procuracao-eletronica
- Valores previdenciários de 2026 (INSS):
  https://www.gov.br/esocial/pt-br/noticias/liberado-o-envio-de-eventos-de-folha-para-o-esocial-apos-publicacao-de-portaria-que-reajusta-valores-previdenciarios-em-2026-1
- Salário-família: https://www.gov.br/inss/pt-br/direitos-e-deveres/salario-familia/valor-limite-para-direito-ao-salario-familia
- IRRF 2026: https://www.gov.br/receitafederal/pt-br/assuntos/meu-imposto-de-renda/tabelas/2026
- Salário mínimo de 2026 (Decreto 12.797/2025): https://www.planalto.gov.br/ccivil_03/_ato2023-2026/2025/decreto/d12797.htm
- FGTS Digital: https://www.fgts.gov.br/Paginas/empregador/fgts-digital.aspx e Lei 8.036/1990:
  https://www.planalto.gov.br/ccivil_03/leis/l8036consol.htm
- DCTFWeb: https://www.gov.br/receitafederal/pt-br/assuntos/noticias/2023/outubro/postergado-prazo-de-entrega-da-dctfweb
  e https://www.gov.br/receitafederal/pt-br/assuntos/orientacao-tributaria/declaracoes-e-demonstrativos/DCTFWeb/arquivos/guia-rapido-da-dctfweb.pdf
- NR-15: https://www.gov.br/trabalho-e-emprego/pt-br/acesso-a-informacao/participacao-social/conselhos-e-orgaos-colegiados/comissao-tripartite-partitaria-permanente/normas-regulamentadora/normas-regulamentadoras-vigentes/nr-15-atualizada-2025.pdf
- NR-32: https://www.gov.br/trabalho-e-emprego/pt-br/acesso-a-informacao/participacao-social/conselhos-e-orgaos-colegiados/comissao-tripartite-partitaria-permanente/normas-regulamentadora/normas-regulamentadoras-vigentes/nr-32-atualizada-2023.pdf
- NR-1: https://www.gov.br/trabalho-e-emprego/pt-br/acesso-a-informacao/participacao-social/conselhos-e-orgaos-colegiados/comissao-tripartite-partitaria-permanente/normas-regulamentadora/normas-regulamentadoras-vigentes/nr-1
- Decreto 3.048/1999 (Anexo IV): https://www.planalto.gov.br/ccivil_03/decreto/d3048compilado.htm
- CLT (arts. 11, 47 e 47-A): https://www.planalto.gov.br/ccivil_03/decreto-lei/del5452compilado.htm
- Lei 8.212/1991: https://www.planalto.gov.br/ccivil_03/leis/l8212cons.htm
- STF, Tema 608 (FGTS):
  https://portal.stf.jus.br/jurisprudenciaRepercussao/verAndamentoProcesso.asp?incidente=4294417&numeroProcesso=709212&classeProcesso=ARE&numeroTema=608
