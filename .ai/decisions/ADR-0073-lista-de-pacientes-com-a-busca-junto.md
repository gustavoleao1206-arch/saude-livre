# ADR-0073 — Lista de Pacientes com a busca junto

- **Situação:** na `develop` desde 23/12/2026, com o OK do proprietário; falta publicar. Pedido do proprietário de 23/12/2026 (arquivo
  `Prompt_Claude_Layout_Pacientes_CCA_Saude.txt`). Contratos 0.96.0, sem migração. **Desligada** até o OK dele, por unidade.
- **Apoia-se em:** ADR-0036 (lista completa, `patients.list`, paginação e limite de buscas), a decisão 7 do M02 (sem a lista completa, a pessoa começa pelos últimos
  abertos), ADR-0062 e ADR-0065 (o padrão de ligar por unidade).
- **Não muda:** cadastro, ficha, vínculos, regras clínicas, permissões, histórico, integrações e as rotas que já existem (`GET /patients`, `POST /patients/search`).

## 1. O problema

A 1073 × 818, com o menu aberto, a tabela começava a cerca de 576 px do topo e só duas linhas cabiam. O caminho "Pacientes > Pacientes", o texto de apoio, as abas e duas
fileiras de letras vinham antes dela. A busca ficava em outra aba, com outro resultado, outra contagem e sem os filtros. Achar uma criança pela mãe exigia abrir a ficha da mãe.

## 2. Decisões

### 2.1 Uma consulta só para a lista e a busca

- `POST /patients/directory`: os filtros da lista mais o termo, opcional, **no corpo**. A página e o total saem da mesma consulta, então nunca discordam.
- **Por que uma rota nova:** `GET /patients` levaria o termo para a URL, e `POST /patients/search` não tem filtros nem páginas. As duas continuam, para a agenda, as
  vendas, a busca do topo e a tela anterior.
- **O termo procura a pessoa e o responsável com vínculo ativo:** nome (todas as palavras, em qualquer ordem, sem acento), CPF, CNS e telefone, com ou sem pontuação.
  Primeiro vem quem casa com o próprio cadastro; depois, os dependentes.
- **Cada dependente diz por quem veio:** "Encontrado pelo responsável: *nome* (mãe)". O nome da mãe só escrito na ficha do menor, que não é vínculo, aparece como "Mãe
  escrita na ficha". A tela não inventa parentesco.
- **Permissões iguais às de antes.** Com `patients.list` na unidade: todos os cadastros da rede, com páginas. Só com `patients.read`: o termo é obrigatório e vêm até 50.
  Nenhum papel ganha acesso.
- **Limite e auditoria iguais:** cada consulta conta no limite por hora, e a busca por identificador sem resultado, no do dia. A auditoria guarda o tipo do termo, a
  quantidade e os filtros, nunca o termo nem nomes.

### 2.2 Pendências: só o que o cadastro já sabe

- O item traz as pendências que a ficha já mostra (`pendingIssuesOf`), com o texto. Nada é deduzido, e nada clínico entra.
- **"Sem pendências" e "Não informado" são coisas diferentes** (`pendingIssuesChecked`). O responsável legal só é conferido no cadastro ativo: o menor inativo sem outra
  pendência aparece como "Não informado".
- Uma pendência aparece em poucas palavras. Duas ou mais viram "N pendências", que abre a lista ali mesmo.

### 2.3 A busca digitada

- Espera **300 ms** de pausa. Enter busca na hora. Limpar volta à lista na hora.
- **Com 10, 12 ou 13 algarismos, espera 1,2 s:** o número pode ser um CPF, um celular ou um CNS pela metade, e cada identificador sem resultado gasta o limite do dia.
- Termo curto demais não vai ao servidor. Depois da pausa, a tela orienta; com Enter, acusa no campo.
- **Resposta antiga é descartada,** mesmo que chegue depois. Ao trocar unidade, situação, inicial ou página, as linhas de antes saem na hora. Quando só o termo muda, elas
  ficam apagadas e sem ação até a resposta, para a tela não piscar, e a contagem some.
- Mudar um filtro no meio da digitação leva o termo junto, num pedido só.

### 2.4 O termo nunca sai da memória da aba

- O endereço leva só filtros, como antes (`aba`, `pagina`, `tamanho`, `situacao`, `unidade`, `inicial`). O termo não vai para URL, título, log, histórico nem armazenamento.
- **A volta da ficha** usa uma memória em JavaScript, da aba: termo, filtros, página, altura e paciente. Vale para a mesma rede, usuário, unidade ativa e permissões. Some ao
  sair, trocar de login ou recarregar. O item "Pacientes" do menu recomeça a lista.
- Na volta, a página aparece na hora e é conferida em segundo plano. Se essa conferência falhar, um aviso diz isso sem apagar a lista.

### 2.5 O desenho

- **Primeira tela:** título com o total, "Novo cadastro" (única ação em destaque), busca, filtros e a lista. "Inicial · Todas" abre as letras; "Inicial · M" sai em um clique.
- **O desenho segue a largura da lista, não a da janela** (container queries). Larga: busca e filtros na mesma linha e coluna de CPF. Média: filtros abaixo da busca, e o CPF
  na segunda linha do nome. Celular: cartões e um painel "Filtros" com a quantidade de ativos.
- **Tabela única em todas as larguras.** No celular o CSS a mostra como lista, com os papéis de tabela mantidos para leitores de tela.
- O nome quebra em vez de ser cortado. O nascimento descreve o link: quem ouve a tela distingue homônimos.
- **Ações no fim da linha:** abrir, alterar e inativar. O que a pessoa não pode fazer aparece com o motivo.
- Erro, vazio, página que ficou vazia e carregando são estados diferentes. "Limpar filtros" vem antes de "Novo cadastro".

### 2.6 A busca especializada continua

A busca por documento estrangeiro e por nome com nascimento só existe na tela anterior de busca. Ela continua, inteira, em "Busca avançada" (`/pacientes?aba=buscar`).

### 2.7 Chave própria

`PATIENTS_LIST_REDESIGN_UNITS`: ids separados por vírgula, ou `*`. Vazia, vale a tela anterior. Não reaproveita `PATIENTS_REDESIGN_UNITS` (ficha e termo), que já está
ligada nas duas unidades: a lista mudaria no ar sem o OK do proprietário.

## 3. Perguntas ao proprietário (padrão já adotado)

1. **Recepção e a lista completa.** Hoje só o Administrador da rede tem `patients.list`. *Padrão: não muda.* Sem ela, a pessoa vê os últimos abertos e usa a busca.
2. **Limite de buscas por hora (300 por pessoa).** A busca durante a digitação consome mais que a do botão. *Padrão: não muda.* Ele ajusta em Configurações.
3. **Quais unidades ligam primeiro.** *Padrão: nenhuma até o OK.*

## 4. Consequências

- Uma rota de leitura a mais, sem tabela nem índice novo. O tempo medido está no parecer (`.ai/reports/T-0110-review.md`).
- Duas telas para a mesma rota até a anterior ser retirada. As duas usam os mesmos dados e a mesma leitura do endereço (`full-list.tsx`).
- A memória da volta se perde ao recarregar a página: é o preço de não guardar dado pessoal no navegador.
