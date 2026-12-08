-- Rollback P1 · Devuelve a anon y authenticated el SELECT sobre las 5 columnas que cerró
-- 20261207_usuarios_cerrar_datos_personales_anon.sql (vuelve al estado de C4). Usar solo si los paneles dejaron de funcionar
-- y el código anterior sigue desplegado: vuelve a exponer nombre, teléfono y batería a la clave pública.

BEGIN;

GRANT SELECT (nombre, telefono, bateria_nivel, bateria_cargando, ultima_senal_at) ON TABLE public.usuarios TO anon, authenticated;

DO $verificacion$
DECLARE
  c text;
BEGIN
  FOREACH c IN ARRAY ARRAY['nombre', 'telefono', 'bateria_nivel', 'bateria_cargando', 'ultima_senal_at'] LOOP
    IF NOT has_column_privilege('anon', 'public.usuarios', c, 'SELECT') THEN
      RAISE EXCEPTION 'Rollback P1 REVERTIDO: anon no recuperó usuarios.%.', c;
    END IF;
  END LOOP;
  RAISE NOTICE 'Rollback P1 OK: estado de C4 restaurado.';
END
$verificacion$;

COMMIT;
