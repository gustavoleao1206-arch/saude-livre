"""Conferência somente leitura, em PostgreSQL descartável com dados sintéticos.
Uso: python3 conferir.py ID_CONTAINER sl_dev 2026-12-16 antes.json [referencia.json]
"""
import datetime
import hashlib
import json
from pathlib import Path
import subprocess
import sys

container, banco, dia, destino, *anterior = sys.argv[1:]
if banco not in {"sl_dev", "sl_restore"} or not subprocess.check_output(
    ["docker", "inspect", "--format", "{{.Name}}", container], text=True
).startswith("/sl-cca-"):
    raise ValueError("Use somente a instância local de ensaio sl-cca-*")
datetime.date.fromisoformat(dia)


def consultar(sql):
    return subprocess.check_output(
        ["docker", "exec", "-i", container, "psql", "-U", "postgres", "-d", banco,
         "-qXAt", "-v", "ON_ERROR_STOP=1"],
        input="begin isolation level repeatable read read only; set local time zone 'UTC';\n" + sql + "\ncommit;",
        text=True,
    )


def ident(nome):
    return '"' + nome.replace('"', '""') + '"'


ref = json.loads(Path(anterior[0]).read_text()) if anterior else None
colunas = json.loads(consultar("""
select json_object_agg(t,c) from (
select table_name t, json_agg(column_name order by ordinal_position) c
from information_schema.columns join information_schema.tables using (table_schema,table_name,table_catalog)
where table_schema='public' and table_type='BASE TABLE' and table_name <> '_prisma_migrations'
group by table_name) s;
"""))
originais = ref["colunas"] if ref else colunas
if any(set(cols) - set(colunas.get(t, [])) for t, cols in originais.items()):
    raise ValueError("Tabela ou coluna de referência ausente")
consultas = []
for tabela, cols in sorted(originais.items()):
    # A projeção preserva NULL, a precisão numérica e o vínculo entre todas as colunas de cada linha.
    consultas.append(f"""select json_build_array(count(*),encode(sha256(convert_to(
    coalesce(string_agg(length(j)::text || ':' || j, '' order by j collate "C"),''),'UTF8')),'hex'))
    from (select to_jsonb(d)::text as j from (select {','.join(map(ident,cols))}
    from public.{ident(tabela)}) d) x;""")

consultas.append(f"""
with g as (
select b.tenant_id,b.unit_id,p.vaccine_id,l.product_id,l.id origem,l.lot_number,l.expires_on,
b.on_hand fisico,b.reserved,b.blocked,case when l.expires_on < date '{dia}' then b.on_hand else 0 end vencido,
case when l.expires_on < date '{dia}' then 0 else b.on_hand-b.reserved-b.blocked end livre,0 pendente
from stock_balances b join stock_lots l on b.lot_id=l.id and b.tenant_id=l.tenant_id
join vaccine_products p on p.id=l.product_id and p.tenant_id=l.tenant_id
union all
select tenant_id,unit_id,vaccine_id,null,id,lot_number,expires_on,doses_remaining,0,0,0,0,doses_remaining
from stock_pending_items
)
select json_build_object('posicoes',count(*),'fisico',sum(fisico),'reservado_bruto',sum(reserved),
'bloqueado_bruto',sum(blocked),'vencido_lote',sum(vencido),'disponivel',sum(livre),'pendente',sum(pendente),
'transito',(select coalesce(sum(doses_sent-coalesce(doses_received,0)),0) from stock_transfer_lines l
join stock_transfers t on l.transfer_id=t.id and l.tenant_id=t.tenant_id where t.status='in_transit'),
'custo_das_entradas',(select sum(acquisition_cost)::text from stock_receipt_items),
'custo_conhecido_pendente',(select sum(doses_remaining*unit_cost_per_dose)::text from stock_pending_items),
'por_origem',encode(sha256(convert_to(coalesce(string_agg(to_jsonb(g)::text,chr(10)
order by tenant_id,unit_id,vaccine_id,product_id,origem),''),'UTF8')),'hex')) from g;
""")
linhas = [json.loads(s) for s in consultar("\n".join(consultas)).splitlines()]
if len(linhas) != len(originais)+1:
    raise ValueError("Resultado incompleto")
res = {"dia": dia, "colunas": originais, "tabelas": dict(zip(sorted(originais),linhas[:-1])), "posicao":linhas[-1]}
Path(destino).write_text(json.dumps(res, sort_keys=True, indent=2)+"\n")
print(len(originais), "tabelas", sum(n for n, h in linhas[:-1]), "registros", linhas[-1])
if ref and res != ref:
    raise ValueError(["Dados divergentes"] + [k for k,v in ref["tabelas"].items() if res["tabelas"].get(k)!=v])
