/**
 * Gera `src/core/auth/data/common-passwords.txt`, a lista local de senhas comuns usada pela
 * política de senha (`auth.password_too_common`, M01 2.4.5 / NIST 800-63B 3.1.1.2).
 *
 *   pnpm --filter @sl/api exec tsx src/scripts/generate-common-passwords.ts
 *
 * Composição (sem baixar nada da internet — o arquivo é reproduzível a partir deste script):
 * - senhas e padrões notoriamente mais usados (listas públicas de vazamentos, de conhecimento
 *   geral), padrões de teclado e sequências;
 * - palavras e nomes comuns em pt-BR (senha, Brasil, times, religião, família, nomes próprios,
 *   cidades do Nordeste, meses), palavras-base das senhas-padrão corporativas (mudar, trocar,
 *   bemvindo, provisoria...) e termos do próprio sistema (saúde, vacina, clínica);
 * - combinações com os sufixos mais frequentes ("senha123456", "flamengo123") e repetições
 *   ("senhasenha").
 * Tudo em minúsculas e sem acento. A política (`password-policy.ts`) normaliza a senha do
 * mesmo jeito e também compara o "miolo" sem prefixos/sufixos de dígitos e símbolos e sem a
 * troca de letras por símbolos ("S3nh@2026!" → "senha"), o que cobre anos, datas e símbolos
 * sem precisar listar cada combinação.
 */
import { writeFileSync } from 'node:fs';

const GLOBAL_COMMON = `
123456 password 12345678 qwerty 123456789 12345 1234 111111 1234567 dragon 123123 baseball abc123
football monkey letmein 696969 shadow master 666666 qwertyuiop 123321 mustang 1234567890 michael
654321 superman 1qaz2wsx 7777777 121212 000000 qazwsx 123qwe killer trustno1 jordan jennifer zxcvbnm
asdfgh hunter buster soccer harley batman andrew tigger sunshine iloveyou charlie robert thomas hockey
ranger daniel starwars klaster 112233 george computer michelle jessica pepper 1111 zxcvbn 555555
11111111 131313 freedom 777777 pass maggie 159753 aaaaaa ginger princess joshua cheese amanda summer
love ashley nicole chelsea biteme matthew access yankees 987654321 dallas austin thunder taylor matrix
welcome admin administrator login passw0rd password1 password123 p@ssw0rd p@ssword qwerty123 1q2w3e4r
1q2w3e4r5t 1q2w3e zaq12wsx q1w2e3r4 q1w2e3r4t5 asdf1234 asdfghjkl qwertyui 123abc abcd1234 abcdef
abcdefg abcdefgh iloveyou1 secret letmein1 welcome1 changeme default guest root toor test test123
testing hello hello123 whatever lovely flower baby angel angels beautiful butterfly chocolate cookie
family friends forever google internet liverpool arsenal manchester barcelona realmadrid juventus
pokemon naruto minecraft fortnite samsung iphone apple microsoft windows linux oracle cisco dragonball
harrypotter spiderman blink182 metallica nirvana slipknot superstar rockstar sexy hottie lovers
babygirl princesa teamo jesus christ blessed peanut purple orange banana pepsi coffee qwer1234
1q2w3e4r5t6y 1q2w3e4r5t6y7u8i q1w2e3r4t5y6 zaq1xsw2 1qaz2wsx3edc qazwsxedc qazwsxedcrfv !qaz@wsx
!qaz2wsx 1qazxsw2 zaq1zaq1 qwerty12345 qwertyuiop123 asdfghjkl123 zxcvbnm123 abc12345 abcd12345
aa123456 a123456 a1b2c3d4 a1b2c3 1a2b3c4d 123456a 123456abc 123456789a 1234qwer 123qweasd 123qweasdzxc
qweasdzxc qweasd 1qaz!qaz 147258369 147258 159357 741852963 963852741 789456123 456789 987654
123654 321654 102030 101010 202020 1234554321 12344321 11223344 1122334455 123123123 112233445566
00000000 0000000000 99999999 88888888 12121212 69696969 password12 password1234 password! passwordpassword
iloveyou123 letmein123 welcome123 admin123 admin1234 administrator1 root123 test1234 guest123 qwerty1
monkey123 dragon123 master123 shadow123 sunshine1 princess1 football1 baseball1 superman1 batman123
`;

const PT_BR = `
senha senha1 senha12 senha123 senha1234 senha12345 senha123456 minhasenha minhasenha123 senhasenha
senhaforte senhasegura senhanova novasenha trocarsenha mudarsenha alterarsenha mudar123 trocar123
senhadoemail senhadobanco senhapadrao senhateste senhaacesso acesso acessar entrar entrada usuario
mudar trocar alterar bemvindo bemvinda boasvindas temporaria temporario provisoria provisorio padrao
inicial senhainicial primeiroacesso novoacesso trocaragora mudaragora
usuarios administrador administracao gerente gerencia financeiro estoque recepcao recepcionista caixa
brasil brasileiro brasileira brasil2026 flamengo corinthians palmeiras saopaulo santos vasco vascodagama
fluminense botafogo gremio internacional cruzeiro atletico atleticomineiro galo bahia esporteclubebahia
vitoria sportrecife sport nautico santacruz fortaleza ceara csa crb coritiba athletico goias paysandu
remo mengao timao verdao tricolor colorado fogao mengo urubu porco peixe raposa leao vozao
amor amorzinho meuamor teamo teamomuito euteamo amoreterno amorverdadeiro paixao saudade felicidade
alegria esperanca fe vida minhavida jesus jesuscristo jesusteama jesuseosenhor deus deusefiel deuseamor
deusmeama deusnocomando deusefiel123 senhor senhorjesus gloria gloriaadeus aleluia amem fe123
familia minhafamilia mamae papai mae pai filho filha filhos meusfilhos amigo amigos amizade princesa
principe gatinha gatinho lindinha lindinho lindo linda bonita bonito morena moreno loira neguinho
neguinha beleza bebe bebezinho pretinha pretinho docinho mozao mozinho vida123 amor123 teamo123
saude saudelivre saudelivrecrm vacina vacinas vacinacao vacinar clinica clinicas imunizacao imunizar
enfermagem enfermeira enfermeiro aplicador medico medica hospital farmacia paciente pacientes
maceio recife salvador fortaleza natal joaopessoa aracaju teresina saoluis alagoas pernambuco bahia
nordeste riodejaneiro brasilia minasgerais belohorizonte curitiba portoalegre manaus belem goiania
carnaval futebol cerveja chocolate batata abacaxi banana morango laranja cachorro gato passarinho
borboleta flor florzinha estrela sol lua ceu mar praia verao inverno primavera outono
janeiro fevereiro marco abril maio junho julho agosto setembro outubro novembro dezembro
segunda terca quarta quinta sexta sabado domingo
maria joao jose ana antonio francisco carlos paulo pedro lucas luiz luis marcos gabriel rafael
daniel marcelo bruno eduardo felipe raimundo rodrigo manoel mateus andre fernando fabio leonardo
gustavo guilherme leandro tiago thiago anderson ricardo marcio jorge sebastiao alexandre roberto
edson diego vitor sergio claudio matheus juliana adriana marcia fernanda patricia aline sandra camila
amanda bruna jessica leticia julia luciana vanessa mariana gabriela vera larissa claudia beatriz
luana rita sonia renata eliane josefa simone natalia cristiane carla debora rosangela jaqueline
rosa daniela aparecida marlene terezinha raimunda andreia fabiana lucia raquel angela rafaela joana
luzia elaine isabela isabel valeria priscila heloisa lara alice sophia laura helena valentina manuela
enzo miguel arthur heitor bernardo davi theo samuel pietro benicio
`;

const PATTERNS = `
qwertyuiopasdfghjkl qwertyuiopasdfghjklzxcvbnm asdfghjklzxcvbnm 1q2w3e4r5t6y7u8i9o0p q1w2e3r4t5y6u7i8o9p0
1qaz2wsx3edc4rfv zaq1xsw2cde3vfr4 qazwsxedcrfvtgb qazwsxedcrfvtgbyhn !qaz@wsx#edc !qaz@wsx#edc$rfv
1qaz@wsx3edc 1qaz!qaz2wsx@wsx zxcvbnmasdfghjkl poiuytrewq lkjhgfdsa mnbvcxz 0987654321 9876543210
abcdefghijkl abcdefghijklmnop abcdefghijklmnopqrstuvwxyz abcabcabcabc abc123abc123 abcd1234abcd1234
123456789012 1234567890123 12345678901234 123456789abc abc123456789 123456789qwerty qwerty123456789
aaaaaaaaaaaa 111111111111 000000000000 123123123123 121212121212 112233445566 111222333444
`;

/** Sufixos mais frequentes; os demais (anos, símbolos) são cobertos pela normalização da política. */
const SUFFIXES = ['1', '12', '123', '1234', '12345', '123456', '1234567', '12345678', '123456789', '@123', '!', '2026'];

const words = (block: string): string[] =>
  block
    .split(/\s+/)
    .map((w) => w.trim().toLowerCase())
    .filter((w) => w !== '');

const bases = [...new Set([...words(GLOBAL_COMMON), ...words(PT_BR)])].filter((w) => w.length >= 3);
const variations = new Set<string>(words(PATTERNS));
for (const base of bases) {
  for (const suffix of SUFFIXES) variations.add(base + suffix);
  variations.add(base + base);
}

// Palavras-base entram em qualquer tamanho (a política compara o "miolo" da senha sem os
// sufixos/prefixos de dígitos e símbolos); variações só a partir de 8 caracteres.
const list = [...new Set([...bases, ...[...variations].filter((p) => p.length >= 8 && p.length <= 128)])].sort();
const header = [
  '# Senhas comuns recusadas pela política de senha (auth.password_too_common).',
  '# Gerado por apps/api/src/scripts/generate-common-passwords.ts — não edite à mão.',
  '# Uma senha (ou palavra-base) por linha, em minúsculas e sem acento; # inicia comentário.',
  `# Total: ${list.length} entradas.`,
];
const target = new URL('../core/auth/data/common-passwords.txt', import.meta.url);
writeFileSync(target, `${[...header, ...list].join('\n')}\n`);
console.warn(`common-passwords.txt: ${list.length} entradas`);
