# ADR-0047 — A consulta de CPF preenche também a mãe, os telefones e o endereço

- **Situação:** aceita (15/12/2026); ampliado pelo ADR-0048 (o sexo e o e-mail também passam a ser lidos). Altera os itens 1 (tela), 2 (contrato) e 4 (minimização) e a seção LGPD do
  ADR-0046. O resto do ADR-0046 continua valendo: Assertiva Localize v3, finalidade 1, token, tempo máximo, limite de
  uso, auditoria e nada guardado da resposta.
- **Pedido do proprietário (15/12/2026):** "Quando digitar o cpf deverá também cadastrar o nome da mae os dados
  telefonicos e endereco mais recente".

## Contexto

Pelo ADR-0046, a API lia da resposta da Assertiva só o nome e a data de nascimento. Telefones, e-mails e endereços eram
descartados. O proprietário pediu que a mesma consulta preencha também o nome da mãe, os telefones e o endereço mais
recente.

A referência da API Localize foi lida em 15/12/2026 (`integracao.assertivasolucoes.com.br/v3/portal/localize/reference`,
`GET /localize/v3/cpf`, exemplo de resposta com dados fictícios). A mesma resposta da finalidade 1 já traz:

- `resposta.dadosCadastrais.maeNome` (além de `maeCpf` e `maeDataNascimento`);
- `resposta.telefones.moveis[]` e `resposta.telefones.fixos[]`. Cada telefone tem `numero` (por exemplo
  `(11) 99898-9898`), `relacao` (por exemplo `Direto`), `naoPerturbe`, `ultimoContato` e `aplicativos` (`whatsApp`
  nos celulares, `whatsAppBusiness` nos fixos);
- `resposta.enderecos[]`, com `tipoLogradouro` (por exemplo `R`), `logradouro`, `numero`, `complemento`, `bairro`,
  `cidade`, `uf`, `cep`, `latitude`, `longitude` e `precisaoCep`. **Nenhum endereço traz data**, e a documentação não diz
  a ordem da lista.

Não há consulta nova nem custo a mais: é a mesma chamada, só que a API passa a ler mais campos dela.

## Decisão

### 1. O que a API lê da resposta

| Campo | Origem na Assertiva | Regra |
|---|---|---|
| Nome da mãe | `dadosCadastrais.maeNome` | o mesmo tratamento do nome (sem caracteres de controle, espaços juntados, até 150 caracteres); com menos de 2 caracteres, `null` |
| WhatsApp | `telefones.moveis[]` | o **primeiro celular** com `aplicativos.whatsApp: true` |
| Telefone | `telefones.moveis[]`, depois `telefones.fixos[]` | o **primeiro outro número**: primeiro os celulares, depois os fixos |
| Endereço | `enderecos[0]` | o **primeiro da lista** (ver "endereço mais recente" abaixo) |

**Telefones:**
- Só entram os números com `relacao` igual a `Direto`, ou sem `relacao`. Um número com outra relação pode ser de outra
  pessoa e fica de fora.
- O número passa pela mesma validação do cadastro (DDD e número, ou internacional com `+`) e sai em E.164. Número
  inválido ou repetido fica de fora.
- No máximo dois, como no cadastro (`PATIENT_PHONES_MAX`): o telefone e o WhatsApp. Sem celular com WhatsApp, vem só o
  telefone.
- `naoPerturbe`, `ultimoContato`, `hotphone`, `plus` e `whatsAppBusiness` não são usados.

**Endereço:**
- `tipoLogradouro` abreviado vira a palavra inteira antes do logradouro (`R` → `Rua`, `AV` → `Avenida`, `TV` →
  `Travessa`, `AL` → `Alameda`, `PC`/`PCA` → `Praça`, `EST` → `Estrada`, `ROD` → `Rodovia`, `LG` → `Largo`). Outro tipo
  entra como veio. Se o logradouro já começa com o tipo, ele não se repete.
- O texto fica como a Assertiva manda (em geral, em maiúsculas e sem acento), só sem caracteres de controle e nos
  tamanhos do cadastro: logradouro 150, número 20, complemento 80, bairro 80, cidade 80.
- O CEP tem de ter 8 dígitos, e a UF tem de ser uma das 27. Senão, o campo vem `null`.
- O número pode vir como número ou texto; vira texto.
- Sem logradouro e sem CEP, o endereço vem `null`.
- `latitude`, `longitude` e `precisaoCep` não são usados.

**Endereço mais recente:** a Assertiva não informa a data dos endereços. A API usa o primeiro da lista, que é o que a
Assertiva põe em primeiro. **A conferir no primeiro teste real**, com o CPF do proprietário: se o primeiro endereço é o
atual.

**Continuam descartados na hora**, sem chegar ao serviço, à tela, ao banco ou aos logs: os e-mails, `maeCpf`,
`maeDataNascimento`, `sexo`, `rg`, `situacaoCadastral`, `obitoProvavel`, os blocos "adicionados" e de avaliação de
telefones, participações em empresas, histórico profissional, renda estimada, redes sociais, registros profissionais,
comentários, o histórico de consultas, o `alerta` e o `cabecalho`.

### 2. Contrato (0.58.0)

`PatientCpfLookupResult` ganha três campos, sempre presentes:
- `motherName`: texto ou `null`;
- `phones`: lista de `Phone` (`number` em E.164 e `whatsapp`), com no máximo 2 itens. Lista vazia quando não há;
- `address`: `Address` (o mesmo formato da ficha) ou `null`.

Com `matched: false`, os três vêm vazios (`null`, `[]` e `null`).

### 3. Tela (T-0088, Codex)

- O botão continua sendo só pelo CPF. A consulta passa a preencher também o nome da mãe, o telefone, o WhatsApp e o
  endereço, além do nome e da data de nascimento.
- **Campo vazio é preenchido. Campo já digitado e diferente vai para a escolha** "Usar os dados da consulta?", como já
  acontece com o nome e a data. Nada digitado é trocado sem a escolha da pessoa.
  - O endereço é um bloco: se a pessoa já digitou alguma parte e ela difere da consulta, o endereço inteiro entra na
    escolha. Assim um endereço nunca fica com a rua de um e o número de outro.
  - Com "Mãe não declarada" marcada, o nome da mãe encontrado também entra na escolha. Usar a consulta desmarca a opção.
- **Menor de idade não recebe telefone**: o menor usa os telefones dos responsáveis.
- **Só os campos que estão na tela** recebem valor (o cadastro embutido no agendamento, do T-0080, inclusive). Nada é
  gravado sem a pessoa ver.
- O preenchimento do endereço **não dispara a consulta do CEP**: seria outra chamada externa, e ela trocaria o que veio
  da Assertiva.
- O aviso depois da consulta pede para conferir com a pessoa, principalmente o telefone e o endereço, que podem estar
  desatualizados.

### 4. Consulta simulada (`simulated`, atualizada)

Ganha dados fictícios, fixos para o mesmo CPF: o nome da mãe, um telefone fixo `(82) 3333-XXXX`, um WhatsApp
`(82) 99999-XXXX` (os `XXXX` são os 4 últimos dígitos do CPF) e um endereço em Maceió (CEP 57000-000). O CPF que começa
com `001` é encontrado **sem** mãe, telefone e endereço, para testar a ausência. As regras do `999` e do `000` não mudam.

## LGPD

- **Finalidade:** continua a **1** (confirmação de identidade): identificar corretamente a pessoa que está no balcão,
  que confere os dados antes de salvar. A finalidade é a mesma da consulta; só o uso da resposta aumenta.
- **Minimização:** sai do servidor só o CPF, como antes. Da resposta, passam a ser usados o nome, a data de nascimento,
  o nome da mãe, até dois telefones e um endereço. O resto é descartado. Nada da resposta é guardado: só o que a pessoa
  salva no cadastro.
- **Exatidão:** telefone e endereço de base de dados podem estar desatualizados. Por isso a tela pede a conferência, e
  nada é trocado sem a escolha da pessoa.
- **Pendências do proprietário antes de ligar em produção** (atualizam as do ADR-0046):
  1. Contrato com a Assertiva como operadora (sem mudança);
  2. **Política de privacidade:** avisar que o CPF é consultado na Assertiva para confirmar a identidade e completar o
     cadastro com o nome da mãe, o telefone e o endereço, que a pessoa confere;
  3. **Inventário de dados:** registrar também os novos dados usados (nome da mãe, telefones e endereço);
  4. **Confirmar com quem cuida da LGPD** que a finalidade 1 cobre o preenchimento dos contatos. Se não cobrir, a troca
     para a finalidade 5 (legítimo interesse) pede outro ADR e a decisão do proprietário.

## Consequências

- O cadastro novo fica quase todo preenchido com o CPF. A pessoa confere e corrige.
- O texto do endereço vem como a Assertiva manda, em geral em maiúsculas e sem acento.
- **A conferir no primeiro teste real** (somam-se aos do ADR-0046):
  - se o primeiro endereço da lista é o atual;
  - se o telefone da própria pessoa vem com `relacao: "Direto"`. Se vier com outro rótulo, nenhum telefone é preenchido
    e a regra precisa de ajuste;
  - o formato do `numero` dos telefones.
