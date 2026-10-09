-- ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
-- Fase 0 · contención C2–C5 — VERIFICAR ESTADO PREVIO (100 % SOLO LECTURA)
-- ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
-- Para qué: confirmar, ANTES de aplicar cada medida, que la base sigue como en la foto de producción del 2026-09-19
-- (docs/staging/sql/05-rls-policies.sql y 06-grants.sql). Si una fila da ok = false, NO aplicar esa medida: avisar.
--
-- Dónde: primero en STAGING, después en PRODUCCIÓN (SQL Editor de Supabase). Lo corre el usuario, no Claude.
-- Qué devuelve: una fila por chequeo → medida · chequeo · esperado · observado · ok.
--
-- Garantía de solo lectura: UNA sola sentencia SELECT que lee únicamente catálogos (pg_policies, pg_class,
-- pg_namespace, pg_attribute) y usa solo funciones de introspección. No lee datos de ninguna tabla.
-- Verificable con: node scripts/staging/auditar-sql-solo-lectura.mjs docs/seguridad/fase0/VERIFICAR-ESTADO-PREVIO.sql
-- (también lo comprueba supabase/tests/fase0Contencion.test.mjs).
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
  select 2, 'C2', 'existe la policy anon_update_usuarios_permisivo (UPDATE, anon, true)', 'sí',
         case when exists (select 1 from pol where pol.tabla = 'usuarios' and pol.nombre = 'anon_update_usuarios_permisivo'
                             and pol.comando = 'UPDATE' and pol.condicion = 'true') then 'sí' else 'no' end
  union all
  select 3, 'C2', 'anon tiene UPDATE de tabla sobre usuarios', 'sí',
         case when exists (select 1 from priv_tabla where priv_tabla.tabla = 'usuarios' and priv_tabla.rol = 'anon'
                             and priv_tabla.privilegio = 'UPDATE') then 'sí' else 'no' end
  union all
  select 4, 'C3', 'existe anon_select_usuarios (SELECT, PERMISSIVE, rol anon)', 'sí',
         case when exists (select 1 from pol where pol.tabla = 'usuarios' and pol.nombre = 'anon_select_usuarios'
                             and pol.comando = 'SELECT' and pol.tipo = 'PERMISSIVE' and pol.roles = '["anon"]') then 'sí' else 'no' end
  union all
  select 5, 'C3', 'condición de anon_select_usuarios', 'true',
         coalesce((select pol.condicion from pol where pol.tabla = 'usuarios' and pol.nombre = 'anon_select_usuarios'), '(no existe)')
  union all
  select 6, 'C3', 'otras policies PERMISSIVE de SELECT para anon/public en usuarios', '0',
         cast((select count(*) from pol where pol.tabla = 'usuarios' and pol.nombre <> 'anon_select_usuarios'
                 and pol.comando in ('SELECT', 'ALL') and pol.tipo = 'PERMISSIVE'
                 and (pol.roles like '%"anon"%' or pol.roles like '%"public"%')) as text)
  union all
  select 7, 'C4', 'anon tiene SELECT de tabla sobre usuarios', 'sí',
         case when exists (select 1 from priv_tabla where priv_tabla.tabla = 'usuarios' and priv_tabla.rol = 'anon'
                             and priv_tabla.privilegio = 'SELECT') then 'sí' else 'no' end
  union all
  select 8, 'C4', 'grants por columna en usuarios para anon/authenticated/PUBLIC', '0',
         cast((select count(*) from priv_col where priv_col.rol in ('anon', 'authenticated', 'PUBLIC')) as text)
  union all
  select 9, 'C4', 'existen las 12 columnas que lee el navegador', '12',
         cast((select count(*) from cols where cols.columna in ('id', 'nombre', 'telefono', 'vehiculo', 'tipo_vehiculo',
                 'vehiculo_activo_id', 'bateria_nivel', 'bateria_cargando', 'ultima_senal_at', 'online',
                 'navegador_preferido', 'categoria_legal')) as text)
  union all
  select 10, 'C5A', 'existe anon_insert_usuarios_no_admin (INSERT, anon, rol cliente/chofer)', 'sí',
         case when exists (select 1 from pol where pol.tabla = 'usuarios' and pol.nombre = 'anon_insert_usuarios_no_admin'
                             and pol.comando = 'INSERT' and pol.roles = '["anon"]'
                             and pol.condicion_alta like '%cliente%' and pol.condicion_alta like '%chofer%') then 'sí' else 'no' end
  union all
  select 11, 'C5B', 'existe viaje_evidencias_insert (INSERT, public, true)', 'sí',
         case when exists (select 1 from pol where pol.tabla = 'viaje_evidencias' and pol.nombre = 'viaje_evidencias_insert'
                             and pol.comando = 'INSERT' and pol.roles = '["public"]' and pol.condicion_alta = 'true') then 'sí' else 'no' end
  union all
  select 12, 'C5B', 'existe "permitir insertar paradas anon y authenticated" (INSERT, true)', 'sí',
         case when exists (select 1 from pol where pol.tabla = 'paradas_viaje' and pol.nombre = 'permitir insertar paradas anon y authenticated'
                             and pol.comando = 'INSERT' and pol.condicion_alta = 'true') then 'sí' else 'no' end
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
