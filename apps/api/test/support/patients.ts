import { randomInt, randomUUID } from 'node:crypto';
import { isValidCpf, type Patient } from '@sl/contracts';
import type { TestBrowser } from './auth-app.js';

/** CPF sintético válido (dígitos verificadores calculados), nunca uma lista externa. */
export function cpfValido(base?: string): string {
  for (;;) {
    const digits = (base ?? Array.from({ length: 9 }, () => randomInt(10)).join('')).padStart(9, '0').slice(0, 9);
    const nums = digits.split('').map(Number);
    const dv = (ds: number[]) => {
      const sum = ds.reduce((acc, d, i) => acc + d * (ds.length + 1 - i), 0);
      const r = (sum * 10) % 11;
      return r === 10 ? 0 : r;
    };
    const d1 = dv(nums);
    const cpf = `${digits}${d1}${dv([...nums, d1])}`;
    // O CPF sorteado não começa com `999` nem `000`: na consulta de CPF simulada (ADR-0012) eles são "fora do ar" e
    // "situação suspensa", e um sorteio desses (1 em 1.000) derrubava a matriz de isolamento ao acaso.
    if (!base && /^(999|000)/.test(cpf)) continue;
    if (isValidCpf(cpf)) return cpf;
    if (base) throw new Error(`base de CPF inválida: ${base}`);
  }
}

/** CNS sintético válido (provisório, começando por 7: soma ponderada divisível por 11). */
export function cnsValido(): string {
  for (;;) {
    const head = `7${Array.from({ length: 13 }, () => randomInt(10)).join('')}`;
    const sum = head.split('').reduce((acc, d, i) => acc + Number(d) * (15 - i), 0);
    const last = (11 - (sum % 11)) % 11;
    if (last < 10) return `${head}${last}`;
  }
}

/** Cabeçalho de idempotência novo (obrigatório nos POST de criação do M02). */
export const chave = (): { headers: Record<string, string> } => ({ headers: { 'Idempotency-Key': randomUUID() } });

/** Data `AAAA-MM-DD` de `anos` atrás (no fuso UTC; folga de 2 dias para não cair no aniversário). */
export function nascidoHa(anos: number, hoje = new Date()): string {
  const d = new Date(Date.UTC(hoje.getUTCFullYear() - anos, hoje.getUTCMonth(), hoje.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - 2);
  return d.toISOString().slice(0, 10);
}

export interface Familia {
  readonly termoId: string;
  readonly maeId: string;
  readonly filhoId: string;
  readonly vinculoId: string;
  readonly eventoId: string;
  readonly maeCpf: string;
  readonly nomeMae: string;
}

/**
 * Uma família pelo caminho da API (sessão de quem tem `patients.write` e `admin.settings.manage`
 * de rede): termo de lembretes publicado, criança "ainda sem CPF" cadastrada junto com a mãe
 * (responsável legal) e o consentimento inicial dado pela mãe.
 */
export async function semearFamilia(nav: TestBrowser, rotulo: string, hoje = new Date()): Promise<Familia> {
  const draft = await nav.post('/consent-terms', {
    purpose: 'vaccination_reminders',
    body: `Autorizo lembretes de vacinação (${rotulo}). Texto de demonstração, sem validade jurídica.`,
  });
  if (draft.status !== 201) throw new Error(`rascunho do termo: ${draft.status} ${JSON.stringify(draft.body)}`);
  const termoId = (draft.body as { id: string }).id;
  const pub = await nav.post(`/consent-terms/${termoId}/publish`);
  if (pub.status !== 200) throw new Error(`publicação do termo: ${pub.status} ${JSON.stringify(pub.body)}`);

  const maeCpf = cpfValido();
  const nomeMae = `Maria Isolamento ${rotulo}`;
  const res = await nav.post(
    '/patients',
    {
      fullName: `Joana Isolamento ${rotulo}`,
      birthDate: nascidoHa(4, hoje),
      sex: 'female',
      cpfPending: true,
      motherName: nomeMae,
      guardians: [
        {
          newGuardian: {
            fullName: nomeMae,
            birthDate: nascidoHa(30, hoje),
            cpf: maeCpf,
            phones: [{ number: '82 98877-6655', whatsapp: true }],
          },
          relationship: 'mother',
          isLegal: true,
          isFinancial: true,
        },
      ],
      initialConsents: [
        {
          purpose: 'vaccination_reminders',
          channels: ['whatsapp'],
          termId: termoId,
          givenBy: 'guardian',
          givenByGuardianIndex: 0,
          method: 'verbal_in_person',
        },
      ],
    },
    chave(),
  );
  if (res.status !== 201) throw new Error(`cadastro da família: ${res.status} ${JSON.stringify(res.body)}`);
  const filho = res.body as Patient;
  const consents = await nav.get(`/patients/${filho.id}/consents`);
  return {
    termoId,
    maeId: filho.guardians[0]!.guardian.id,
    filhoId: filho.id,
    vinculoId: filho.guardians[0]!.id,
    eventoId: (consents.body as { history: { id: string }[] }).history[0]!.id,
    maeCpf,
    nomeMae,
  };
}

let seq = 0;
const NOMES = ['Ana', 'Bruna', 'Caio', 'Davi', 'Elisa', 'Fábio', 'Gabi', 'Heitor', 'Iara', 'João', 'Lia', 'Mário'];
const SOBRENOMES = ['Albuquerque', 'Barreto', 'Cavalcanti', 'Dantas', 'Feitosa', 'Gusmão', 'Holanda', 'Lins'];

/** Nome fictício único na execução (evita provável duplicidade entre casos). */
export function nomeFicticio(prefixo?: string): string {
  seq += 1;
  const nome = NOMES[seq % NOMES.length]!;
  const sobrenome = SOBRENOMES[Math.floor(seq / NOMES.length) % SOBRENOMES.length]!;
  return `${prefixo ?? nome} ${sobrenome} ${String.fromCharCode(65 + (seq % 26))}${String.fromCharCode(65 + ((seq / 26) % 26))}`;
}

/** Adulto completo (CPF, telefone, nascimento e sexo). */
export const adulto = (hoje: Date, over: Record<string, unknown> = {}) => ({
  fullName: nomeFicticio(),
  birthDate: nascidoHa(35, hoje),
  sex: 'female',
  cpf: cpfValido(),
  phones: [{ number: '82 98877-1122', whatsapp: true }],
  ...over,
});

/** Responsável novo (mãe) para o corpo do cadastro de um menor. */
export const maeNova = (hoje: Date, over: Record<string, unknown> = {}) => ({
  newGuardian: { ...adulto(hoje), isPatient: false },
  relationship: 'mother',
  isLegal: true,
  isFinancial: true,
  ...over,
});

/** Criança de `anos` com a mãe cadastrada junto. */
export const criancaComMae = (hoje: Date, anos = 5, over: Record<string, unknown> = {}) => ({
  fullName: nomeFicticio(),
  birthDate: nascidoHa(anos, hoje),
  sex: 'male',
  cpfPending: true,
  guardians: [maeNova(hoje)],
  ...over,
});
