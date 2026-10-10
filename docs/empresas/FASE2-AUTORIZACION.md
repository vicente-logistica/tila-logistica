# Módulo de empresas · Fase 2 — Autenticación, autorización y base compartida

> **Estado (2026-10-10):** bibliotecas de servidor y tests, **solo locales**. Ninguna ruta ni pantalla las usa todavía, así que
> no cambia nada de lo que corre hoy. Rama `feat/empresas-fase1`.

## 1. Piezas

| Archivo | Qué hace |
|---|---|
| `app/lib/auth/requerirSesion.ts` | Identidad **estricta** para toda ruta nueva: solo sesión firmada (cookie `tila_sesion` o Bearer) con control de origen. `x-user-id` se ignora **en cualquier modo global** (`legacy`, `dual` o `strict`). Sin `TILA_SESSION_SECRET` responde 401 (`config_incompleta`) |
| `app/lib/empresas/cuit.ts` | Normaliza y valida el CUIT: 11 dígitos, prefijo (20, 23, 24, 27, 30, 33, 34) y dígito verificador |
| `app/lib/empresas/permisos.ts` | Matriz **pura** de roles → permisos. Varios roles por pertenencia (se suman), roles admitidos por tipo de empresa y permisos según el estado de verificación |
| `app/lib/empresas/autorizarEmpresa.ts` | `autorizarEmpresa(db, userId, empresaId, permiso)` y `misEmpresas(db, userId)`: autorización por **pertenencia** |
| `app/lib/empresas/consultasEmpresa.ts` | `clienteDeEmpresa(db, empresa)`: toda consulta queda **acotada a la empresa autorizada**. `validarCampos()`: lista blanca del body |
| `app/lib/empresas/contextoChofer.ts` | Contexto operativo del chofer ("operando como"): `resolverContextoChofer` y `procesarCambioContexto` |
| `app/lib/empresas/estadosViaje.ts` | Estados de viaje en curso (los mismos que la app y que los índices de la fase 1) |

## 2. Reglas de seguridad que garantizan

1. **Identidad:** el `userId` sale siempre de `requerirSesion()`. Ninguna biblioteca lee `x-user-id` ni usa el cliente anon (lo
   verifica un test estático).
2. **Nada del navegador se confía:**
   - `empresaId` puede venir en la URL o el body, pero solo sirve para buscar la pertenencia `(empresa_id, usuario_id de la
     sesión)`. Sin pertenencia → **404 "Empresa no encontrada"**, la misma respuesta que para una empresa inexistente: no se
     revela qué empresas existen.
   - `validarCampos()` rechaza `empresa_id`, `usuario_id`, `chofer_id`, `cliente_id`, `x-user-id`, `estado_verificacion`, `id`,
     fechas y campos de auditoría, salvo que la ruta los admita expresamente (y en ese caso se validan contra las pertenencias).
3. **Aislamiento entre empresas:** `clienteDeEmpresa` fuerza `.eq(<columna de empresa>, empresa.id)` en SELECT, UPDATE y DELETE;
   en INSERT pone la empresa en el servidor y rechaza filas de otra empresa; no deja cambiar la empresa ni el id de una fila; no
   da acceso a tablas fuera del módulo; el historial (`viaje_asignaciones`) y la billetera de empresa no se pueden modificar.
   En `cargas`, la columna depende del tipo: `empresa_cliente_id` (dadora) o `empresa_transportista_id` (transportista).
4. **Defensa en profundidad:** además del filtro de la consulta, se comprueba que la fila devuelta sea exactamente de ese
   usuario y esa empresa.
5. **Falla cerrada:** cualquier tipo, estado o rol inesperado → ningún permiso.

## 3. Permisos

| Permiso | Titular | Administrador | Despachante | Chofer |
|---|---|---|---|---|
| ver_empresa | ✅ | ✅ | ✅ | ✅ |
| editar_empresa · gestionar_documentacion · gestionar_miembros · ver_liquidaciones | ✅ | ✅ | — | — |
| configurar_politica (quién acepta cargas) | ✅ | — | — | — |
| gestionar_depositos · publicar_cargas · ver_cargas_empresa (dadora) | ✅ | ✅ | — | — |
| gestionar_flota · despachar · ver_viajes_empresa (transportista) | ✅ | ✅ | despachar y ver viajes | — |
| conducir (transportista) | — | — | — | ✅ |

- **Varios roles se suman:** el titular que conduce tiene `{titular, chofer}` → gestión completa + conducir.
- **Una dadora solo admite titular y administrador** (no tiene choferes ni despachantes).
- **Estado de la empresa:**
  - `aprobada`: todos los permisos de su tipo;
  - `pendiente` / `rechazada`: puede corregir datos, documentos, miembros, depósitos y flota; **no transporta** (verificación
    obligatoria). La dadora **pendiente** además puede publicar cargas, como un particular;
  - `suspendida`: solo lectura.
- **Pertenencia** `suspendido` → 403; `desvinculado` → 404.

## 4. Contexto operativo del chofer

- **Sin fila en `chofer_contexto` = independiente** con `usuarios.vehiculo_activo_id`: exactamente como hoy.
- Para operar en nombre de una empresa, **cada vez** que se resuelve el contexto se revalida en el servidor:
  - cuenta de chofer **aprobada** por TILA;
  - pertenencia activa con rol `chofer`;
  - empresa **transportista aprobada** y sin documentación vencida;
  - vehículo **de esa empresa**, aprobado, `disponible`, con seguro y VTV/RTO vigentes y cargados;
  - **habilitación vigente** chofer↔vehículo.
- Si algo dejó de cumplirse (p. ej. la empresa fue suspendida), el contexto queda `invalido` con el motivo: las operaciones
  deben rechazarse. **Nunca cae en silencio a independiente.**
- Cambio de contexto: solo `empresa_id` y `vehiculo_id` en el body; se guarda **siempre para el usuario de la sesión**;
  **bloqueado con viajes en curso**; un vehículo de empresa no puede quedar elegido por dos choferes.

## 5. Pruebas

- `app/lib/auth/requerirSesion.test.mjs`: x-user-id rechazado en los 4 modos globales; cookie alterada, vencida, de otro secreto o
  de alcance `registro`; sin secreto; CSRF; Bearer.
- `app/lib/empresas/empresas.test.mjs` (con la base falsa `dbFalsa.testutil.mjs`, que registra cada consulta):
  - CUIT válidos reales y rechazos;
  - matriz de permisos, suma de roles, estados y falla cerrada;
  - **aislamiento**: miembros de A no acceden a B (404 idéntico al de inexistente); chofer en dos empresas con solo sus
    permisos de chofer en cada una; consultas siempre filtradas por el usuario de la sesión; defensa ante una fila ajena;
  - cliente acotado: SELECT/UPDATE/DELETE no alcanzan filas ajenas, INSERT no puede apuntar a otra empresa, tablas ajenas
    bloqueadas, `cargas` según el tipo;
  - contexto: independiente como hoy, cambios válidos entre empresas, cada incompatibilidad con su motivo, body con
    `usuario_id` rechazado, bloqueo con viajes en curso, vehículo compartido, contexto que deja de ser válido;
  - estáticos: sin `x-user-id` ni cliente anon; estados iguales a la app y a la migración; ninguna ruta existente importa
    el módulo todavía.
- **Pruebas de mutación:** se rompieron a propósito 7 controles (doble control de pertenencia, filtro de SELECT, empresa en
  INSERT, aceptar x-user-id, habilitación, permiso del administrador, bloqueo con viajes en curso) y los tests detectaron los 7.

## 6. Pendientes

- **BLOQUEANTE antes de habilitar el módulo:** cerrar la lectura anónima de vehículos empresariales (policy
  `vehiculos_select_anon`). Ver `FASE1-MODELO.md` §7. Ningún vehículo de empresa puede existir en producción mientras esté abierta.
- Las rutas que usen estas bibliotecas (fase 3 en adelante) deben: llamar a `requerirSesion` primero, después a
  `autorizarEmpresa` / `resolverContextoChofer`, y acceder a los datos **solo** con `clienteDeEmpresa`.
- "Un vehículo de empresa elegido por un solo chofer" se controla en la aplicación (puede haber una carrera entre dos pedidos
  simultáneos). Si se quiere garantía en la base, agregar en una migración posterior un índice único parcial sobre
  `chofer_contexto (vehiculo_id) WHERE vehiculo_id IS NOT NULL`.
- Controles de viajes simultáneos (concurrencia, vehículo, horarios y estados): se diseñan antes de la fase 6, según la
  decisión de negocio del 2026-10-10.
- Las tablas de la fase 1 todavía no existen en ninguna base: estas bibliotecas se prueban contra la base falsa hasta que la
  migración se aplique en staging.
