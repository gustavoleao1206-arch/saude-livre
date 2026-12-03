/**
 * ADR-0034 (E1 da quinta revisão e revisão final da sexta versão): a regra das migrações de dados. Toda migração depois
 * da do encerramento que grave em tabela de rede filtra as redes que operam (`job_tenant_ids()`, ou
 * `closing_started_at IS NULL`), NO PRÓPRIO COMANDO: uma migração que mexesse na rede lacrada mudaria dado que está no
 * arquivo entregue, e a eliminação dela recusaria.
 *
 * A conferência é por comando, e não pelo arquivo: um comando filtrado não cobre outro sem filtro no mesmo arquivo. Os
 * blocos `$$ ... $$` e as strings contam como parte do comando. O SQL dinâmico (`EXECUTE` com um comando que grava) sem
 * o filtro também aparece: a conferência não sabe a tabela, e alguém precisa olhar.
 */

/** Os comandos de um script SQL, sem os comentários de linha: separados por `;` fora de strings e de blocos `$tag$`. */
export function sqlStatements(sql: string): string[] {
  const out: string[] = [];
  let current = '';
  let i = 0;
  while (i < sql.length) {
    const rest = sql.slice(i);
    if (rest.startsWith('--')) {
      const end = sql.indexOf('\n', i);
      i = end === -1 ? sql.length : end;
      continue;
    }
    if (sql[i] === "'") {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'" && sql[j + 1] === "'") j += 2;
        else if (sql[j] === "'") break;
        else j += 1;
      }
      current += sql.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    const tag = /^\$[A-Za-z_]*\$/.exec(rest)?.[0];
    if (tag) {
      const end = sql.indexOf(tag, i + tag.length);
      const stop = end === -1 ? sql.length : end + tag.length;
      current += sql.slice(i, stop);
      i = stop;
      continue;
    }
    if (sql[i] === ';') {
      if (current.trim()) out.push(current.trim());
      current = '';
      i += 1;
      continue;
    }
    current += sql[i];
    i += 1;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

const WRITES =
  /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM|MERGE\s+INTO|TRUNCATE(?:\s+TABLE)?|COPY)\s+(?:ONLY\s+)?(?:"?public"?\.)?"?([a-z_][a-z0-9_]*)"?/gi;
const DYNAMIC_WRITE = /\bEXECUTE\b[\s\S]*\b(?:INSERT|UPDATE|DELETE|MERGE|TRUNCATE|COPY)\b/i;
const FILTER = /job_tenant_ids\s*\(\s*\)|closing_started_at\s+IS\s+NULL/i;

/** Os comandos do script que gravam em tabela de rede (ou por SQL dinâmico) sem o filtro das redes que operam. */
export function unfilteredTenantWrites(sql: string, tenantTables: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  for (const statement of sqlStatements(sql)) {
    if (FILTER.test(statement)) continue;
    const touched = [...statement.matchAll(WRITES)].map((m) => m[1]!.toLowerCase()).filter((t) => tenantTables.has(t));
    if (touched.length > 0) problems.push([...new Set(touched)].join(', '));
    else if (DYNAMIC_WRITE.test(statement)) problems.push('SQL dinâmico');
  }
  return problems;
}
