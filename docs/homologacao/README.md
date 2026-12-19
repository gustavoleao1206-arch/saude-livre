# Homologação — roteiros do proprietário

Estes roteiros são para o proprietário conferir, pela tela, os módulos que já estão prontos e publicados, mas ainda não foram **homologados**. Homologar é dizer "funciona como combinamos": depois disso, o módulo passa a ✅ no `ROADMAP.md`.

Cada roteiro diz o objetivo, quem testa, os passos numerados com o resultado esperado e o que fica de fora. Não é preciso saber programação: os poucos comandos vão prontos para copiar no aplicativo **Terminal**.

> **Só dados fictícios, só no computador local.** Os roteiros usam a rede de demonstração, com pessoas inventadas. Nunca teste com paciente real, e nunca teste no ccasaude.com: lá é a produção, com dados reais, e as integrações simuladas ficam desligadas.

## 1. Ordem sugerida

A ordem segue o caminho dos dados: cada roteiro aproveita o que o anterior deixou na rede, e alguns dependem disso (o 03 usa o registro profissional do 02; o 04 tem de vir antes do 05). Os roteiros 10, 11 e 12 são independentes e podem ser feitos a qualquer hora. Antes de começar, veja as [pendências conhecidas](#6-pendências-conhecidas-antes-de-homologar): duas falhas já achadas afetam passos dos roteiros 02, 05 e 06.

| # | Roteiro | O que cobre | Quem testa | Passos |
|---|---|---|---|---|
| 01 | [Etapa 4b e revisão do financeiro](01-etapa-4b-e-revisao-do-financeiro.md) | Empresas e contratos, contas a pagar e a receber, baixas, fluxo de caixa; receita extra e estorno no caixa, receita recebida, despesa já paga e fixa; "Alterar" e "Excluir" | Financeiro, Administrador, Gerente, Caixa | 59 |
| 02 | [M08 Registro de aplicações](02-m08-registro-de-aplicacoes.md) | Registro profissional, aplicação com triagem e lote, cartão de vacinas, doses de outro local, situação vacinal, estorno, envios ao DataSUS (simulados), consulta de CPF simulada | Administrador, Aplicador, Gerente, Recepção | 44 |
| 03 | [M07a Agendamentos e calendário](03-m07a-agendamentos-e-calendario.md) | Grade, agenda em lista, semana e mês, reserva de estoque, chegada e falta, venda na chegada, pendências, WhatsApp simulado, link do calendário (.ics) | Recepção, Gerente, Aplicador, Administrador | 45 |
| 04 | [M11 CRM, modo A](04-m11-crm-modo-a.md) | Lista de contatos da recepção (doses compradas e oportunidades), registro do contato, "não quer mais receber", histórico e anulação | Recepção, Gerente, Administrador | 27 |
| 05 | [M09 Pacotes](05-m09-pacotes.md) | Modelo e versões, termo, venda, doses do pacote, troca, cancelamento com devolução, "Meus pacotes", relatórios e demanda; os 10 testes de aceite do pedido | Administrador, Caixa, Recepção, Aplicador, Gerentes, Financeiro | 40 |
| 06 | [M10 Multiunidade](06-m10-multiunidade.md) | Transferência entre unidades com conferência cega, dose e pagamento em outra unidade, acerto entre CNPJs (a Parte F só a partir de 01/01/2027) | Gerentes, Caixas, Financeiro, Administrador, Aplicador | 44 |
| 07 | [M13 Fiscal](07-m13-fiscal.md) | NFS-e com o emissor simulado, rejeição, reenvio e cancelamento, tela do certificado A1, configuração do emissor nacional, exportação para o contador, conta a pagar e créditos das notas de compra (opcional) | Administrador, Caixa, Gerente, Financeiro, Auditor | 43 |
| 08 | [M14 Avisos e sugestão de compra](08-m14-avisos-e-sugestao-de-compra.md) | Central de avisos, rotinas prontas, sugestão de compra com o rascunho do pedido | Gerentes, Administrador, Financeiro | 29 |
| 09 | [M12 Painel gerencial e relatórios](09-m12-painel-gerencial-e-relatorios.md) | Painel do Dashboard, relatórios em tabela, CSV e impressão | Administrador, Financeiro, Gerente, Auditor, Caixa | 37 |
| 10 | [M15 Administração SaaS](10-m15-administracao-saas.md) | Marca da rede, exportação da rede, limites, rede de teste, escolha da rede no login, suspensão, cartão CNPJ e endereço da unidade | Administrador e a equipe da plataforma (Terminal) | 44 |
| 11 | [Importação de planilhas](11-importacao-de-planilhas.md) | Planilha de fornecedores pela tela; a de pacientes recusada fora da rede real | Administrador | 21 |
| 12 | [Redefinição de senha por e-mail](12-redefinicao-de-senha.md) | "Esqueci a senha" com o link por e-mail (envio simulado) | Recepção, Gerente, Caixa, Administrador | 22 |

Os módulos já homologados (Fundação, M01 a M04 e a Etapa 4a) continuam com os roteiros do [README do projeto](../../README.md).

### 1.1 O menu mudou em 18/12/2026

Os roteiros foram escritos com o menu antigo. Onde o texto disser o caminho da esquerda, use o da direita:

| No roteiro | No menu de hoje |
|---|---|
| Comercial → Vendas e caixa | Comercial e marketing → Vendas |
| Vendas e caixa → Caixa (ou "Meu caixa") | Financeiro → Frente de caixa |
| Suprimentos → Estoque de vacinas | Suprimentos e estoque → Estoque e lotes |
| Estoque → Transferências | Suprimentos e estoque → Transferências entre unidades |
| Trocar de unidade no cabeçalho | Topo do menu lateral (no celular ou com o menu recolhido, no cabeçalho) |
| Gestão → Financeiro | Financeiro → Fluxo de caixa, Contas a pagar ou Contas a receber |
| Gestão → Fiscal, e o botão "Notas fiscais" | Fiscal → Notas emitidas |
| Fiscal → Exportar para o contador | Contábil → Exportação contábil |
| Gestão → Relatórios | Gestão e administração → Relatórios |
| Administração → (qualquer item) | Gestão e administração → (o mesmo item) |

O endereço antigo do caixa (`/vendas/caixa`) continua abrindo a tela certa.

## 2. Preparar o ambiente

### 2.1 Onde testar

- **No computador local, com a rede de demonstração** (recomendado). Tudo o que depende de terceiros funciona de forma **simulada**: WhatsApp, nota fiscal, envio à RNDS, consulta de CPF e de CNPJ e e-mail. Nada sai do computador.
- **Numa rede de teste**, além da de demonstração, no mesmo computador. A equipe da plataforma a cria pelo Terminal (o roteiro 10 mostra o comando). Ela só é necessária para conferir o que envolve **duas redes**, como a escolha da rede no login.
- **Nunca no ccasaude.com.** Lá estão os dados reais, e as integrações simuladas não existem.

### 2.2 Ligar o sistema e criar a rede de demonstração

Os comandos vão no **Terminal**, dentro da pasta do projeto. Se for a primeira vez no computador, siga antes "Preparar o computador" no [README do projeto](../../README.md#1-preparar-o-computador-uma-vez).

1. Abra o **Docker Desktop** e espere "Engine running".
2. Ligue o sistema e deixe esse Terminal aberto:

   ```bash
   pnpm dev
   ```

   Quando aparecer `Ready`, o endereço é <http://localhost:3100/login>. Para os comandos seguintes, abra outra aba do Terminal (`Cmd+T`).
3. Zere o banco local (ele pede para digitar `sl_dev`; antes de apagar, faz um backup):

   ```bash
   pnpm db:reset:dev
   ```

4. Crie a rede de demonstração e responda `s`:

   ```bash
   pnpm --filter @sl/api admin:bootstrap --demo
   ```

   - **Esperado:** "Pessoas fictícias: 19 · vínculos: 7 · consentimentos: 10" e a **senha provisória** do administrador, uma única vez. Anote-a.
   - A rede se chama **Rede Demo Vacinas Nordeste** e tem 2 CNPJs e 4 unidades:

     | Unidade | Código | CNPJ |
     |---|---|---|
     | Demo Maceió - Ponta Verde | MCZ-01 | Rede Demo Vacinas Nordeste Ltda (11.222.333/0001-81) |
     | Demo Recife - Boa Viagem | REC-01 | o mesmo |
     | Demo Salvador - Pituba | SSA-01 | Demo Imunizações Bahia e Ceará Ltda (12.ABC.345/01DE-35) |
     | Demo Fortaleza - Aldeota | FOR-01 | o mesmo |

5. Cadastre o catálogo de vacinas da SBIm 2026/2027:

   ```bash
   pnpm --filter @sl/api catalog:import-vaccines
   ```

6. Entre em <http://localhost:3100/login> com `admin@rede-demo.test` e a senha provisória. Troque a senha e cadastre o aplicativo autenticador (o passo a passo está em "Entrar pela primeira vez", no [README do projeto](../../README.md#5-entrar-pela-primeira-vez)).

### 2.3 Pessoas de teste

Como Administrador, em **Administração → Usuários**, clique em **Novo usuário** para cada linha abaixo. A senha provisória de cada pessoa aparece uma única vez: anote-a. Os e-mails são fictícios.

| Pessoa (nome completo) | E-mail | Papel | Unidade |
|---|---|---|---|
| Gerente Teste Maceió | `gerente.mcz@exemplo.test` | Gerente de unidade | Demo Maceió - Ponta Verde |
| Recepção Teste Maceió | `recepcao.mcz@exemplo.test` | Recepção | Demo Maceió - Ponta Verde |
| Caixa Teste Maceió | `caixa.mcz@exemplo.test` | Caixa | Demo Maceió - Ponta Verde |
| Aplicadora Teste Maceió | `aplicador.mcz@exemplo.test` | Aplicador (enfermagem) | Demo Maceió - Ponta Verde |
| Financeiro Teste | `financeiro@exemplo.test` | Financeiro | a rede inteira |
| Auditor Teste | `auditor@exemplo.test` | Auditor | a rede inteira |
| Gerente Teste Recife | `gerente.rec@exemplo.test` | Gerente de unidade | Demo Recife - Boa Viagem |
| Caixa Teste Recife | `caixa.rec@exemplo.test` | Caixa | Demo Recife - Boa Viagem |

- **Entrar como outra pessoa:** use uma **janela anônima** ou outro navegador. Todas as janelas anônimas abertas ao mesmo tempo dividem o mesmo login: feche-as antes de trocar de pessoa.
- **MFA:** o Administrador, os Gerentes, o Financeiro e o Auditor cadastram o autenticador no primeiro acesso. O mesmo aplicativo do celular guarda várias contas. A Recepção, o Caixa e o Aplicador entram só com a senha.
- **Unidade ativa:** quem tem mais de uma unidade troca a unidade no seletor do alto da tela. Os roteiros dizem em qual unidade cada passo acontece.

### 2.4 Base comum

Quase todos os roteiros precisam de vacinas com estoque, preços e as contas do financeiro na **Demo Maceió - Ponta Verde**. Faça esta base uma vez, logo depois da 2.3.

1. **Apresentações** (Administrador). Em **Suprimentos → Catálogo de vacinas e insumos**, aba **Apresentações**, clique em **Nova apresentação** duas vezes:

   | Vacina | Fabricante | Nome comercial | Registro ANVISA | GTIN | Doses por frasco | Frascos por embalagem |
   |---|---|---|---|---|---|---|
   | Influenza quadrivalente | Laboratório Fictício | Influenza 4V Fictícia | `1234567890124` | `7891234567901` | 1 | 10 |
   | Hepatite B | Laboratório Fictício | Hepatite B adulto 10 doses | `1234567890123` | `7891234567895` | 10 | 1 |

   Nos outros campos, aceite o padrão. O GTIN da Hepatite B é o mesmo das notas sintéticas desta pasta.
2. **Saldo inicial da Maceió** (Administrador, unidade ativa Demo Maceió - Ponta Verde). Em **Suprimentos → Estoque de vacinas → Saldo inicial**, preencha a **Linha 1** e, com **Adicionar linha**, a **Linha 2** e a **Linha 3**:

   | Apresentação | Lote | Validade | Quantidade de doses | Custo por dose |
   |---|---|---|---|---|
   | Influenza 4V Fictícia | `HOMOL-FLU1` | `12/2027` | 60 | R$ 60,00 |
   | Hepatite B adulto 10 doses | `HOMOL-HB1` | `12/2027` | 40 | R$ 45,00 |
   | Hepatite B adulto 10 doses | `RNDSFALHA1` | `12/2028` | 10 | R$ 45,00 |

   Em **Motivo**, escreva "Implantação de teste", marque **Conferi os dados e confirmo esta operação** e clique em **Confirmar**.
   - **Esperado:** "Saldo inicial enviado para aprovação."

   O lote `RNDSFALHA1` serve ao roteiro 05: o envio simulado ao DataSUS recusa, de propósito, o primeiro envio de todo lote cujo número começa com `RNDSFALHA`.
3. **Aprovar o saldo** (Gerente Teste Maceió). Em **Suprimentos → Estoque de vacinas → Aprovações**, clique em **Aprovar** no pedido, marque a caixa de confirmação e clique em **Confirmar**.
   - **Esperado:** "Pedido aprovado e estoque atualizado". A visão geral do estoque mostra os três lotes. O saldo inicial só vale antes do primeiro movimento da unidade: faça este passo antes de qualquer venda ou aplicação.
4. **Saldo inicial da Recife** (para os roteiros 05, 06 e 08). Troque a unidade ativa para **Demo Recife - Boa Viagem** e repita o passo 2 só com a Influenza, lote `HOMOL-FLU2`, 20 doses. Quem aprova é o **Gerente Teste Recife**.
5. **Financeiro e preços da Maceió** (Administrador). É o passo 2 de "Testar a Etapa 4a sozinho", no [README do projeto](../../README.md#2-configurar-o-financeiro-e-os-preços-administrador), com os nomes que a tela tem hoje:
   - **Gestão → Financeiro**, aba **Contas e extratos**, botão **Nova conta**, três vezes, sempre com a **Unidade (opcional para banco)** Demo Maceió - Ponta Verde e o botão **Salvar conta**:
     - **Tipo da conta** "Conta bancária", **Nome da conta** "Banco Fictício", **CNPJ da conta** o da "Rede Demo Vacinas Nordeste Ltda", **Código do banco** `001`, **Agência** `1234` e **Número da conta** `12345-0`;
     - **Tipo da conta** "Caixa", **Nome da conta** "Caixa 1";
     - **Tipo da conta** "Cofre", **Nome da conta** "Cofre".
   - Aba **Configurações → Unidade**, botão **Alterar**: **Conta de recebimento do PIX e das transferências** "Banco Fictício", **Tolerância do fechamento do caixa** 1,00 e **Limite por despesa do caixa** 200,00; botão **Salvar configurações financeiras**.
   - Aba **Configurações → Adquirentes**, botão **Nova adquirente**: **Nome da adquirente** "Maquininha Fictícia" e **Conta de recebimento da adquirente** "Banco Fictício"; **Salvar adquirente**. Depois, **Nova regra de taxa de Maquininha Fictícia** três vezes (**Cadastrar regra de taxa** em cada uma):
     - **Modo do cartão** "Débito", **Taxa (%)** 1,50, **Dias até a primeira parcela** 1;
     - "Crédito à vista", 3,00 %, 30 dias;
     - "Parcelado pela clínica", **De quantas parcelas** 2, **Até quantas parcelas** 12, 4,00 %, 30 dias e **Intervalo entre parcelas (dias)** 30.
   - **Comercial → Vendas e caixa → Preços e serviços**: na aba **Serviços**, **Novo serviço** "Taxa domiciliar" (**Salvar serviço**); na aba **Preços**, **Novo preço** três vezes, com **Origem do preço** "Rede": a vacina "Influenza quadrivalente" a 150,00, a vacina "Hepatite B" a 150,00 e o serviço "Taxa domiciliar" a 50,00 (**Cadastrar preço**).
   - Na aba **Alçadas**, só confira os padrões.

Para guardar a base pronta e voltar a ela depois, use `pnpm db:backup` (e `pnpm db:restore <arquivo>` para voltar).

### 2.5 O que é simulado no sistema local

| Integração | No sistema local | O que mostra |
|---|---|---|
| WhatsApp (confirmação da agenda) | simulado | no agendamento, a mensagem com o modelo e a situação, e o selo "Simulação — nada foi enviado"; o texto não é guardado, e as respostas da pessoa não dão para simular pela tela |
| NFS-e | emissor simulado | notas com número e chave fictícios, marcadas "Simulação — sem valor fiscal" |
| RNDS (DataSUS) | envio simulado | situação e identificador fictícios; nunca "Envio confirmado" |
| Consulta de CPF e de CNPJ | simulada | dados inventados, com o aviso de consulta simulada |
| E-mail (redefinição de senha) | desligado; o roteiro 12 liga o simulado | cada e-mail vira um arquivo numa pasta |

## 3. Como seguir um roteiro

- **Texto em negrito** é o rótulo exato de um botão, campo, aba ou título da tela. **Grupo → Item** é o caminho no menu da esquerda.
- Os passos têm número único no roteiro. Cada um traz o **Esperado**: se a tela mostrar outra coisa, anote o número do passo e o que apareceu.
- Muitas listas têm o botão **Ações**, que abre **Alterar** e **Excluir**. Nas páginas de detalhe, os mesmos botões aparecem soltos. "Excluir" faz o efeito que a janela de confirmação descreve (desativar, cancelar ou estornar com motivo); nada do histórico é apagado.
- Muitos formulários (estoque, caixa, vendas, empresas e financeiro) pedem a caixa **Conferi os dados e confirmo esta operação** antes do botão. Marque-a sempre que aparecer.
- Controle duplo: quem pede não aprova. Por isso os roteiros alternam pessoas.

## 4. Como registrar o homologado

Ao terminar um roteiro, mande ao Claude, no chat, uma destas respostas:

- **Tudo certo:** "Homologo o roteiro NN" (por exemplo, "Homologo o roteiro 03").
- **Com problema:** "Roteiro NN: no passo X apareceu Y" (um item por problema; um print ajuda, e os dados já são fictícios).
- **Com ressalva:** "Homologo o roteiro NN, com a ressalva Z" (por exemplo, uma regra para mudar depois).

O Claude então:

1. registra a data e as palavras do proprietário no `ROADMAP.md` e no `DEVELOPMENT_STATUS.md`, e o módulo passa a ✅;
2. corrige o que falhou e devolve o roteiro para repetir só os passos afetados;
3. leva o `develop` para a `main` quando o módulo inteiro estiver homologado.

| Roteiro | Homologado em | Palavras do proprietário | Ressalvas |
|---|---|---|---|
| 01 a 12 | — | — | — |

## 5. O que nenhum roteiro cobre

O que depende de terceiros ou de decisões do proprietário não dá para homologar ainda: WhatsApp oficial, credenciamento na RNDS, emissão real da NFS-e, documentos da LGPD, conferências do responsável técnico e do contador, carga dos dados reais e a virada do SuaERPWeb. A lista completa, com quem decide, está no [`ROADMAP.md`](../../ROADMAP.md).

## 6. Pendências conhecidas antes de homologar

Ao escrever os roteiros (02/12/2026), a conferência das telas com o código achou as três falhas abaixo. **As três foram corrigidas em 03/12/2026** (contratos 0.37.0) e valem no ccasaude.com a partir da publicação desse dia; os roteiros já descrevem o comportamento corrigido.

| Falha | Onde aparece | Efeito no roteiro |
|---|---|---|
| A tela de aplicação só procura as doses vendidas na **própria unidade**. A dose vendida na Maceió aparece e é agendada na outra unidade (do pacote autorizado, ou do mesmo CNPJ), mas **Aplicar** e **Registrar aplicação** mostram "Esta dose não está mais em aberto nesta unidade." | Roteiro 05, passo 32 (teste de aceite 5); roteiro 06, passos 25 e 36 | Sem a aplicação em Salvador, os passos 37 a 44 do roteiro 06 ficam sem o repasse da dose |
| O **Aplicador** não registra a aplicação num **menor de idade**: a tela busca o responsável na ficha do paciente, que esse papel não lê. | Roteiro 02, Parte E | O roteiro usa o Gerente para aplicar no menor; depois da correção, repita com a Aplicadora |
| Numa janela aberta quando a rede é suspensa, aparece "Não foi possível carregar esta página", e não o aviso da suspensão (o aviso certo só aparece no login). | Roteiro 10, passo 36 | O passo descreve o que a tela mostra hoje |

Pequenos ajustes de texto, que não impedem a homologação: "1 agendamentos ativos ficaram fora do horário" (roteiro 03) e "1 vendas" (contrato, roteiro 01); "Quem fechou" com um código no lugar de um nome legível (roteiro 06); os três botões **Ações** dos consentimentos sem o nome da finalidade (roteiro 04); a marca "Aprovação dispensada (nota dentro do preço do pedido)" também no título da despesa fixa (roteiro 01); a tela da exportação da rede cita só o 7-Zip, que não tem versão com janelas no Mac (roteiro 10).
