# Realtime en modo privado (R1) — decisión y estado

**Fecha:** 2026-12-05 · **Entorno validado:** staging (`givvbdfieqobcpjuecgt`) · **Producción:** sin cambios.

## Aviso de Supabase

> *No Realtime RLS policies found. Private mode is enabled, but no RLS policies exist on the realtime.messages table.*

**Es el estado buscado y no se corrige con policies.** En modo privado, Realtime autoriza Broadcast/Presence con RLS sobre
`realtime.messages`; sin policies, nadie (ni `anon` ni `authenticated`) puede unirse a ningún canal. Crear una policy
abriría canales a clientes con la clave pública, que TILA no necesita.

## Por qué TILA no necesita Realtime

- TILA no usa Broadcast ni Presence. Solo usaba `postgres_changes` sobre `cargas` y `mensajes_viaje`.
- S7 sacó esas tablas de la publicación `supabase_realtime`: ya no emitían eventos.
- Con RLS sin policy SELECT, los eventos llegaban vacíos a `anon`; el código los usaba solo como "aviso" y volvía a pedir los
  datos a la API (service_role en el servidor).
- La sesión de TILA es una cookie HMAC propia (no Supabase Auth): el navegador no tiene un JWT con el que una policy pudiera
  distinguir usuarios. Una policy útil requeriría emitir JWT de Supabase — fuera de alcance para el lanzamiento.

## Medición en staging (sonda con la clave anon)

| Canal | Respuesta |
|---|---|
| público + `postgres_changes` en `cargas` | `PrivateOnly: This project only allows private channels` |
| público + `postgres_changes` en `mensajes_viaje` | `PrivateOnly` |
| público + broadcast/presence | `PrivateOnly` |
| privado + broadcast/presence | `Unauthorized: You do not have permissions to read from this Channel topic` |

## Cambio en el código

Se quitaron las 7 suscripciones del navegador (admin, panel-chofer, panel-cliente ×2, viaje-activo ×2, `useChatRealtime`):
con R1 siempre eran rechazadas y supabase-js reintentaba la unión indefinidamente (tráfico y batería en el teléfono, ruido
en consola). Cada pantalla ya tenía polling, que pasa a ser la única fuente:

| Pantalla | Polling |
|---|---|
| Chat (`useChatRealtime`) | 3 s |
| Panel cliente: viajes / no leídos | 5 s / 4 s |
| Panel chofer: cargas disponibles (alarma de carga nueva) | 10 s |
| Viaje activo: estado del viaje (pago, cancelación, admin) / no leídos | 5 s / 4 s |
| Admin | 30 s con pestaña visible |

En viaje activo, el polling de 5 s ahora también actualiza el viaje (antes solo detectaba la cancelación); conserva el filtro
del "eco" del GPS propio. Test: `app/lib/pollingVisible.test.mjs` falla si alguna pantalla vuelve a abrir un canal.

## Producción

Mismo orden que staging: S7 (migración) → R1 (panel: Realtime → Settings → desactivar *Allow public access*). El aviso
aparecerá igual y se deja así. Rollback de R1: reactivar *Allow public access* (no hace falta código: la app no abre canales).
