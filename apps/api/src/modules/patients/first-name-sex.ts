import { normalizePersonName, type PatientSex } from '@sl/contracts';

/**
 * Sexo deduzido do primeiro nome (ADR-0069). Lista fechada de nomes inequívocos no Brasil, não regra de terminação:
 * "termina em A é feminino" erra em Acácio, Elias, Isaías, Jonas, Lucas, Tobias e Nicola. Fora da lista, a rotina não
 * responde — e não gravar é sempre melhor do que gravar errado num dado de saúde.
 *
 * **Só nomes comuns, escolhidos sem olhar a base.** O repositório é público: um nome raro ou de grafia única, tirado do
 * cadastro, revelaria um paciente. Nunca acrescente nomes a partir da base; esses ficam para o balcão.
 *
 * As chaves já estão normalizadas por `normalizePersonName` (minúsculas, sem acento e sem pontuação).
 */
const names = (list: string): ReadonlySet<string> => new Set(list.split(' '));

/** Nomes usados nos dois sexos no Brasil. Ficam de fora de propósito: conferem que ninguém os acrescentou às listas. */
export const AMBIGUOUS_FIRST_NAMES: ReadonlySet<string> = names(
  'adair alair ariel darci darcy dirlei dominique elair francis gil irani ivani jaci juceli juraci lucimar ' +
    'nicola noa noah rai rosimar sami sasha taina tie valdeci yael',
);

export const FEMALE_FIRST_NAMES: ReadonlySet<string> = names(
  'abigail adelaide adelia adriana adriane adriele agatha agda agnes aida alana alba alda alessandra alexandra ' +
    'alexia alice alicia aline alzira amalia amanda amelia ana anabel anabela analu ananda anastacia andrea ' +
    'andreia andressa andreza angela angelica angelina anita anna anne antonella antonia aparecida ariadne ariana ' +
    'ariane arlete aurea aurora ayla barbara beatriz bela belinda benedita berenice bernadete bernardete betania ' +
    'betina bianca brena brenda bruna caetana camila camille candida carina carla carmela carmem carmen carol ' +
    'carolaine carolina caroline cassandra cassia catarina catia cecilia celeste celia celina cibele cicera ' +
    'cinthia cintia clara clarice clarissa claudete claudia claudiana claudineia cleia cleide cleonice cleusa ' +
    'conceicao consuelo cora creusa cristiana cristiane cristina dafne daiana daiane daisy dalila dalva damiana ' +
    'dandara daniela daniele daniella danielle danila dara debora deborah deise denise diana dilma dina dinah ' +
    'djanira dolores domitila dora doralice doris dulce dulcineia edilene edileuza edite edith edivania edna ' +
    'eduarda elaine elba elen elena eleonora eliana eliane elis elisa elisabete elisabeth elisandra elisangela ' +
    'elise eliza elizabete elizabeth elizangela ellen eloa eloah eloisa elza ema emanuela emanuele emanuelle ' +
    'emanuelly emilia emilly emily enedina eneida erica erika esmeralda estefania estefany estela estella ester ' +
    'esther etelvina eugenia eulalia eunice eva evelin eveline evelyn fabiana fabiola fatima fernanda filomena ' +
    'flavia flora florinda franciane franciele francielle francine francisca gabriela gabriele gabriella ' +
    'gabrielle gabrielly geisa genoveva georgia geovana geovanna geralda germana gertrudes giane gilda gilvania ' +
    'giovana giovanna gisela gisele giselle gislaine gloria graca graciela graziela graziele grazielle ' +
    'guilhermina helen helena helga heloisa heloise heloiza hilda hortencia hosana iara iasmim iasmin ida ieda ' +
    'ilda ilma ines ingrid iolanda iracema irene irma isa isabel isabela isabella isabelle isabelly isadora ' +
    'isaura isis ivana ivanete ivanilda ivete ivone ivonete izabel izabela izabella izabelle izadora izaura ' +
    'jacinta jacira jackeline jacqueline jamile jamily janaina jandira jane janete janice janine jaqueline jasmim ' +
    'jasmin jeane jenifer jennifer jessica joana joaquina joelma jordana joseane josefa josefina josiane josilene ' +
    'josineide jovelina joyce jucara judite judith julia juliana juliane julieta jurema jussara justina kamila ' +
    'kamilla karen karina karine karla karolaine karolina karoline kassia katarina katia kauane keila kelly ' +
    'kemilly kesia ketlyn klara laila lais lana lara larissa laura lavinia laysa lea leandra leda leia leila ' +
    'lenice leonilda leonor leonora leticia lia liana lidia lidiane ligia lilia lilian liliana liliane lina ' +
    'lindalva lis lisandra livia liz lorena lorraine lorrayne louise lourdes luana lucelia lucia luciana luciane ' +
    'lucila lucilene lucimara lucinda lucineia lucineide ludmila ludmilla luisa luiza luma luna luzia luzinete ' +
    'lydia mabel madalena mafalda magali magda magnolia maiara maira maisa maite malu malvina manoela manuela ' +
    'mara marcela marcella marcelle marcia margarete margareth margarida maria mariah mariana mariane marianna ' +
    'marianne maricelia mariela marieta marilda marilena marilene marilia marilza marina marinalva marineide ' +
    'marines marinete marisa marisete maristela maritza mariza marlene marli marluce marlucia marta martha ' +
    'martina matilde maura mayara mayra meire melina melissa mercedes mercia micaela michele michelle michely ' +
    'mikaela milena milene milla mirela mirella miriam mirian mirna monica monique morgana nadia nadja naiara ' +
    'nair naira nara natali natalia natalie natalina natasha nathalia nathaly nayara nayla neide neiva nelma ' +
    'neusa neuza nicole nicolle nilda nilza nina nivia noemi noemia nora norma nubia odete odila ofelia olga ' +
    'olimpia olinda olivia otilia paloma pamela paola patricia paula paulina penelope perla petronila pietra ' +
    'poliana polyana priscila priscilla quezia quiteria rafaela rafaella raiane raimunda raissa ramona raquel ' +
    'rayane rayssa rebeca rebecca regiane regina rejane renata rita roberta romilda rosa rosalia rosalina ' +
    'rosalinda rosana rosane rosangela rosaria roseane roselaine roseli rosemary rosemeire rosiane rosilda ' +
    'rosilene rosimeire rosineide roxana rute ruth sabrina salete samanta samantha samara samilly samira sandra ' +
    'sandy sara sarah selma serena severina sheila shirley silmara silvana silvania silvia simone sirlene socorro ' +
    'sofia solange sonia sophia sophie soraia soraya stefani stefany stela stella stephanie stephany suelen sueli ' +
    'suellen suely susana suzana suzane sylvia tabata tainara tais taisa talia talita tamara tamires tania ' +
    'tarsila tatiana tatiane taynara telma teodora teresa teresinha tereza terezinha thainara thais thaisa thalia ' +
    'thalita thamires thayna thaynara theodora ursula valentina valeria valesca valquiria vanda vanessa vania ' +
    'vera veridiana veronica vilma violeta virginia vitoria viviana viviane waleska walkiria wanda wanessa yara ' +
    'yasmim yasmin yolanda yvone zelia zenaide zilda zilma zoe zoraide zulmira',
);

export const MALE_FIRST_NAMES: ReadonlySet<string> = names(
  'abel abelardo abilio abraao adalberto adao adelmo ademar ademir adenilson adilson admilson adolfo adriano ' +
    'afonso agenor agnaldo agostinho aguinaldo ailton airton alan alberto alcides aldemir aldo alessandro alex ' +
    'alexandre alexsandro alfredo allan almir aloisio aluisio alvaro amadeu amarildo amaro amauri americo amilcar ' +
    'anderson andre anibal anselmo anthony antonio apolonio ariovaldo aristides arlindo armando arnaldo arthur ' +
    'artur augusto aureliano aurelio ayrton baltazar bartolomeu basilio batista belmiro benedito benicio benjamim ' +
    'benjamin bento bernardino bernardo breno brian bruno bryan caetano caio caique caleb calebe camilo carlos ' +
    'cassiano cassio caua celio celso cesar charles christian cicero cirilo ciro claudemir claudinei claudio ' +
    'claudionor cleber cleiton clemente clodoaldo clovis conrado cosme cristian cristiano cristovao damiao daniel ' +
    'danilo dante dario davi david decio deivid delfim demetrio denilson denis dennis diego dimas diogenes diogo ' +
    'dionisio dirceu divino djalma domingos douglas durval eder edgar edgard edilson edimilson edinaldo edison ' +
    'edivaldo edmilson edmundo edson eduardo edvaldo edvan egidio elcio elias eliezer elio eliseu elton elvis ' +
    'emanoel emanuel emerson emilio enrico enzo epaminondas eraldo erasmo eric erick erico erik erinaldo erivaldo ' +
    'ernani ernesto estevam estevao euclides eugenio euripedes eustaquio evaldo evandro evaristo everaldo everson ' +
    'everton ezequias ezequiel fabiano fabio fabricio faustino fausto felicio felipe felix fernando filipe ' +
    'firmino flaviano flavio florencio floriano florisvaldo francisco franklin frederico gabriel gael gaspar ' +
    'genesio genivaldo geovane geovani geraldo germano gerson getulio gilberto gildo gilmar gilson gilvan giovane ' +
    'giovani giovanni givaldo glauber glauco goncalo gregorio guilherme gustavo hamilton haroldo heitor helder ' +
    'helio helton henrique herbert hercules heriberto hermes hernani higor hilario hildebrando hilton honorio ' +
    'horacio hudson hugo humberto iago ian icaro igor inacio irineu isaac isac isaias isidoro ismael israel italo ' +
    'itamar ivaldo ivan ivanildo ivo jacinto jackson jaco jacob jader jailson jaime jair jairo janio jarbas jean ' +
    'jeferson jefferson jeremias jeronimo jesse jesus jhonatan joabe joao joaquim joel johnny jonas jonatan ' +
    'jonatas jonathan jorge jose joselito josenildo joseph josias josivaldo josue jovelino juan juarez julian ' +
    'juliano julio junior juscelino justino juvenal juvencio kaio kaique kauan kaue kelvin kevin klaus kleber ' +
    'laercio laerte lauro lazaro leandro leo leonardo leoncio leonel leonidas leopoldo levi lincoln lindolfo ' +
    'lineu lino lisandro lorenzo lourenco lourival luan luca lucas lucca luciano lucio luis luiz maicon manoel ' +
    'manuel marcel marcelino marcelo marcio marco marcos mariano mario marlon martim martinho mateus matheus ' +
    'matias mauricio maurilio mauro max maxwell maykon michael michel miguel milton misael moacir moacyr moises ' +
    'murilo narciso natan natanael nathan nelio nelson nereu nestor newton nicanor nicodemos nicolas nicolau nilo ' +
    'nilson nilton nivaldo noe noel norberto octavio odair olavo olegario olimpio olivio omar onofre orlando ' +
    'oscar osmar osorio osvaldo oswaldo otacilio otaviano otavio otto ovidio pablo pascoal paulo pedro pericles ' +
    'pietro placido plinio rafael raimundo ramiro ramon raphael raul reginaldo reinaldo renan renato renildo ' +
    'ricardo rivaldo roberto robson rodolfo rodrigo roger rogerio romario romeu romulo ronald ronaldo ronan roque ' +
    'ruan rubem rubens rui ruy ryan salomao salvador samuel sandoval sandro santiago saulo sebastiao sergio ' +
    'severino sidnei sidney silas silvano silverio silvestre silvio simao tadeu tales tarcisio telmo teodoro ' +
    'teofilo thales theo theodoro thiago thomas thomaz tiago timoteo tito tobias tomas tomaz ubirajara ubiratan ' +
    'ulisses urbano vagner valdemar valdemir valdir valentim valerio valmir valter vanderlei vicente victor ' +
    'vinicius vitor vladimir wagner waldemar waldir wallace walter wanderley wanderson washington welington ' +
    'wellington wendel wesley wilian william willian wilson xavier yago yan yuri zacarias zeferino',
);

/** A primeira palavra do nome civil normalizado: "Maria José" → `maria`; "José Maria" → `jose`. */
export const firstNameOf = (fullName: string): string => normalizePersonName(fullName).split(' ')[0] ?? '';

/**
 * `female`, `male` ou `null` quando o primeiro nome é ambíguo ou está fora do dicionário. Nunca devolve
 * `not_informed`: essa opção é escolha de quem cadastra (ADR-0048).
 */
export function sexFromFirstName(fullName: string): Extract<PatientSex, 'female' | 'male'> | null {
  const first = firstNameOf(fullName);
  if (!first || AMBIGUOUS_FIRST_NAMES.has(first)) return null;
  if (FEMALE_FIRST_NAMES.has(first)) return 'female';
  if (MALE_FIRST_NAMES.has(first)) return 'male';
  return null;
}
