# ADR-0063 — Vendas e Caixa (PDV): vender, receber e encaminhar no mesmo atendimento

- **Situação:** aceita e construída na branch `feature/claude-pdv-unificado`. Pedido do proprietário de 22/12/2026 (documento "Implemente no
  projeto existente uma única experiência de venda e recebimento"). Entra **desligada**. Não publicada.
- **Apoia-se em:** a visão de balcão (`SALES_DESK_UNITS`), o caixa e o fechamento cego (Etapa 4a), ADR-0045 (controle duplo), ADR-0052 (Frente de
  caixa), ADR-0053 (custo médio), ADR-0055 (receita na dose aplicada e nota do pacote), ADR-0061 e ADR-0062 (liberação por unidade).
- **Não muda:** contratos, rotas da API, permissões, tabelas, regras de preço, alçada, sessão, estoque, agenda, NFS-e e RNDS. **Sem migração.**

## 1. O problema

A venda e o recebimento já moravam no mesmo sistema, mas em lugares diferentes:

1. Confirmar a venda tirava a pessoa do editor e abria a página comprida de detalhes, com uma janela de pagamento por cima.
2. Sem caixa aberto, era preciso ir à Frente de caixa (outro item do menu), abrir a sessão e voltar.
3. O balcão e a Frente de caixa tinham atalhos um para o outro, e o mesmo aviso de caixa aparecia duas ou três vezes.
4. "Usar dose do pacote" só navegava para outra tela: a dose já paga não fazia parte do atendimento de quem estava no balcão.
5. Depois de receber, a chegada na sala era outra tela (Agendamentos), pessoa por pessoa.
6. Se a resposta de um pagamento se perdia, a tela mostrava um erro comum e o próximo envio saía com outra chave.

## 2. Decisões

### 2.1 Uma tela por cima do mesmo domínio

- O PDV é **composição de interface**. Toda gravação usa as rotas que já existiam: `POST /sales`, `PATCH /sales/:id`, `/confirm`, `/payments`,
  `/cash/sessions…`, `/appointments/:id/check-in` e `/appointments/fit-in`. Não há segunda venda, segunda gaveta nem segundo recebimento.
- Por isso a volta à tela anterior não perde nada: as duas telas leem e gravam os mesmos registros.

### 2.2 Liberação por unidade: `SALES_PDV_UNITS`

- Ids separados por vírgula, ou `*`. Só o servidor do web lê; ao navegador vão apenas os ids das unidades da própria sessão. Vazia ou ausente, vale a
  tela de hoje.
- **Só vale onde `SALES_DESK_UNITS` também está ligada**: o PDV usa a fila do balcão (`/sales-desk/query`), que a API só abre com a variável dela.
- "Visão clássica" continua no balcão, por pessoa, aba e unidade, e "Voltar ao novo balcão" desfaz. O menu acompanha: na visão clássica, "Vendas"
  e "Frente de caixa" voltam como eram.
- Independe das telas novas de estoque e de preços: com elas ligadas ou desligadas, o PDV é o mesmo.

### 2.3 Navegação

- Comercial › **Vendas e Caixa (PDV)** (`/vendas`), com as abas Balcão, **Meu caixa** (`/caixa`), Aprovações, Relatórios e Preços e serviços. O
  item do menu fica marcado em todas elas.
- Financeiro › **Gestão de caixas** (`/financeiro/caixas`): a mesma conferência de sessões, sangrias, suprimentos e estornos de Aprovações, mais o
  atalho para o próprio caixa (quem opera) e para o cadastro (quem lê o Financeiro). É outra porta para a **mesma** sessão oficial. Com o PDV
  desligado, o endereço leva a `/vendas/aprovacoes`; quem só opera caixa vai a `/caixa`.
- Quem opera caixa sem ler vendas tem o item "Meu caixa" no menu, porque o PDV não abre para essa pessoa.
- Os endereços antigos continuam: `/vendas/caixa` leva a `/caixa` com os parâmetros; `/caixa?receber=` volta à venda; `/vendas/:id?acao=receber`
  abre o recebimento. Nenhum redirecionamento grava.

### 2.4 O atendimento

- `/vendas/nova` monta a venda; ao confirmar, a mesma área passa a `/vendas/:id?acao=receber`, com o resumo no mesmo lugar e o recebimento aberto
  nele. O endereço guarda onde a pessoa está: atualizar a página, voltar ou abrir o link em outro computador retoma do ponto certo.
- **O efeito de sair depois de confirmar:** a venda já existe, com número e preço pactuado, e fica em "Vendas a receber". Nada foi cobrado. Quem
  voltar recebe só o saldo.
- `/vendas/:id?acao=receber` é o atendimento; `/vendas/:id` continua a página completa de sempre (correção, troca, cancelamento, devolução, termo
  do pacote, nota), e uma leva à outra. Rascunho, venda em aprovação, cancelada ou de outra unidade abrem a página completa nos dois endereços.
- A confirmação mantém a janela "Conferi os dados e confirmo esta operação": é a barreira contra o Enter do leitor de código. O recebimento tem a
  dele. Confirmar nunca cobra.

### 2.5 Dose do pacote no atendimento

- "Usar dose do pacote" põe a dose na lista do atendimento, sem cobrança. A escolha fica no endereço (`?usar=<ids das doses>`), só com
  identificadores: sobrevive a atualizar a página e não grava nada na venda.
- Só entra dose **com pagamento confirmado pela API**, dentro do prazo e em aberto. Com saldo em aberto, a tela leva à venda da dose para receber
  (no pacote, a sala já recusa: `application.package_not_paid`).
- Dose comprada em **outra unidade**: a API não informa o pagamento (`paid: null`), então a tela diz "pagamento a conferir na unidade da venda" e
  não a trata como paga. O caminho de antes, pela agenda, continua.
- "Usar sem cobrar" tira **uma** dose da linha, não a linha inteira. Se o salvamento automático já criou o rascunho e não sobrou item, a tela pede
  para excluí-lo antes de encaminhar: nenhuma cobrança antiga fica na fila.
- Atendimento só com dose do pacote não cria venda: a ação principal é "Encaminhar à sala".

### 2.6 Encaminhar à sala

- Por beneficiário. Com horário hoje na unidade, registra a chegada (`check-in`). Sem horário, entra como demanda espontânea (`fit-in`,
  `walk_in`) com as doses do atendimento. Quem já chegou aparece como "Na sala".
- Se o horário foi cancelado, remarcado ou concluído em outra tela, nada é registrado e a tela diz o motivo. Dose fora do horário de hoje, ou com
  horário em outro dia, tem o aviso na própria linha.
- Sem `appointments.manage` (papel Caixa), a tela diz que a dose já está na lista da sala e que a chegada é da recepção. Nenhuma permissão nova.
- Encaminhar não aplica, não baixa estoque e não envia à RNDS: isso continua só na sala.

### 2.7 Pagamento com resposta incerta

- Cada tentativa tem **uma** chave. Repetir a mesma tentativa usa a mesma chave e o mesmo corpo: o servidor devolve o resultado gravado
  (`IdempotencyService`). Uma parcela nova tem chave nova.
- Se a resposta se perde (sem rede, 5xx ou 408), o formulário sai da frente e aparece "Pagamento em conferência". A tela relê a venda antes de
  qualquer repetição; se o pagamento está lá, segue; se não está, oferece "Repetir o mesmo registro".
- Na venda de outra unidade, quem recebe só vê o resumo dela: a tela compara o valor pago e, se ele já entrou, repete com a mesma chave para
  recuperar a resposta gravada. Se o valor era de outra pessoa, a versão da venda recusa e nada é registrado. A comparação usa o valor de quando a
  tentativa saiu, e a busca e "Atualizar saldo" ficam parados até a conferência terminar.
- Com um pagamento em conferência, "Próximo atendimento" e "Deixar para receber depois" ficam indisponíveis, e sair da página pede confirmação.
- As travas continuam no servidor: versão da venda, saldo, sessão aberta e identificador do Pix/NSU únicos.

### 2.8 Caixa sem sair do atendimento

- "Abrir caixa" abre um painel com o mesmo formulário de abertura. Um aviso por impedimento, com uma ação: consultar de novo, cadastrar, abrir,
  ver o próprio caixa. Falha na consulta nunca aparece como "sem caixa" e não apaga o que já foi digitado no recebimento.
- "Cadastrar caixa" leva a `/financeiro/contas?voltar=…` e a tela de contas oferece a volta. O destino sai de uma lista fechada; o endereço nunca
  carrega um link.

### 2.9 O que continua como está, de propósito

- **Um preço por item**, sem condição à vista ou parcelada (ADR-0062, seção 3). O T08 confere que a tela não inventa a diferença.
- **Pix, cartão e transferência são registrados à mão**, com o identificador do comprovante. Não há integração com banco ou maquininha: não existe
  notificação automática a receber. "Pagamento em conferência" trata a resposta perdida do próprio sistema.
- **Crédito do cliente** é um registro do Financeiro (ADR-0055), não uma forma de pagamento do balcão.
- NFS-e e RNDS: o PDV mostra a situação e leva à tela responsável. Não emite nem transmite.

## 3. Perguntas ao proprietário (padrão conservador já adotado)

1. **Qual unidade liga primeiro?** *Padrão: nenhuma até o OK; sugerida a Serraria.*
2. **Pessoa sem horário entra na fila da sala como "demanda espontânea"?** *Padrão: sim, só pelo botão, um beneficiário por vez na gravação.*
3. **O papel Caixa deve registrar a chegada?** *Padrão: não, continua com a recepção.*
4. **Pacote comprado numa unidade e usado na outra: o balcão da segunda deve ver se está pago?** *Padrão: não mostra; confere com a unidade da venda.
   Mostrar pede uma mudança pequena na API.*

## 4. Consequências

- O balcão, o editor, o caixa e a página da venda ganham um ramo por `pdv`. Com a variável desligada, os testes anteriores passam sem mudança.
- Em produção, a variável entra na lista de `infra/production/supervise.sh`. Na CI, o job do balcão liga o PDV num passo próprio, e o passo que já
  existia continua conferindo o balcão anterior.
