import { RIA_PROFILE, type RiaProfile } from './ria-profile.data.js';

/**
 * Validação local do documento contra o recorte dos perfis oficiais 1.0.0 (ADR-0066): elementos proibidos, mínimos,
 * máximos, valores fixos e extensões. Os códigos já saíram das tabelas (`riaContent`). Não substitui o validador
 * oficial do DATASUS, que o roteiro de homologação manda rodar; impede que um erro nosso chegue à RNDS.
 *
 * Devolve só caminhos (`Immunization.recorded: não permitido`), nunca um valor do documento.
 */
type Node = Record<string, unknown>;
const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && !Array.isArray(v);
const listOf = (v: unknown): unknown[] =>
  v === undefined || v === null ? [] : Array.isArray(v) ? (v as unknown[]) : [v];

/** `occurrence[x]` vale para `occurrenceDateTime`, `occurrenceString`… */
function childrenOf(node: Node, name: string): unknown[] {
  if (!name.endsWith('[x]')) return listOf(node[name]);
  const stem = name.slice(0, -3);
  return Object.keys(node)
    .filter((k) => k.startsWith(stem) && /^[A-Z]/.test(k.slice(stem.length)))
    .flatMap((k) => listOf(node[k]));
}

/** Os nós de um caminho, a partir do recurso: `Immunization.patient.identifier` → todos os `identifier`. */
function nodesAt(resource: Node, path: string): Node[] {
  return path
    .split('.')
    .slice(1)
    .reduce<Node[]>((nodes, name) => nodes.flatMap((n) => childrenOf(n, name)).filter(isNode), [resource]);
}

function checkResource(resource: Node, profile: RiaProfile, problems: string[]): void {
  const type = String(resource.resourceType);
  for (const key of Object.keys(resource)) {
    const known = profile.known.some((k) =>
      k.endsWith('[x]') ? key.startsWith(k.slice(0, -3)) && key !== k.slice(0, -3) : k === key,
    );
    if (key !== 'resourceType' && !known) problems.push(`${type}.${key}: desconhecido`);
  }
  for (const [path, min, max, fixed] of profile.rules) {
    const cut = path.lastIndexOf('.');
    const name = path.slice(cut + 1);
    for (const parent of nodesAt(resource, path.slice(0, cut))) {
      const values = childrenOf(parent, name);
      if (max === 0 && values.length > 0) problems.push(`${path}: não permitido`);
      else if (values.length < min) problems.push(`${path}: obrigatório`);
      else if (max !== null && values.length > max) problems.push(`${path}: repetido`);
      else if (fixed !== undefined && values.some((v) => v !== fixed))
        problems.push(`${path}: valor diferente do fixo`);
      if (values.some((v) => v === '')) problems.push(`${path}: vazio`);
    }
  }
  for (const [parentPath, url, min, max] of profile.extensions) {
    for (const parent of nodesAt(resource, parentPath)) {
      const found = listOf(parent.extension).filter((e) => isNode(e) && e.url === url).length;
      if (found < min || (max !== null && found > max))
        problems.push(`${parentPath}.extension(${url.slice(url.lastIndexOf('/') + 1)}): quantidade errada`);
    }
  }
}

/** Os problemas do documento; lista vazia = segue o perfil. */
export function validateRiaBundle(bundle: unknown): string[] {
  const problems: string[] = [];
  if (!isNode(bundle) || bundle.resourceType !== 'Bundle') return ['Bundle: ausente'];
  if (bundle.type !== 'document') problems.push('Bundle.type: valor diferente do fixo');
  const identifier = bundle.identifier;
  if (!isNode(identifier) || !identifier.system || !identifier.value) problems.push('Bundle.identifier: obrigatório');
  if (!bundle.timestamp) problems.push('Bundle.timestamp: obrigatório');
  const entries = listOf(bundle.entry).filter(isNode);
  const resources = entries.map((e) => e.resource).filter(isNode);
  if (
    resources.length !== 2 ||
    resources[0]!.resourceType !== 'Composition' ||
    resources[1]!.resourceType !== 'Immunization'
  )
    return [...problems, 'Bundle.entry: esperados Composition e Immunization, nesta ordem'];
  for (const [i, resource] of resources.entries()) {
    const type = resource.resourceType as 'Composition' | 'Immunization';
    const profile = RIA_PROFILE[type];
    if (!nodesAt(resource, `${type}.meta`).some((m) => listOf(m.profile).includes(profile.url)))
      problems.push(`${type}.meta.profile: diferente do oficial`);
    if (typeof entries[i]!.fullUrl !== 'string') problems.push(`Bundle.entry[${String(i)}].fullUrl: obrigatório`);
    checkResource(resource, profile, problems);
  }
  const reference = nodesAt(resources[0]!, 'Composition.section.entry').map((e) => e.reference);
  if (reference.length !== 1 || reference[0] !== entries[1]!.fullUrl)
    problems.push('Composition.section.entry: não aponta para a aplicação');
  return problems;
}
