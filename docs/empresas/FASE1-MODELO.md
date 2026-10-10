# Módulo de empresas · Fase 1 — Modelo de datos

> **Estado (2026-10-09):** preparado y probado **solo localmente** (tests estáticos). No se ejecutó en ninguna base.
> Rama `feat/empresas-fase1` (desde `main` 9f417a0), sin commits.

Archivos:
- Migración: `supabase/migrations/20261009_modulo_empresas_modelo.sql`
- Rollback: `supabase/rollbacks/20261009_modulo_empresas_modelo.rollback.sql`
- Tests: `supabase/tests/moduloEmpresasModelo.test.mjs` (entra en `npm test`)

## 1. Qué crea

| Objeto | Para qué |
|---|---|
| `empresas` | Dador empresa y empresa transportista (`tipo`), CUIT de 11 dígitos único **por tipo**, verificación, `politica_aceptacion` (`chofer`/`despachante`/`ambos`, por defecto `ambos`) |
| `empresa_miembros` | Una fila por (empresa, usuario) con **varios roles** (`titular`, `administrador`, `despachante`, `chofer`). Un usuario puede estar en **varias empresas**. Un único titular activo por empresa |
| `empresa_invitaciones` | Invitaciones por email o DNI; el token se guarda solo como hash SHA-256; vencimiento |
| `empresa_depositos` | Puntos de carga del dador empresa (el "Depósito" del formulario de `d19b4b2`). Solo texto: no guarda coordenadas de Google |
| `documentacion_empresa` | Documentos con vencimiento y validación; guarda la **ruta** dentro del bucket privado, nunca una URL |
| `flota_habilitaciones` | Qué chofer puede manejar qué vehículo de la empresa, con vigencia |
| `chofer_contexto` | "Operando como" (empresa y vehículo). **Sin fila = independiente**, con su `vehiculo_activo_id` como hoy |
| `viaje_asignaciones` | Historial que solo admite agregar filas (asignación, reasignación, liberación, cancelación) |
| `billetera_empresa` | Liquidación de viajes empresariales; `viaje_id` único (no se puede acreditar dos veces) |
| `cargas` + 5 columnas | `empresa_cliente_id`, `empresa_transportista_id`, `vehiculo_id`, `aceptada_por`, `modo_asignacion`. Todas opcionales |
| `vehiculos` + 2 columnas | `empresa_id` (opcional) y `disponibilidad` (`disponible` por defecto) |
| Bucket `documentacion-empresas` | **Privado**, 10 MB, PDF/JPG/PNG/WEBP, sin policies |

Seguridad: las 9 tablas nuevas tienen RLS activo, **ninguna policy** y sin permisos para `anon`, `authenticated` ni `PUBLIC`.
Solo las usa el backend con service_role, desde rutas con sesión estricta (fase 2 en adelante).

## 2. Compatibilidad con lo existente

- **`usuarios` no se modifica.** Los permisos de empresa salen de `empresa_miembros`; `usuarios.rol` sigue siendo el tipo de
  cuenta (las comprobaciones `rol === "chofer"` del código siguen significando "puede conducir"). El rol nuevo `transportista`
  no requiere cambios en la base (la columna es texto libre).
- **Todas las cargas y vehículos actuales quedan como particulares/independientes** (columnas nuevas en NULL). La migración lo
  verifica al final y también que no cambió la cantidad de usuarios, vehículos ni cargas; si algo no cierra, se revierte entera.
- **`cargas.chofer_id` sigue siendo quien conduce**: GPS, evidencias, chat y Vuelta a Casa no cambian.
- Las columnas nuevas de `cargas` llegan también a Realtime (la tabla está publicada), pero la anon no recibe filas de `cargas`
  (RLS sin policies), igual que hoy.

### Restricciones existentes que cambian (justificación)
| Cambio | Por qué es compatible |
|---|---|
| `vehiculos.chofer_id`: se quita `NOT NULL` | Un vehículo de empresa no tiene chofer dueño. Se reemplaza por `vehiculos_un_solo_dueno` (exactamente uno de `chofer_id` / `empresa_id`), que es **más estricto** para las filas actuales: todas tienen chofer y no tienen empresa. Se agrega `NOT VALID` y se valida en la misma transacción |
| `vehiculos_chofer_id_fkey` (`ON DELETE CASCADE`) | **No se toca.** Los vehículos de empresa tienen `chofer_id` NULL, así que borrar un usuario nunca borra un vehículo de empresa |

No se elimina ni se modifica ninguna otra restricción, índice, policy, permiso ni función existente.

## 3. Decisiones de diseño con impacto

- **Sin FK a `cargas`** en `viaje_asignaciones` y `billetera_empresa`: el admin puede borrar cargas (`DELETE /api/admin/cargas`);
  una FK bloquearía ese borrado (o borraría el historial). Mismo criterio que `billetera_chofer` hoy.
- **FK con `ON DELETE RESTRICT` hacia `empresas`**: una empresa con miembros, cargas o vehículos no se puede borrar por error;
  se suspende.
- **`cargas.vehiculo_id` con `ON DELETE SET NULL`**: borrar un vehículo no borra viajes (el historial guarda la patente).
- **CUIT único por tipo**: la misma empresa puede registrarse como dadora y como transportista.

## 4. Viajes simultáneos (revisión de compatibilidad)

Estados activos, tomados de la máquina de estados real (`app/api/cargas/estado/route.ts`) y que coinciden con
`ESTADOS_ACTIVOS` de `api/cargas/activa` y de `panel-chofer`:
`Chofer asignado → En camino → Carga retirada → En ruta → Descarga completada` (antes: `pendiente`; después: `Viaje finalizado`;
las cancelaciones dejan `chofer_id` en NULL o la carga fuera de estos estados). El test estático verifica que los índices usan
exactamente esta lista.

**Hallazgo:** hoy **nada impide que un chofer independiente tenga más de un viaje activo**. `aceptarCarga.ts` solo exige que la
carga esté libre, y `/panel-chofer` sigue mostrando y dejando aceptar cargas con un viaje en curso. Un índice general "un viaje
activo por chofer" cambiaría ese comportamiento (y podría fallar si en producción ya hay casos), así que **no se incluye**.

Lo que sí incluye la fase 1 (sin efecto sobre ningún viaje actual, porque solo mira columnas nuevas que hoy están en NULL):
- `cargas_un_viaje_activo_por_vehiculo`: un vehículo no puede estar en dos viajes activos.
- `cargas_un_viaje_empresa_activo_por_chofer`: un chofer no puede estar en dos viajes **empresariales** activos a la vez
  (de la misma o de distintas empresas).

Queda para la **fase 6** (junto con la aceptación por contexto, y validado en staging): impedir la mezcla de un viaje empresarial
con uno independiente al mismo tiempo, dentro del mismo UPDATE atómico de la aceptación.

**Decisión de negocio (2026-10-10):** se **permiten varias cargas asignadas** a un mismo chofer siempre que no existan
incompatibilidades operativas. **No se impone un límite general de una sola carga.** Antes de agregar cualquier restricción nueva
sobre viajes simultáneos hay que **diseñar primero los controles** de:
- **concurrencia** (dos aceptaciones o despachos al mismo tiempo, resueltos de forma atómica);
- **vehículo** (capacidad y un mismo vehículo en viajes incompatibles);
- **horarios** (ventanas de retiro y entrega que se superpongan);
- **estados** (qué combinaciones de estados son compatibles, p. ej. un viaje en `En ruta` y otro recién `Chofer asignado`).

Ese diseño queda pendiente (antes de la fase 6). Los dos índices de la fase 1 se revisarán contra él: el de vehículo y el de
viajes empresariales por chofer podrían tener que relajarse si el diseño admite cargas compatibles en simultáneo.
Consulta de referencia (solo lectura) para conocer la situación real en producción cuando se diseñen esos controles:
```sql
select chofer_id, count(*) from public.cargas
where chofer_id is not null
  and estado in ('Chofer asignado','En camino','Carga retirada','En ruta','Descarga completada')
group by chofer_id having count(*) > 1;
```

## 5. Rollback
Deja el esquema exactamente como antes (incluido `vehiculos.chofer_id NOT NULL`). **Solo corre si el módulo no tiene datos**: si
alguna tabla nueva tiene filas, si alguna carga tiene datos de empresa o si hay vehículos de empresa, aborta sin tocar nada. En ese
caso se apaga el módulo con `TILA_MODULO_EMPRESAS=off` y los datos quedan inertes.
El bucket privado no se borra por SQL (Supabase bloquea el borrado directo en storage); vacío y privado no expone nada.

## 6. Procedimiento (cuando se autorice; primero STAGING)
1. Confirmar que `tila-staging` está activo.
2. Aplicar la migración en el SQL Editor de staging → mensaje `FASE1 OK … intactos`.
3. Regresión existente: `regresion-anon.mjs --aplicadas=<las de la Fase 0 aplicadas>` y smoke de flujos (`flujos.mjs`) → sin cambios.
4. Ensayo de rollback → `Rollback FASE1 OK` → volver a aplicar.
5. Recién después, producción (con autorización), en horario de poco tráfico. Los `ALTER TABLE` sobre `cargas` y `vehiculos`
   toman un bloqueo breve (tablas chicas).

## 7. Pendiente BLOQUEANTE antes de habilitar el módulo
**Cerrar los permisos de lectura de vehículos empresariales.** Hoy la policy `vehiculos_select_anon` (`using (true)`) deja que
cualquiera con la clave pública lea todos los vehículos. Antes de pasar `TILA_MODULO_EMPRESAS` a un valor distinto de `off` (o de
cargar el primer vehículo de empresa en producción), la anon **no debe poder leer** vehículos con `empresa_id` ni las columnas
nuevas. Requiere llevar al servidor las lecturas de vehículos que hoy hace el navegador (`GestionVehiculosChofer`, `panel-chofer`,
`panel-cliente`; ver `scripts/staging/smoke/consultas-anon-frontend.mjs`, R14–R16) y luego restringir la policy. Ningún vehículo
de empresa puede existir en producción mientras esto esté abierto.

## 8. Riesgos pendientes
- **No se ejecutó SQL**: en esta máquina no hay Postgres (ni Docker, `psql` ni CLI de Supabase). Los tests son estáticos. La primera
  ejecución real será en staging.
- **Insertar el bucket por SQL** (`storage.buckets`) es la práctica habitual en Supabase, pero se confirma en staging; si la
  plataforma lo bloqueara, se crea el bucket desde el panel con la misma configuración y se quita esa sentencia.
- **`vehiculos_select_anon` (using true)** seguirá dejando que la anon lea los vehículos, incluidas las columnas nuevas
  (`empresa_id`, `disponibilidad`). Es el pendiente bloqueante de la §7; los **documentos** de empresa no quedan expuestos
  (bucket privado, solo rutas).
- **Fases 2 en adelante** deben cumplir: rutas con sesión estricta, `acreditar` que rechace viajes empresariales antes del primer
  viaje de empresa, y la regla de mezcla independiente/empresa de la fase 6.
