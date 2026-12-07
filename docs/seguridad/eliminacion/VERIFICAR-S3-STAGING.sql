-- S3 — VERIFICACIÓN POSTERIOR EN STAGING (100 % SOLO LECTURA). Correr DESPUÉS de 20261010_buckets_privados_choferes_vehiculos.sql.
-- Dónde: SOLO en el SQL Editor de STAGING (URL con givvbdfieqobcpjuecgt). Todas las filas deben dar ok = true.
-- Auditable con: node scripts/staging/auditar-sql-solo-lectura.mjs docs/seguridad/eliminacion/VERIFICAR-S3-STAGING.sql
with
  filas as (
    select 1 as orden, 'IDENTIDAD' as tema, 'tablas backup_*_20260614 (existen solo en producción)' as chequeo, '0' as esperado,
           cast((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
                 where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'backup\_%\_20260614') as text) as observado
    union all
    select 2, 'S3', 'buckets documentacion-choferes y vehiculos existentes', '2',
           cast((select count(*) from storage.buckets where id in ('documentacion-choferes', 'vehiculos')) as text)
    union all
    select 3, 'S3', 'de esos buckets, cuántos siguen públicos', '0',
           cast((select count(*) from storage.buckets where id in ('documentacion-choferes', 'vehiculos') and public) as text)
    union all
    select 4, 'S3', 'policies "Public read/updates/uploads" en storage.objects', '0',
           cast((select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname in (
             'Public read documentacion choferes', 'Public read vehiculos', 'Public updates documentacion choferes',
             'Public updates vehiculos', 'Public uploads documentacion choferes', 'Public uploads vehiculos')) as text)
    union all
    select 5, 'S3', 'cualquier policy de storage.objects que mencione esos buckets', '0',
           cast((select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects'
                 and (coalesce(qual, '') like '%documentacion-choferes%' or coalesce(with_check, '') like '%documentacion-choferes%'
                   or coalesce(qual, '') like '%''vehiculos''%' or coalesce(with_check, '') like '%''vehiculos''%')) as text)
    union all
    select 6, 'NO TOCADO', 'C2: policy anon_update_usuarios_permisivo', 'no',
           case when exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'usuarios'
                             and policyname = 'anon_update_usuarios_permisivo') then 'sí' else 'no' end
    union all
    select 7, 'NO TOCADO', 'S5: auditoria_operaciones con RLS', 'sí',
           case when exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                             where n.nspname = 'public' and c.relname = 'auditoria_operaciones' and c.relrowsecurity) then 'sí' else 'no' end
    union all
    select 8, 'NO TOCADO', 'E1/E2: tablas del módulo de eliminación (todavía no autorizadas)', '0',
           cast((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
                 where n.nspname = 'public' and c.relkind = 'r' and c.relname in ('configuracion_eliminacion', 'politica_retencion_datos',
                   'solicitudes_eliminacion_cuenta', 'retenciones_baja', 'intentos_eliminacion_web')) as text)
  )
select orden, tema, chequeo, esperado, observado, observado = esperado as ok
from filas
order by orden;
