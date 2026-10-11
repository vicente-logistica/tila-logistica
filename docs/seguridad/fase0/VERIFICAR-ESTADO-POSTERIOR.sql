-- ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
-- Fase 0 · contención C2–C5 — VERIFICAR ESTADO POSTERIOR (100 % SOLO LECTURA)
-- ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
-- Para qué: confirmar, DESPUÉS de aplicar cada medida, que quedó como se esperaba.
-- Las medidas se aplican de a una: mirar SOLO las filas de las medidas ya aplicadas (y siempre BASE y CONTROL).
-- Las filas de medidas todavía no aplicadas darán ok = false: es lo esperado.
-- Después de un ROLLBACK, la medida revertida debe volver a dar ok en VERIFICAR-ESTADO-PREVIO.sql.
--
-- Dónde: STAGING y luego PRODUCCIÓN (SQL Editor de Supabase). Lo corre el usuario, no Claude.
-- Qué devuelve: una fila por chequeo → medida · chequeo · esperado · observado · ok.
--
-- Garantía de solo lectura: UNA sola sentencia SELECT sobre catálogos (pg_policies, pg_class, pg_namespace,
-- pg_attribute). Verificable con: node scripts/staging/auditar-sql-solo-lectura.mjs docs/seguridad/fase0/VERIFICAR-ESTADO-POSTERIOR.sql
-- Nota: cuenta permisos OTORGADOS DIRECTAMENTE (y a PUBLIC). La verificación con has_column_privilege, que además
-- considera membresías, la hace cada migración dentro de su propia transacción.
-- ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
with
pol as (
  select p.tablename as tabla,
         p.policyname as nombre,
         p.cmd as comando,
         p.permissive as tipo,
         cast(to_jsonb(p.roles) as text) as roles,
         coalesce(p.qual, '') as condicion,
         coalesce(p.with_check, '') as condicion_alta
  from pg_policies p
  where p.schemaname = 'public'
    and p.tablename in ('usuarios', 'paradas_viaje', 'viaje_evidencias', 'vehiculos', 'documentacion_chofer')
),
t as (
  select c.oid, c.relname, c.relacl, c.relrowsecurity
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname in ('usuarios', 'paradas_viaje', 'viaje_evidencias')
),
priv_tabla as (
  select t.relname as tabla,
         case when x.grantee = 0 then 'PUBLIC' else pg_get_userbyid(x.grantee) end as rol,
         x.privilege_type as privilegio
  from t
  cross join lateral aclexplode(t.relacl) as x
),
cols as (
  select a.attname as columna, a.attacl
  from t
  join pg_attribute a on a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped
  where t.relname = 'usuarios'
),
priv_col as (
  select cols.columna,
         case when x.grantee = 0 then 'PUBLIC' else pg_get_userbyid(x.grantee) end as rol,
         x.privilege_type as privilegio
  from cols
  cross join lateral aclexplode(cols.attacl) as x
  where cols.attacl is not null
),
filas as (
  select 1 as orden, 'BASE' as medida, 'RLS activo en usuarios, paradas_viaje y viaje_evidencias' as chequeo, '3' as esperado,
         cast((select count(*) from t where t.relrowsecurity) as text) as observado
  union all
  select 2, 'C2', 'existe la policy anon_update_usuarios_permisivo', 'no',
         case when exists (select 1 from pol where pol.tabla = 'usuarios' and pol.nombre = 'anon_update_usuarios_permisivo') then 'sí' else 'no' end
  union all
  select 3, 'C2', 'privilegios UPDATE/DELETE/TRUNCATE de tabla sobre usuarios para anon/authenticated/PUBLIC', '0',
         cast((select count(*) from priv_tabla where priv_tabla.tabla = 'usuarios' and priv_tabla.rol in ('anon', 'authenticated', 'PUBLIC')
                 and priv_tabla.privilegio in ('UPDATE', 'DELETE', 'TRUNCATE')) as text)
  union all
  select 4, 'C3', 'anon_select_usuarios filtra las filas de admin', 'filtra admin',
         coalesce((select case when pol.condicion <> 'true' and pol.condicion like '%admin%' then 'filtra admin' else pol.condicion end
                     from pol where pol.tabla = 'usuarios' and pol.nombre = 'anon_select_usuarios'
                       and pol.comando = 'SELECT' and pol.roles = '["anon"]'), '(no existe)')
  union all
  select 5, 'C3', 'otras policies PERMISSIVE de SELECT para anon/public en usuarios', '0',
         cast((select count(*) from pol where pol.tabla = 'usuarios' and pol.nombre <> 'anon_select_usuarios'
                 and pol.comando in ('SELECT', 'ALL') and pol.tipo = 'PERMISSIVE'
                 and (pol.roles like '%"anon"%' or pol.roles like '%"public"%')) as text)
  union all
  select 6, 'C4', 'SELECT de TABLA sobre usuarios para anon/authenticated/PUBLIC', '0',
         cast((select count(*) from priv_tabla where priv_tabla.tabla = 'usuarios' and priv_tabla.rol in ('anon', 'authenticated', 'PUBLIC')
                 and priv_tabla.privilegio = 'SELECT') as text)
  union all
  select 7, 'C4', 'columnas permitidas legibles por anon (grant por columna)', '12',
         cast((select count(*) from priv_col where priv_col.rol = 'anon' and priv_col.privilegio = 'SELECT'
                 and priv_col.columna in ('id', 'nombre', 'telefono', 'vehiculo', 'tipo_vehiculo', 'vehiculo_activo_id',
                   'bateria_nivel', 'bateria_cargando', 'ultima_senal_at', 'online', 'navegador_preferido', 'categoria_legal')) as text)
  union all
  select 8, 'C4', 'columnas FUERA de las 12 legibles por anon/authenticated/PUBLIC', '0',
         cast((select count(*) from priv_col where priv_col.rol in ('anon', 'authenticated', 'PUBLIC') and priv_col.privilegio = 'SELECT'
                 and priv_col.columna not in ('id', 'nombre', 'telefono', 'vehiculo', 'tipo_vehiculo', 'vehiculo_activo_id',
                   'bateria_nivel', 'bateria_cargando', 'ultima_senal_at', 'online', 'navegador_preferido', 'categoria_legal')) as text)
  union all
  select 9, 'C4', 'columnas permitidas legibles por authenticated (grant por columna)', '12',
         cast((select count(*) from priv_col where priv_col.rol = 'authenticated' and priv_col.privilegio = 'SELECT'
                 and priv_col.columna in ('id', 'nombre', 'telefono', 'vehiculo', 'tipo_vehiculo', 'vehiculo_activo_id',
                   'bateria_nivel', 'bateria_cargando', 'ultima_senal_at', 'online', 'navegador_preferido', 'categoria_legal')) as text)
  union all
  select 10, 'C5A', 'policies de INSERT para anon/public en usuarios', '0',
         cast((select count(*) from pol where pol.tabla = 'usuarios' and pol.comando in ('INSERT', 'ALL')
                 and (pol.roles like '%"anon"%' or pol.roles like '%"public"%')) as text)
  union all
  select 11, 'C5B', 'policies de INSERT para anon/public en viaje_evidencias', '0',
         cast((select count(*) from pol where pol.tabla = 'viaje_evidencias' and pol.comando in ('INSERT', 'ALL')
                 and (pol.roles like '%"anon"%' or pol.roles like '%"public"%')) as text)
  union all
  select 12, 'C5B', 'policies de INSERT para anon/public en paradas_viaje', '0',
         cast((select count(*) from pol where pol.tabla = 'paradas_viaje' and pol.comando in ('INSERT', 'ALL')
                 and (pol.roles like '%"anon"%' or pol.roles like '%"public"%')) as text)
  union all
  select 13, 'CONTROL', 'policies que C2–C5 NO tocan (SELECT/UPDATE de paradas, SELECT de evidencias, vehiculos y documentacion)', '5',
         cast((select count(*) from pol where (pol.tabla, pol.nombre) in (
                 ('paradas_viaje', 'permitir leer paradas anon y authenticated'),
                 ('paradas_viaje', 'permitir actualizar paradas anon y authenticated'),
                 ('viaje_evidencias', 'viaje_evidencias_select'),
                 ('vehiculos', 'vehiculos_select_anon'),
                 ('documentacion_chofer', 'documentacion_chofer_select_anon'))) as text)
)
select filas.medida, filas.chequeo, filas.esperado, filas.observado, (filas.esperado = filas.observado) as ok
from filas
order by filas.orden;
