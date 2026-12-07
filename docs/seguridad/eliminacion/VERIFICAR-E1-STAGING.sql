-- E1 — VERIFICACIÓN POSTERIOR EN STAGING (100 % SOLO LECTURA). Correr DESPUÉS de 20261203_eliminacion_cuentas_modelo.sql.
-- Dónde: SOLO en el SQL Editor de STAGING (URL con givvbdfieqobcpjuecgt). Todas las filas deben dar ok = true.
-- Solo catálogos: no lee el contenido de ninguna tabla.
-- Auditable con: node scripts/staging/auditar-sql-solo-lectura.mjs docs/seguridad/eliminacion/VERIFICAR-E1-STAGING.sql
with
  nuevas as (
    select c.oid, c.relname, c.relrowsecurity, c.relacl
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relname in ('configuracion_eliminacion', 'politica_retencion_datos',
      'solicitudes_eliminacion_cuenta', 'retenciones_baja', 'intentos_eliminacion_web')
  ),
  priv as (
    select t.relname, case when x.grantee = 0 then 'PUBLIC' else pg_get_userbyid(x.grantee) end as rol, x.privilege_type as privilegio
    from nuevas t cross join lateral aclexplode(t.relacl) as x
  ),
  filas as (
    select 1 as orden, 'IDENTIDAD' as tema, 'tablas backup_*_20260614 (existen solo en producción)' as chequeo, '0' as esperado,
           cast((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
                 where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'backup\_%\_20260614') as text) as observado
    union all
    select 2, 'E1', 'tablas nuevas creadas', '5', cast((select count(*) from nuevas) as text)
    union all
    select 3, 'E1', 'tablas nuevas con RLS', '5', cast((select count(*) from nuevas where relrowsecurity) as text)
    union all
    select 4, 'E1', 'privilegios de anon/authenticated/PUBLIC sobre las tablas nuevas', '0',
           cast((select count(*) from priv where rol in ('anon', 'authenticated', 'PUBLIC')) as text)
    union all
    select 5, 'E1', 'policies sobre las tablas nuevas (deben NO existir: solo service_role)', '0',
           cast((select count(*) from pg_policies where schemaname = 'public' and tablename in (select relname from nuevas)) as text)
    union all
    select 6, 'E1', 'usuarios.anonimizado_at existe y es NULLABLE', 'sí',
           case when exists (select 1 from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
                             where n.nspname = 'public' and c.relname = 'usuarios' and a.attname = 'anonimizado_at'
                               and not a.attisdropped and not a.attnotnull) then 'sí' else 'no' end
    union all
    select 7, 'E1', 'índice único de una solicitud abierta por usuario', 'sí',
           case when exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'ux_eliminacion_abierta_por_usuario')
                then 'sí' else 'no' end
    union all
    select 8, 'E2 (no autorizado aún)', 'funciones y triggers de E2 presentes', '0',
           cast((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                 where n.nspname = 'public' and p.proname in ('eliminacion_evaluar_bloqueos', 'impedir_operacion_nueva_con_baja',
                   'ejecutar_eliminacion_cuenta', 'purgar_retenciones_vencidas'))
              + (select count(*) from pg_trigger where tgname in ('trg_baja_impide_publicar', 'trg_baja_impide_asignar')) as text)
    union all
    select 9, 'NO TOCADO', 'S3: documentacion-choferes y vehiculos públicos', '0',
           cast((select count(*) from storage.buckets where id in ('documentacion-choferes', 'vehiculos') and public) as text)
    union all
    select 10, 'NO TOCADO', 'C2: policy anon_update_usuarios_permisivo', 'no',
           case when exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'usuarios'
                             and policyname = 'anon_update_usuarios_permisivo') then 'sí' else 'no' end
    union all
    select 11, 'NO TOCADO', 'S5: auditoria_operaciones con RLS', 'sí',
           case when exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                             where n.nspname = 'public' and c.relname = 'auditoria_operaciones' and c.relrowsecurity) then 'sí' else 'no' end
  )
select orden, tema, chequeo, esperado, observado, observado = esperado as ok
from filas
order by orden;
