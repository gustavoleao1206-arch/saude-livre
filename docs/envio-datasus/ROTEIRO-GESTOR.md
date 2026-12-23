# Roteiro do gestor: credenciar a unidade na RNDS

Fonte: Manual de apoio para solicitação de credenciais (46 páginas), portal de serviços do DATASUS. Quem faz é a pessoa responsável pela clínica, com a
própria conta gov.br. **Senha, certificado e arquivo `.pfx` nunca vão para o chat, e-mail ou WhatsApp.**

## Antes de começar, para cada unidade

- [ ] **CNES ativo, no nome da CCA.** Sem CNES não há credencial. Se estiver no nome de outra empresa, regularizar antes.
- [ ] **Responsável cadastrado no CNES da unidade.** O portal só aceita um gestor que conste lá.
- [ ] **Aplicadores com CNS e vínculo no CNES da unidade.** A RNDS recusa a dose de quem não tem.
- [ ] **Certificado A1 (e-CNPJ), ICP-Brasil, na validade.** O mesmo usado no CRM: a credencial fica presa a ele.
- [ ] **Decidido:** uma credencial por CNPJ ou uma só com as unidades como "filhos". Recomendação: uma por CNPJ, porque o CRM usa o certificado de cada CNPJ.

## Pedir a credencial de homologação

1. Entrar em <https://servicos-datasus.saude.gov.br/> e abrir o serviço **RIA, Registro de Imunobiológico Administrado**.
2. Clicar em **Solicitar Acesso para Homologação** e entrar com o gov.br.
3. Origem da solicitação: **Outros** (estabelecimento privado).
4. Certificado digital: enviar o `.cer` (só a parte pública). É o mais seguro. Clicar em "Validar chave pública" até aparecer "Válido".
5. Estabelecimento: digitar o CNES e clicar em "Consultar". Conferir nome, telefone e e-mail.
6. Estabelecimentos filhos: **Não**, se for uma credencial por CNPJ.
7. Gestor responsável: CPF ou CNS, e conferir e-mail e telefone. A resposta chega por esse e-mail.
8. Sistema solicitante:

   | Campo | Resposta |
   |---|---|
   | Nome | CCA Saúde (Saúde Livre CRM) |
   | Versão | A da publicação (pedir à sessão principal) |
   | Linguagem | TypeScript (Node.js) |
   | Arquitetura | Web, REST |
   | Banco de dados | PostgreSQL 18 |
   | Aplicação web | Sim |
   | Endereço IP público | O do servidor do CRM (está no painel da hospedagem) |
   | Equipe | A situação real: própria ou terceirizada |

9. Integração com outros sistemas do Ministério: responder pelo que existe hoje, inclusive o envio do sistema anterior.
10. Portfólio: **RIA**, com as operações de envio, consulta, substituição e exclusão. Informar as doses por dia (mínimo, máximo e pico).
11. Ler o resumo e o termo de uso. O aceite é seu.

A análise leva até 72 horas úteis. Acompanhar em **Solicitações**. Se for negada, "Visualizar Justificativa" mostra o motivo.

## Depois de aprovada

1. Em **Gerenciar Credenciais**, abrir a solicitação e copiar o **identificador do solicitante**. Não é o CNES. Não é senha: pode ser digitado na tela do CRM.
2. Avisar quem faz a integração, para seguir o `ROTEIRO-INTEGRADOR.md`.

## Pedir a produção

1. Receber do integrador o arquivo de evidências (PDF ou PNG, até 10 MB).
2. Em **Gerenciar Credenciais**, abrir a solicitação aprovada e clicar em **Solicitar acesso ao Ambiente de produção**. Carregar as evidências.
3. Esperar a resposta por e-mail, de novo até 72 horas úteis.
4. **Antes de ligar:** pedir a quem cuida do sistema anterior que pare de enviar as doses da unidade, com data e hora. As duas vias ligadas ao mesmo tempo
   registram a dose duas vezes.
5. Seguir o passo 4 do `ATIVACAO.md`.

## Quando algo mudar

| Mudou | O que fazer no portal |
|---|---|
| Renovei o certificado | Gerenciar Credenciais › Produção › Alterar informações, e enviar o novo |
| Mudou o gestor, o telefone ou o IP | O mesmo caminho |
| Abri outra unidade | Nova solicitação, ou incluir como filho |
| A credencial está no nome de outra pessoa | Solicitações › Adquirir titularidade, com justificativa e ofício assinado pelo gov.br |
