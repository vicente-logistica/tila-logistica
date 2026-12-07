-- ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
-- Eliminación de cuentas — VERIFICAR PRERREQUISITOS EN STAGING (100 % SOLO LECTURA)
-- ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
-- Dónde: SOLO en el SQL Editor de STAGING (la URL del panel debe contener givvbdfieqobcpjuecgt). Lo corre el usuario.
-- Qué devuelve: una fila por chequeo → orden · tema · chequeo · esperado · observado · ok.
-- Garantía: UNA sola sentencia SELECT sobre catálogos y storage.buckets. Verificable con:
--   node scripts/staging/auditar-sql-solo-lectura.mjs docs/seguridad/eliminacion/VERIFICAR-PRERREQUISITOS-STAGING.sql
-- Fila 1 (IDENTIDAD): las tablas backup_*_20260614 existen SOLO en producción. Si da ok = false, NO es staging: detenerse.
-- La autenticación strict NO se verifica acá: es configuración de la app (instancia strict del launcher).
-- ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
with
  pol as (
    select p.tablename as tabla, p.policyname as nombre
    from pg_policies p
    where p.schemaname = 'public'
  ),
  pol_storage as (
    select p.policyname as nombre
    from pg_policies p
    where p.schemaname = 'storage' and p.tablename = 'objects'
  ),
  priv_tabla as (
    select c.relname as tabla,
           case when x.grantee = 0 then 'PUBLIC' else pg_get_userbyid(x.grantee) end as rol,
           x.privilege_type as privilegio
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    cross join lateral aclexplode(c.relacl) as x
    where n.nspname = 'public' and c.relkind = 'r'
  ),
  tablas as (
    select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r'
  ),
  filas as (
    select 1 as orden, 'IDENTIDAD' as tema, 'tablas backup_*_20260614 (existen solo en producción)' as chequeo, '0' as esperado,
           cast((select count(*) from tablas where relname like 'backup\_%\_20260614') as text) as observado
    union all
    select 2, 'C2', 'existe la policy anon_update_usuarios_permisivo', 'no',
           case when exists (select 1 from pol where tabla = 'usuarios' and nombre = 'anon_update_usuarios_permisivo') then 'sí' else 'no' end
    union all
    select 3, 'C2', 'UPDATE/DELETE/TRUNCATE sobre usuarios para anon/authenticated/PUBLIC', '0',
           cast((select count(*) from priv_tabla where tabla = 'usuarios' and rol in ('anon', 'authenticated', 'PUBLIC')
                   and privilegio in ('UPDATE', 'DELETE', 'TRUNCATE')) as text)
    union all
    select 4, 'S5', 'existe auditoria_operaciones', 'sí',
           case when exists (select 1 from tablas where relname = 'auditoria_operaciones') then 'sí' else 'no' end
    union all
    select 5, 'S5', 'auditoria_operaciones con RLS', 'sí',
           case when exists (select 1 from tablas where relname = 'auditoria_operaciones' and relrowsecurity) then 'sí' else 'no' end
    union all
    select 6, 'S5', 'privilegios de anon/authenticated sobre auditoria_operaciones', '0',
           cast((select count(*) from priv_tabla where tabla = 'auditoria_operaciones' and rol in ('anon', 'authenticated', 'PUBLIC')) as text)
    union all
    select 7, 'S3', 'buckets documentacion-choferes y vehiculos públicos', '0',
           cast((select count(*) from storage.buckets where id in ('documentacion-choferes', 'vehiculos') and public) as text)
    union all
    select 8, 'S3', 'buckets documentacion-choferes y vehiculos existentes', '2',
           cast((select count(*) from storage.buckets where id in ('documentacion-choferes', 'vehiculos')) as text)
    union all
    select 9, 'S3', 'policies "Public read/updates/uploads" de esos buckets en storage.objects', '0',
           cast((select count(*) from pol_storage where nombre in (
             'Public read documentacion choferes', 'Public read vehiculos', 'Public updates documentacion choferes',
             'Public updates vehiculos', 'Public uploads documentacion choferes', 'Public uploads vehiculos')) as text)
    union all
    select 10, 'E1/E2', 'tablas del módulo de eliminación ya creadas (deben NO existir antes de aplicar E1)', '0',
           cast((select count(*) from tablas where relname in ('configuracion_eliminacion', 'politica_retencion_datos',
             'solicitudes_eliminacion_cuenta', 'retenciones_baja', 'intentos_eliminacion_web')) as text)
    union all
    select 11, 'E1/E2', 'columna usuarios.anonimizado_at ya creada', '0',
           cast((select count(*) from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
                 where n.nspname = 'public' and c.relname = 'usuarios' and a.attname = 'anonimizado_at' and not a.attisdropped) as text)
    union all
    select 12, 'EMPRESAS', 'tablas del módulo empresas (informativo: define si se prueban bajas de empresas)', 'informativo',
           cast((select count(*) from tablas where relname in ('empresas', 'empresa_miembros', 'empresa_invitaciones',
             'chofer_contexto', 'flota_habilitaciones', 'viaje_asignaciones')) as text)
    union all
    select 13, 'BASE', 'RLS en usuarios, cargas, mensajes_viaje, documentacion_chofer, vehiculos', '5',
           cast((select count(*) from tablas where relrowsecurity and relname in
             ('usuarios', 'cargas', 'mensajes_viaje', 'documentacion_chofer', 'vehiculos')) as text)
  )
select orden, tema, chequeo, esperado, observado,
       case when esperado = 'informativo' then null else observado = esperado end as ok
from filas
order by orden;
