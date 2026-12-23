import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const print = (text: string) => process.stdout.write(`${text}\n`);
import {
  RNDS_GROUP_CODES,
  RNDS_IMMUNOBIOLOGICALS,
  RNDS_MANUFACTURERS,
  RNDS_ROUTE_CODES,
  RNDS_SITE_CODES,
} from '@sl/contracts';

/**
 * Conferência das tabelas do envio ao DATASUS com o pacote oficial (ADR-0066, `docs/envio-datasus/TABELAS.md`).
 *
 * Uso: `tsx src/scripts/rnds-official-package.ts <pasta do pacote descompactado> [--perfil]`. Só lê os arquivos JSON da
 * pasta; não acessa a internet nem o banco. Mostra os códigos novos, retirados ou inativados, para uma pessoa decidir.
 * Com `--perfil`, regrava `ria-profile.data.ts` a partir dos perfis oficiais.
 */
interface Concept {
  code: string;
  display?: string;
  property?: { code: string; valueBoolean?: boolean; valueCode?: string; valueString?: string }[];
  concept?: Concept[];
}
interface Element {
  id: string;
  min?: number;
  max?: string;
  sliceName?: string;
  type?: { code: string; profile?: string[] }[];
  [key: string]: unknown;
}

const [folder, flag] = process.argv.slice(2);
if (!folder) throw new Error('Informe a pasta do pacote oficial descompactado');
const read = (name: string) => JSON.parse(readFileSync(join(folder, name), 'utf8')) as Record<string, unknown>;

const flat = (list: Concept[]): Concept[] => list.flatMap((c) => [c, ...flat(c.concept ?? [])]);
const inactive = (c: Concept): boolean =>
  (c.property ?? []).some(
    (p) =>
      (p.code === 'inactive' && p.valueBoolean === true) ||
      (p.code === 'status' && /inativ|inactive|retired/i.test(p.valueCode ?? p.valueString ?? '')) ||
      (p.code === 'active' && p.valueBoolean === false),
  );

/** `subset`: o CRM só usa parte da tabela, então os códigos a mais do pacote saem só como contagem. */
function compare(system: string, local: readonly { code: string; inactive?: boolean }[], subset = false): void {
  const file = readdirSync(folder!).find((f) => f === `CodeSystem-${system}.json`);
  if (!file) return void print(`${system}: não está neste pacote`);
  const cs = read(file) as { version?: string; concept?: Concept[] };
  const official = new Map(flat(cs.concept ?? []).map((c) => [c.code, c]));
  const mine = new Map(local.map((c) => [c.code, c]));
  const added = [...official.values()].filter((c) => !mine.has(c.code)).map((c) => `${c.code} ${c.display ?? ''}`);
  const removed = [...mine.keys()].filter((c) => !official.has(c));
  const status = [...official.values()]
    .filter((c) => mine.has(c.code) && inactive(c) !== !!mine.get(c.code)!.inactive)
    .map((c) => `${c.code} ${inactive(c) ? 'inativado' : 'reativado'}`);
  print(
    `${system} ${cs.version ?? ''}: ${String(official.size)} códigos oficiais, ${String(mine.size)} no CRM${subset ? ' (só os usados)' : ''}`,
  );
  for (const [label, items] of [
    ['novos', subset ? [] : added],
    ['retirados', removed],
    ['situação diferente', status],
  ] as const)
    if (items.length) print(`  ${label}: ${items.join('; ')}`);
}

compare('BRImunobiologico', RNDS_IMMUNOBIOLOGICALS);
compare('BRFabricantePNI', RNDS_MANUFACTURERS, true);
compare(
  'BRGrupoAtendimento',
  RNDS_GROUP_CODES.map((code) => ({ code })),
  true,
);
compare('BRViaAdministracao', Object.values(RNDS_ROUTE_CODES), true);
compare('BRLocalAplicacao', Object.values(RNDS_SITE_CODES), true);

if (flag === '--perfil') {
  const PROFILES = {
    Composition: 'StructureDefinition-BRRegistroImunobiologicoAdministradoRotina-2.0.json',
    Immunization: 'StructureDefinition-BRImunobiologicoAdministrado-3.0.json',
  };
  const out: string[] = [];
  for (const [type, file] of Object.entries(PROFILES)) {
    const sd = read(file) as { url: string; version?: string; snapshot: { element: Element[] } };
    const elements = sd.snapshot.element;
    const known = elements.filter((e) => /^[A-Za-z]+\.[A-Za-z[\]]+$/.test(e.id)).map((e) => e.id.split('.')[1]!);
    const slices = elements.filter((e) => e.sliceName && e.type?.[0]?.profile?.[0] && /extension:[^.]+$/.test(e.id));
    const rules = elements
      .filter((e) => e.id.includes('.') && !e.id.includes(':'))
      .map((e) => {
        const fixed = Object.entries(e).find(([k]) => k.startsWith('fixed') || k.startsWith('pattern'))?.[1];
        return { path: e.id, min: e.min ?? 0, max: e.max ?? '*', fixed: typeof fixed === 'string' ? fixed : undefined };
      })
      .filter((r) => r.min > 0 || r.max !== '*' || r.fixed);
    out.push(`  ${type}: {
    url: '${sd.url}',
    known: ${JSON.stringify(known)},
    rules: [
${rules
  .map(
    (r) =>
      `      ['${r.path}', ${String(r.min)}, ${r.max === '*' ? 'null' : r.max}${r.fixed ? `, ${JSON.stringify(r.fixed)}` : ''}],`,
  )
  .join('\n')}
    ],
    extensions: [
${slices
  .map(
    (e) =>
      `      ['${e.id.replace(/\.extension:[^.]+$/, '')}', '${e.type![0]!.profile![0]!}', ${String(e.min ?? 0)}, ${e.max === '*' ? 'null' : e.max!}],`,
  )
  .join('\n')}
    ],
  },`);
  }
  const target = join(import.meta.dirname, '../modules/official-records/ria-profile.data.ts');
  writeFileSync(
    target,
    `/**
 * Recorte dos perfis oficiais do pacote \`br.gov.saude.ria.fhir\` 1.0.0 (CC0-1.0), gerado por
 * \`src/scripts/rnds-official-package.ts --perfil\`. Não edite à mão. Cada regra: caminho, mínimo, máximo (\`null\` = sem
 * limite) e valor fixo; cada extensão: onde fica, endereço, mínimo e máximo.
 */
export interface RiaProfile {
  readonly url: string;
  readonly known: readonly string[];
  readonly rules: readonly (readonly [path: string, min: number, max: number | null, fixed?: string])[];
  readonly extensions: readonly (readonly [parent: string, url: string, min: number, max: number | null])[];
}
export const RIA_PROFILE: Readonly<Record<'Composition' | 'Immunization', RiaProfile>> = {
${out.join('\n')}
};
`,
  );
  print(`Perfil gravado em ${target}`);
}
