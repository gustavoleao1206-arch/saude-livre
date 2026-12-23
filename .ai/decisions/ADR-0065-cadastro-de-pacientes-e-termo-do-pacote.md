# ADR-0065 — Cadastro de pacientes, responsáveis e o Termo do Pacote preenchido pela contratação

- **Situação:** aceita e construída na branch `feature/claude-cadastro-e-termo`. Pedido do proprietário de 22/12/2026. Entra **desligada**. Não
  publicada.
- **Apoia-se em:** ADR-0043 (o cadastro autoriza a comunicação), ADR-0046 a ADR-0048 (consulta do CPF), ADR-0039 (CEP), ADR-0055 (nota e receita
  do pacote), ADR-0063 (PDV e liberação por unidade).
- **Contratos:** 0.87.0. **Migração:** `20261222190000_m09_contratacao_e_termo`, só de acréscimo. Os números 0.84.0 a 0.86.0 e o ADR-0064 são do
  redesenho do Financeiro, que anda em outra branch.

## 1. O problema

1. Na ficha, "Adicionar responsável" vinha depois do endereço, e abria um segundo formulário completo antes de oferecer a busca. Com um
   responsável novo aberto, a página passava de quatro alturas de tela.
2. Com o nascimento em branco e o parentesco "Outro", "Responsável financeiro" já vinha marcado e "Responsável legal", desabilitado com um aviso
   sobre idade.
3. O termo do pacote era um texto livre com cinco linhas de dados. A venda guardava o beneficiário e o pagador, e mais ninguém: **não havia
   contratante, devedor, representante legal nem quem assina**. A recepção completava à mão.
4. A unidade não tinha contato para o termo nem representante da clínica, e não existe provedor de assinatura no sistema.
5. A minuta do repositório (`.ai/legal/termo-pacote-vacinas-minuta.md`) diz coisas diferentes do texto oficial do proprietário (seção 5).

## 2. Decisões da ficha

- **Uma tela, sem etapas.** Dois terços para os dados e um terço para o resumo. Identificação, "Vincular responsável" e salvar ficam na primeira
  tela a 1366 × 768. No celular, o atalho fica no cabeçalho, e a barra de ações acompanha o teclado (`visualViewport`).
- **O vínculo começa pela busca.** O painel lateral abre no campo "Buscar pessoa cadastrada" e nunca escolhe o primeiro resultado. "Cadastrar aqui"
  reaproveita o que foi digitado.
- **Nada vem marcado, e nada é desmarcado sozinho.** Parentesco e papéis são escolha expressa. Quando a regra existente não permite um papel, a
  tela diz a causa. As regras de elegibilidade (`legalFor`) não mudaram.
- **Vínculo novo é rascunho até salvar.** Vai no mesmo `POST`/`PATCH` do paciente, na mesma transação, com a mesma chave enquanto o conteúdo é o
  mesmo: clique duplo ou repetição não cria segunda pessoa. O vínculo já gravado muda na hora, pelas rotas que já existiam.
- **O contato do dependente é o do responsável**, com o nome do titular ao lado. Nada é copiado para a ficha da criança.
- **Voltar ao ponto de origem.** `?voltar=orcamento|venda|termo` com os identificadores da venda e do item. O destino sai de uma lista fechada; o
  endereço nunca leva um link nem dado pessoal.
- **Nada digitado se perde sem pergunta.** Fechar o painel, trocar de unidade, recarregar depois de um conflito e o Voltar do navegador perguntam
  antes. O Voltar usa a API de navegação do navegador; onde ela não existe, vale só o aviso ao fechar a página.
- **O contato corrigido no painel vai junto com o vínculo.** Um botão só ("Salvar contato e vínculo"). Mudar o contato de quem é responsável por
  outras pessoas mostra, antes, quem mais usa aquele contato.
- **Um cadastro criado a partir do orçamento volta escolhido.** O retorno leva só o identificador (`?paciente=`).
- **A agenda continua com o formulário anterior embutido**, com a tela nova ligada ou desligada.

## 3. Decisões da contratação

- **As escolhas são por pacote vendido** (`package_contracts`, uma linha por item da venda): contratante, representante legal e quem assume a dívida.
  O cadastro só sugere. Mudar uma contratação não muda as outras da família.
- **O pagador é da venda inteira**, como já era. Pagar não faz de ninguém devedor.
- **Exatamente um devedor.** Vazio, é o contratante (cláusula 9). Só uma escolha expressa ("Assumirá a dívida e assinará o termo") põe outra pessoa.
  A mesma pessoa nos dois papéis vale como contratante: uma identificação e um convite. O banco recusa a repetição.
- **O vínculo financeiro antigo nunca vira dívida.** A migração não lê nem grava vínculo nenhum. Na tela, ele aparece como opção, desmarcada.
- **O servidor confere tudo:** pessoa ativa, contratante e devedor maiores de idade, representante com vínculo legal ativo e válido para aquele
  beneficiário. Na escrita, a venda fica travada; a contratação tem a própria versão.
- **Mudar a contratação sobe a versão do rascunho.** O orçamento aberto em outra aba, com as escolhas antigas, recebe um conflito em vez de apagar as
  novas. Na venda confirmada, a versão da venda não muda.
- **Toda mudança de escolha fica na auditoria**, feita no rascunho ou na contratação: só identificadores, sem nome nem CPF.
- **Adulto com curador ou tutor não contrata por si:** quem o representa contrata. O termo mostra a pendência.
- **Sem data de nascimento, ninguém é tratado como adulto.** A tela não oferece "o próprio paciente" e leva a completar a data.
- **Cadastros unificados valem como uma pessoa** no contratante, no devedor e nas assinaturas.
- **Faltar escolha não impede salvar nem vender.** Só o termo fica pendente.
- **As telas anteriores não enviam as escolhas**, e o servidor mantém as que já existem. Trocar o pacote ou o beneficiário as descarta.

## 4. Decisões do termo

- **Uma montagem só, no servidor** (`package-term-build.ts` e `PackageTermsService`), para o orçamento, o PDV, Pacotes vendidos e
  `/pacotes/termo`.
- **O orçamento só gera prévia**, sem número, sem datas e com CPF mascarado.
- **CPF completo só em papel**, da venda confirmada, para quem vende (`sales.write`), e cada impressão fica na auditoria. Na tela, sempre
  mascarado. CNS, observações e dados clínicos não entram. A impressão com CPF gasta a mesma cota por hora e por dia do "Mostrar completo", e a
  auditoria registra cada pessoa cujo CPF saiu.
- **Pendência exata.** Cada uma diz o que falta e abre só o cadastro ou a tela que resolve. Umas impedem a impressão definitiva; outras, só o
  envio.
- **O termo mostra o que foi contratado.** O cancelamento de doses não muda o total nem as quantidades: vira a pendência "Parte das doses foi
  cancelada" ou "O pacote foi cancelado", também no documento já enviado. Cancelar a venda, ou o pacote inteiro, cancela o convite que esperava
  assinatura. O documento assinado fica.
- **As parcelas somam o valor pago.** O centavo que sobra vai na primeira parcela, que aparece à parte quando é diferente.
- **O envio leva a digital do que foi conferido.** Se um dado mudou entre a conferência e o clique, o servidor recusa e mostra o que mudou.
- **Quem assina:** o contratante, o representante da clínica e quem assume a dívida, se houver. Representante legal, contato ou pagador, sozinhos,
  não assinam. O convite vai ao contato da própria pessoa (WhatsApp, depois e-mail). Dois convites para o mesmo contato impedem o envio.
- **Documento enviado não muda.** O conteúdo fica selado (cifrado) com o SHA-256, calculado com um valor
  aleatório guardado dentro do selo: o resumo sozinho não deixa adivinhar um CPF. Enquanto ele vale, as escolhas ficam travadas: para mudar, é
  preciso cancelar o envio, que guarda o documento e os convites anteriores. O assinado não se cancela e reimprime igual.
- **Não há provedor de assinatura.** `SIGNATURE_PROVIDER` aceita `disabled` (padrão em produção) e `simulated` (fora dela). A API em produção não
  sobe com o simulado. Contratar um provedor é decisão do proprietário.
- **Nenhum aceite é registrado em nome de alguém.** Não há rota nem botão que marque o termo como assinado; só o provedor fará isso.

## 5. O texto oficial e o que o sistema faz hoje

O texto das nove cláusulas entrou como modelo (`PACKAGE_TERM_MODEL_BODY`), palavra por palavra. A única troca é a razão social da cláusula 1, que
vira o campo `{{razao_social}}`. Ele **não é publicado sozinho**: em `/pacotes/termo`, "Usar o modelo oficial" preenche o rascunho, e só o
administrador publica. O arquivo do proprietário não está no repositório, que é público.

O arquivo recebido traz **lacunas para preencher, sem nenhum `{{…}}`**. Os nomes dos campos são os da especificação:

| Campo da especificação | De onde vem no sistema |
|---|---|
| `nome_beneficiario`, `nascimento_beneficiario` | `sale_items.beneficiary_person_id` → `patients.full_name`, `birth_date` |
| `representante_legal` | `package_contracts.legal_representative_person_id`, conferido em `patient_guardians` |
| `nome_contratante`, `cpf_contratante` | `package_contracts.contractor_person_id` → `patients` |
| `pagador_se_diferente` | `sales.payer_person_id`, quando não é o contratante |
| `marca_contratante`, `marca_responsavel` | `package_contracts.debt_assumed_by_person_id` vazio ou preenchido |
| `responsavel_financeiro`, `cpf_responsavel_financeiro` | a mesma coluna, só quando preenchida |

Os demais campos aceitos no texto estão em `package-term-fields.ts`. Um campo desconhecido impede gravar o rascunho do termo.

Pontos em que o texto oficial e o sistema **não combinam**, para decisão do proprietário:

| Texto oficial | Sistema hoje |
|---|---|
| Cláusula 2: a data final é obrigatória | O pacote pode ser vendido sem prazo. O termo mostra a pendência e não segue para assinatura |
| Cláusula 6: na devolução, o desconto do pacote é preservado | O cálculo atual cobra as doses aplicadas pelo preço avulso (`packageRefundCents`) |
| Cláusula 1: reajuste anual em pacotes de mais de 12 meses | Não há cálculo de reajuste |
| Resumo: parcelas, primeiro vencimento e condições | A venda guarda o pagamento já registrado (forma, parcelas e data), sem vencimentos futuros |
| Resumo: "Vacina e marca, se ofertada" | O pacote não guarda marca |
| Cláusula 9: o devedor assina, e só depois a dívida é título executivo | O recebimento vem antes da assinatura |

## 6. Liberação por unidade: `PATIENTS_REDESIGN_UNITS`

- Uma variável só para a ficha, a contratação e o termo, porque uma parte leva à outra. Ids separados por vírgula, ou `*`. Só o servidor do web lê.
- Desligada, voltam a ficha, a venda e o termo anteriores. As escolhas e os documentos **continuam no banco**.
- **Um termo preparado na tela nova** e ainda não enviado fica guardado e reaparece quando a unidade religar. O **enviado ou assinado** abre pelo
  endereço de sempre ("Imprimir termo"), porque o documento guardado é o que vale.
- Se o termo publicado tiver campos `{{…}}`, a página de impressão anterior não sabe preenchê-los: nesse caso, o mesmo endereço abre a tela nova,
  com a variável ligada ou não.

## 7. Migração

`package_contracts`, `package_term_settings`, `package_term_documents` e `package_term_signers`, com RLS forçada, privilégios por coluna e gatilhos
que impedem trocar quem assina, acrescentar assinante depois do envio, mexer no documento enviado ou marcar como assinado um documento sem as
assinaturas. Nenhuma coluna, linha ou regra existente muda. Voltar atrás é apagar as quatro
tabelas, sem perda dos dados anteriores; o roteiro está em `docs/cadastro-e-termo/ATIVACAO.md`. A publicação exige o backup do proprietário.

## 8. Perguntas ao proprietário (padrão conservador já adotado)

1. **Qual unidade liga primeiro?** *Padrão: nenhuma até o OK; sugerida a Serraria.*
2. **Pacote sem data final:** exigir prazo em todos? *Padrão: a venda continua permitida, e o termo mostra a pendência.*
3. **Devolução:** seguir a cláusula 6 ou manter o preço avulso? *Padrão: o cálculo não mudou. Publicar o texto oficial sem resolver isso deixa o
   contrato e o sistema dizendo coisas diferentes.*
4. **Provedor de assinatura:** qual contratar? *Padrão: nenhum; o termo é impresso.*
5. **Quem representa a clínica** em cada unidade, e com que contato? *Padrão: vazio; o termo mostra a pendência.*
6. **Venda com saldo em aberto:** o termo só sai como prévia até a quitação. É o que se quer, se a cláusula do devedor importa justamente nesse
   caso? *Padrão: continua prévia, com a pendência à vista.*
7. **O papel Caixa** pode imprimir o termo com o CPF completo? *Padrão: sim, porque vende, com o mesmo limite e a mesma auditoria do "Mostrar
   completo".*
8. **O jurídico** aprovou o texto? O arquivo diz "Minuta, versão 6". *Padrão: não publicar.*

## 9. Consequências

- A API ganha o módulo `package-terms`. A venda ganha as escolhas por item, opcionais.
- `cpf-lookup`, `contact-fields` e `search` ganharam opções usadas só pela ficha nova. Sem elas, funcionam como antes.
- O expurgo e a exportação da rede incluem as quatro tabelas.
- A barra do total da venda no celular volta com um atraso depois de sair do campo, com a chave ligada ou não: antes, ela reaparecia embaixo do dedo
  e o toque se perdia.
