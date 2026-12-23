# ADR-0066 — Envio ao DATASUS (RNDS): transmissor oficial por unidade, conferência antes de repetir e tela nova

- **Situação:** construída e na `develop` desde 23/12/2026. Pedido do proprietário de 22/12/2026. Entra **desligada**. Não publicada, não
  homologada: nada foi transmitido à RNDS, nem ao ambiente de homologação.
- **Apoia-se em:** ADR-0013 (a fila `rnds_outbox`), ADR-0014 (cartão de vacinas), ADR-0020 (cofre do certificado A1), ADR-0060 (códigos do catálogo).
- **Contratos:** 0.88.0. **Migração:** `20261222230000_m08_envio_datasus`, só de acréscimo.
- **Fontes oficiais:** `docs/envio-datasus/FONTES.md`. **Mapa de campos:** `docs/envio-datasus/MAPA-DE-CAMPOS.md`.

## 1. O que o exame do módulo achou

1. A aplicação e a pendência de envio já nasciam juntas, na mesma transação, pela unidade que aplicou. Venda, agenda, pagamento, nota e pacote nunca
   criavam envio. **Isto não mudou.**
2. O transmissor FHIR existia só em teste. Não havia credencial por unidade, teste de conexão nem caminho de configuração.
3. O documento divergia do perfil oficial 1.0.0: título, campo proibido (`Immunization.recorded`), data do registro e contato de hanseníase (BCG).
4. O estorno de uma dose confirmada punha na fila uma exclusão remota **automática**.
5. Não havia retificação, histórico de tentativas nem versões. Um retorno incerto parava sem caminho de volta.
6. Corrigir um cadastro não retomava a fila. O CNS do vacinador era o copiado na aplicação, mesmo depois de corrigido.
7. Nada protegia a dose já registrada pelo sistema anterior, que também envia à RNDS.
8. O painel contava linhas da fila, não aplicações.

## 2. Decisões do envio

- **Uma fila só, a que já existia.** A linha ganhou o tipo `replace` (retificação). A chave única por aplicação e tipo dá o limite oficial: a RNDS aceita
  uma substituição por documento.
- **Um ambiente por instalação** (`RNDS_ENVIRONMENT`). Cada linha leva o ambiente em que foi tentada, e a fila só pega linhas do próprio ambiente.
  Homologação em instalação de produção só é aceita num banco com `homolog` no nome: dado real não vai para lá por engano.
- **O canal é da unidade** (`rnds_unit_settings`, por ambiente): identificador do solicitante, CNES autorizado, validade da credencial, início do envio e
  liga/desliga. Uma credencial nunca vale para outra unidade. O certificado é o A1 do CNPJ da unidade, no cofre que já existe.
- **O início do envio nunca é no passado.** Dose aplicada antes dele fica "Anterior ao início do envio", em conferência, até alguém dizer que já foi
  registrada por outra via ou liberar o envio. Nada é retransmitido ao instalar.
- **Conferir antes de repetir.** Só o 429 garante que nada foi gravado. Queda, tempo esgotado, 5xx, 408, 409, 201 sem identificador e as recusas de
  "indisponível" viram "Em conferência": a fila consulta pelo identificador local (o id da aplicação). Achou um registro válido, vincula. Só volta para a
  fila depois de a RNDS dizer **duas vezes**, com 10 minutos entre elas, que o registro não existe. Consulta sem resposta nunca autoriza repetir.
- **O que vai sair fica guardado antes de sair** (`rnds_outbox.sent_requester_id` e `sent_sealed`, cifrado). Se a resposta se perde e a credencial ou o
  cadastro mudam no meio, a consulta usa o identificador do solicitante do envio, e a versão guardada é a que a RNDS recebeu.
- **A exclusão se confirma pela resposta:** 204, 410 ("Gone", como descreve a NT 9/2021) ou o registro que deixa de existir em duas consultas.
- **Exclusão ou retificação recusada não prende a dose.** Quem pode decidir encerra com `keep`: nada mudou na RNDS, e o registro aceito continua valendo.
- **A pausa é da unidade.** O 429 e o `Retry-After` param a unidade inteira, sem gastar as tentativas das outras doses. A recusa de acesso no serviço de
  registros também: a tela mostra "Acesso recusado" e nada mais sai até um teste de conexão dar certo. Pausar a unidade vale já para a próxima dose do lote.
- **"Confirmado" exige evidência:** HTTP 201 com o identificador no `Location` (igual ao do `Content-Location`, quando vier), ou a consulta que devolve um
  documento `final` único com o nosso identificador.
- **Exclusão remota é sempre decisão de uma pessoa**, com permissão, causa e motivo. A NT 9/2021 só admite duas causas: pessoa errada e registro duplicado. O
  estorno só abre a pendência; "Manter na RNDS" também a encerra.
- **A mesma dose nunca fica em dobro.** Estornada e aplicada de novo, ela tem outra aplicação e outro registro na fila. Enquanto a RNDS guarda (ou pode
  guardar) o anterior, o novo espera, como "Espera o registro anterior". Sai sozinho quando o anterior é excluído, ou quando a consulta prova que ele não
  chegou. Se o anterior foi mantido, saiu por outra via ou é de antes do início do envio, só uma pessoa decide: vale o anterior (`external`) ou envia mesmo
  assim (`release`), com motivo.
- **Retificação** (`Composition.relatesTo` com `replaces`, mesmo identificador local e o id anterior): permissão `applications.reverse`, motivo e
  confirmação, com o que muda na tela antes. Reenvia os cadastros corrigidos e o contexto (grupo, condição maternal). Lote, dose, via e local são
  imutáveis na aplicação: erro ali é estorno e nova aplicação, como já era. **Mudou em 23/12/2026 (ADR-0072):** a correção feita na Central sai como a
  retificação oficial do registro original.
- **A fila retoma sozinha.** Cada recusa guarda uma impressão digital (HMAC) do conteúdo. Mudou o conteúdo, porque alguém corrigiu qualquer cadastro, a
  dose volta para a fila. Não há gancho em cada tela de cadastro.
- **O CNS do vacinador é o do registro em vigor da mesma pessoa**; a cópia da aplicação vale quando o registro não tem CNS.
- **Falhas passageiras** repetem em 1, 5, 15, 60, 120, 240, 480 e 1.440 minutos, com o limite em `RNDS_RETRY_LIMIT` (padrão 8), e respeitam o `Retry-After`.
  O mesmo limite vale para os reenvios sem efeito: a cada 8, a dose para e pede uma pessoa. As que param juntas voltam juntas (`POST …/resume`).
- **Token** reaproveitado pelo tempo devolvido. A RNDS devolve `expires_in` em milissegundos (1800000); o valor é conferido e limitado a 30 minutos.
- **Validação local** em duas camadas: o cadastro (o que falta, e onde corrigir) e o documento, contra um recorte dos perfis oficiais 1.0.0 (CC0).

- **A trava da exclusão fica também no banco.** Nem a versão anterior do sistema, rodando sobre o banco migrado, consegue pedir a exclusão sem a decisão
  `exclude` de uma pessoa. Por isso voltar a versão exige `RNDS_PROVIDER=disabled` (`docs/envio-datasus/ATIVACAO.md`, seção 5).

## 3. Decisões dos códigos

- **Nenhum código aproximado.** A dose do CRM vira código oficial só quando o significado é o mesmo **e** a tabela do PNI admite a dose para aquela vacina
  no Serviço Privado. "Reforço" é o 38 ("Reforço") ou o 6 ("1º Reforço"), conforme o que a tabela admite para a vacina; se admite os dois, o 38, de nome igual.
- "Dose anual" não tem código igual: fica pendente, para o responsável técnico. O mesmo vale para o anticorpo monoclonal (59 e 60, por frasco).
- Os códigos 68, 73 e 92 estão inativos na tabela oficial, e o cadastro deixa de aceitá-los. O 119 (clesrovimabe) entrou.
- As tabelas levam a versão e a data da conferência; a tela de configuração avisa quando a revisão vence.

## 4. Decisões da tela

- Liga por unidade (`OFFICIAL_RECORDS_REDESIGN_UNITS`). Vazia, vale o painel anterior, com os mesmos dados.
- Quatro indicadores que contam **aplicações** e filtram a mesma lista. A situação sai de uma expressão só, usada na contagem, no filtro e na linha.
  Indicador, situação e prazo valem um por vez: o número clicado é sempre o de linhas.
- Com a variável vazia, a única mudança visível é o nome no menu e na aba do navegador, "Envio ao DATASUS". A tela anterior mantém o título dela.
- Uma ação por linha. O painel lateral mostra o que aconteceu, o motivo, a próxima tentativa e a correção.
- A visão de todas as unidades só junta as unidades em que a pessoa pode ler aplicações.
- A tela se atualiza sozinha a cada 30 segundos pelo resumo, que não traz dado de pessoa. A lista é auditada, e só é relida quando a marca do resumo
  (`revision`) muda, ou quando a pessoa pede.
- "Retificar" aparece em toda dose aceita, para quem pode: cadastro corrigido ou contexto errado. Sem nada diferente, a API recusa.

## 5. O que fica para o proprietário

Dose anual e monoclonais, vacinas com código inativo, CPF ou CNS do profissional, desligar o envio do sistema anterior e a data de cada unidade. As
recomendações estão em `docs/envio-datasus/PENDENCIAS.md`.
