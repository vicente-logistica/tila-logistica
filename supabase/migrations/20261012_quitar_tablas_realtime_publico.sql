-- S7 · Pre-fase 5 de seguridad — Saca `cargas` y `mensajes_viaje` de la publicación de Realtime (`supabase_realtime`).
--
-- Contexto: el navegador se suscribe con la clave anon a postgres_changes de cargas, mensajes_viaje, usuarios y
-- paradas_viaje. Producción publica solo cargas y mensajes_viaje (docs/staging/sql/07-realtime.sql), ambas con RLS activo y
-- SIN policies, así que la anon no debería recibir filas. Pero cualquiera con la clave pública puede abrir esas
-- suscripciones, y el código asume en comentarios que "llega el evento con payload vacío" (metadatos de actividad por
-- viaje). Ninguna pantalla depende de Realtime: todas tienen polling (chat 3–4 s, panel cliente 5 s, chofer 10 s, admin
-- 30 s). Sacarlas de la publicación cierra la superficie sin depender de cómo Realtime evalúe RLS.
--
-- Efecto visible: ninguno esperado (las suscripciones quedan abiertas pero sin eventos; actualiza el polling). Verificar en
-- STAGING antes (§8 de docs/seguridad/07-PLAN-DESPLIEGUE-SEGURIDAD.md): si algo dependiera de un evento, se nota como una
-- demora de hasta el intervalo de polling, no como un error.
-- NO toca: Broadcast/Presence (se cierran desde el panel: Realtime → "Allow public access" desactivado; paso de config).
-- Rollback: supabase/rollbacks/20261012_quitar_tablas_realtime_publico.rollback.sql
-- Idempotente.

BEGIN;

DO $guarda$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    RAISE EXCEPTION 'S7 ABORTADO: no existe la publicación supabase_realtime. No se modificó nada.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public'
              AND tablename NOT IN ('cargas', 'mensajes_viaje')) THEN
    RAISE EXCEPTION 'S7 ABORTADO: la publicación tiene tablas inesperadas (distinta de la foto de producción). No se modificó nada.';
  END IF;
END
$guarda$;

DO $quitar$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cargas', 'mensajes_viaje'] LOOP
    IF EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime DROP TABLE public.%I', t);
      RAISE NOTICE 'S7: % sale de supabase_realtime.', t;
    ELSE
      RAISE NOTICE 'S7: % ya no estaba publicada.', t;
    END IF;
  END LOOP;
END
$quitar$;

DO $verificacion$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public') THEN
    RAISE EXCEPTION 'S7 REVERTIDO: supabase_realtime sigue publicando tablas de public.';
  END IF;
  RAISE NOTICE 'S7 OK: Realtime ya no emite cambios de tablas de public.';
END
$verificacion$;

COMMIT;
