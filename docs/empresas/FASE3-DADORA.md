# Módulo de empresas · Fase 3 — Empresa dadora de cargas

> **Estado (2026-10-10):** implementado y probado **solo localmente**. No se ejecutó ninguna migración ni se tocó Supabase,
> staging o producción. Todo queda detrás del interruptor `TILA_MODULO_EMPRESAS` (por defecto `off`).

## 1. Qué hace

- **Registro de empresa dadora** (`/registro-empresa`): el formulario histórico de `d19b4b2` (CUIT, razón social, responsable,
  teléfono, email, contraseña, dirección fiscal y depósito), modernizado:
  - todo en el servidor (`POST /api/empresas/registro-dadora`), con service_role;
  - contraseña con bcrypt (mínimo 8 caracteres), CUIT con dígito verificador, único por tipo;
  - consentimiento legal (términos y privacidad) con el mismo `registrarConsentimiento` del alta de particular;
  - crea la cuenta del responsable como **dador** (`rol = cliente`), la empresa **pendiente de verificación**, su pertenencia de
    titular y el depósito principal; emite la sesión firmada;
  - si un paso falla, **compensa** (borra lo creado) — no quedan cuentas ni empresas a medias.
- **Particular → empresa** (`POST /api/empresas/convertir`): un dador particular registra su empresa desde `/mi-empresa`,
  conservando su cuenta y su historial.
- **Gestión** (`/mi-empresa`, enlazada desde una tarjeta en `/panel-cliente`): datos, depósitos y documentación.
  - El CUIT no se edita. Cambiar la razón social de una empresa aprobada la vuelve a `pendiente`.
  - Depósitos: alta, edición y desactivación (sin borrado físico), máximo 50 activos.
  - Documentación en el **bucket privado** `documentacion-empresas`: el servidor arma la ruta (`<empresa>/<tipo>/<uuid>.<ext>`)
    y emite una URL **firmada** de subida; al confirmar, verifica que el archivo exista y que la ruta sea de esa empresa y ese
    tipo; las descargas son URLs firmadas de 60 s. Nunca se expone una URL pública ni la ruta interna.
  - Documentos: `constancia_cuit` (**obligatoria**), `estatuto_contrato_social` y `poder_representante` (con vencimiento).
- **Verificación administrativa** (panel admin → **Empresas**, visible solo con el módulo activo):
  - lista por estado, detalle con miembros, depósitos y documentos firmados;
  - aprobar o rechazar cada documento (rechazo con motivo);
  - **aprobar la empresa exige toda la documentación obligatoria aprobada y vigente**; rechazar y suspender exigen motivo;
    reactivar devuelve una suspendida a aprobada;
  - si otro admin cambió el estado mientras tanto, no se pisa (409).
- **Publicación de cargas como empresa** (`/publicar`): selector "Publicar como" (empresa o particular) y elección de un depósito
  como origen. El servidor solo atribuye la carga a la empresa (`cargas.empresa_cliente_id`) si:
  1. el módulo está activo;
  2. hay **sesión firmada** y es del mismo usuario que publica (`/api/cargas/publicar` sigue identificando por `x-user-id` para
     las publicaciones particulares; **con solo `x-user-id` no se puede publicar en nombre de una empresa**);
  3. el usuario tiene el permiso `publicar_cargas` en esa empresa (dadora pendiente o aprobada; no rechazada ni suspendida).
  Sin `empresa_id` la publicación es idéntica a la de hoy: no envía la columna nueva ni consulta tablas del módulo.

## 2. Compatibilidad

| Componente | Cambio |
|---|---|
| `/registro-cliente` y `/api/usuarios/registro-cliente` | **Ninguno** |
| `/crear-cuenta` | Con el módulo apagado, idéntica. Con el módulo activo: "Dador de cargas · Particular" (mismo registro de siempre) y "Dador de cargas · Empresa" |
| `/panel-cliente` | Una tarjeta (`TarjetaEmpresaDadora`) que con el módulo apagado no renderiza nada |
| `/publicar` | El selector solo aparece si el usuario pertenece a una empresa dadora; el body solo agrega `empresa_id` en ese caso |
| `/api/cargas/publicar` y `publicarCargaServidor.ts` | Bloque nuevo que solo se ejecuta si el body trae `empresa_id`; los tests existentes de publicación pasan sin cambios |
| `/admin` | Botón y sección "Empresas" solo con el módulo activo |
| Chofer independiente, viajes, GPS, chat, evidencias, pagos, Vuelta a Casa | Sin cambios |

No se habilitan vehículos empresariales ni operaciones de transporte (lo verifica un test estático).

## 3. Rutas nuevas (todas con `TILA_MODULO_EMPRESAS` → 404 si está apagado)

| Ruta | Sesión firmada | Autorización |
|---|---|---|
| `GET /api/empresas/modulo` | no (sin datos) | — |
| `POST /api/empresas/registro-dadora` | no (crea la cuenta) | — |
| `GET /api/empresas/mias` | sí | pertenencias del usuario de la sesión |
| `POST /api/empresas/convertir` | sí | dador particular |
| `GET/PATCH /api/empresas/[id]` | sí | `ver_empresa` / `editar_empresa` |
| `GET/POST /api/empresas/[id]/depositos`, `PATCH …/[depositoId]` | sí | `publicar_cargas` / `gestionar_depositos` |
| `GET/POST /api/empresas/[id]/documentacion`, `POST …/confirmar` | sí | `gestionar_documentacion` |
| `GET /api/admin/empresas`, `GET …/[id]`, `PATCH …/[id]/verificacion`, `PATCH …/[id]/documentacion` | sí | rol `admin` en la base (`autorizarAdmin`) |

Utilidades comunes en `app/api/empresas/_lib/servidor.ts` (carpeta privada: Next no la publica).

## 4. Pruebas

- `app/lib/empresas/fase3Dadora.test.mjs` (25): interruptor; registro (éxito, campos prohibidos, validaciones, duplicados,
  compensación en cada paso, carrera por CUIT); conversión; aislamiento en ver, editar, depósitos y documentos; documentos
  (ruta del servidor, archivo ajeno, archivo no subido, re-subida); admin (sin sesión, no admin, transiciones, documentación
  obligatoria, concurrencia, detalle firmado); publicación (sin `empresa_id` idéntica y sin tocar tablas del módulo; módulo
  apagado, solo `x-user-id`, sesión de otro usuario, empresa ajena, empresa rechazada, empresa propia); estáticos (todas las
  rutas nuevas con interruptor y sesión antes de procesar; registro de particular intacto; sin vehículos ni transporte).
- Tests existentes ajustados (sin debilitarlos):
  - `seguridadUsuarios.test.mjs`: la lista de módulos de servidor que escriben `usuarios` suma `registroDadora.ts` y además
    verifica que ningún componente de navegador importe esos módulos;
  - `empresas.test.mjs` (fase 2): los únicos archivos existentes que importan el módulo son `/api/cargas/publicar` y
    `publicarCargaServidor.ts`.
- **Mutaciones:** 6 controles rotos a propósito (sesión al publicar como empresa, ruta de documento ajena, compensación del
  usuario, documentación obligatoria al aprobar, sesión en una ruta, campos desconocidos en el registro): **los 6 detectados**.

## 5. Antes de activar el módulo (`TILA_MODULO_EMPRESAS=dadora`)

1. Aplicar la migración de la fase 1 **en esa base** (primero staging). Con el módulo activo y sin la migración, las rutas
   nuevas fallan; con el módulo apagado no se tocan las tablas nuevas.
2. `TILA_SESSION_SECRET` configurado en Vercel (sin él, todas las rutas nuevas responden 401 `config_incompleta`).
3. Confirmar en staging que el bucket `documentacion-empresas` quedó privado y que la subida firmada funciona desde el
   navegador y desde Android.
4. **Texto legal para empresas:** hoy se registran términos y privacidad (los mismos del particular). Si se requiere un documento
   específico para empresas dadoras, debe cargarse en el repositorio legal versionado.
5. Límite de intentos en `/api/empresas/registro-dadora` (regla del Firewall de Vercel, como la prevista para el login).
6. **Validar la reversión (compensación) del registro empresarial contra PostgreSQL real** (staging). Hasta ahora solo se
   probó con la base falsa en memoria. supabase-js no tiene transacciones: el registro hace inserciones sucesivas y, si una
   falla, borra lo creado. Falta comprobar en una base real:
   - que cada borrado compensatorio funcione con las FK, triggers y RLS reales (por ejemplo, que el `ON DELETE` de
     `empresa_miembros`/`empresa_depositos` no deje filas huérfanas ni bloquee el borrado del usuario);
   - **errores concurrentes**: dos registros simultáneos con el mismo CUIT o el mismo email (la restricción única debe ganar
     uno y el otro compensar limpio, sin borrar datos del ganador); un fallo de red a mitad de la compensación (puede quedar
     una cuenta o empresa a medias: definir el procedimiento de limpieza manual);
   - lo mismo para la conversión particular → empresa.
   Si la validación muestra huecos, la alternativa es mover el alta a una función SQL (`rpc`) que corra en una sola
   transacción; eso requiere una migración y queda para una fase autorizada.

**BLOQUEANTE (sigue vigente):** antes de habilitar vehículos de empresa, cerrar la lectura anónima de vehículos
(`vehiculos_select_anon`). Esta fase no crea vehículos de empresa.
