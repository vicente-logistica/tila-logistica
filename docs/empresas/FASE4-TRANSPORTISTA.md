# Módulo de empresas · Fase 4 — Empresa transportista: registro, panel, miembros e invitaciones

> **Estado (2026-10-10):** implementado y probado **solo localmente**. No se ejecutó ninguna migración ni se tocó Supabase,
> staging o producción. Todo queda detrás de `TILA_MODULO_EMPRESAS=completo` (con `off` o `dadora`, las rutas de esta fase
> responden 404 y las pantallas no muestran nada nuevo).

## 1. Qué hace

### Registro (dos caminos)
| Camino | Quién | Resultado |
|---|---|---|
| `/registro-transportista` → `POST /api/empresas/registro-transportista` (público) | Persona sin cuenta | Cuenta nueva con rol **`empresa`** (solo gestiona empresas), empresa **pendiente**, pertenencia **titular**, consentimiento legal, sesión firmada |
| `/empresa` → `POST /api/empresas/transportista` (sesión firmada) | Cuenta existente (chofer, `empresa` o dador) | Empresa pendiente; la cuenta queda **titular**. Un **chofer** puede marcar "también manejo" → roles `[titular, chofer]` con **la misma cuenta** |

- Contraseña con bcrypt (mínimo 8), CUIT con dígito verificador, único por tipo (el mismo CUIT puede ser dadora y
  transportista), política de aceptación (`chofer` / `despachante` / `ambos`, por defecto `ambos`).
- Una cuenta puede ser titular de **una** transportista; puede ser chofer, despachante o administrador de **varias**.
- Si un paso falla se compensa (borra lo creado). **Pendiente validar con PostgreSQL real** (ver §5).

### Decisión de diseño: cuenta `empresa` y titular que maneja
`usuarios.rol` admite un solo valor. Para no tocar el esquema ni el flujo de choferes:
- quien **solo administra** (titular que no maneja, administrador, despachante sin cuenta) usa una cuenta `empresa`
  (valor nuevo de `usuarios.rol`, sin cambio de esquema: la columna es `text` sin CHECK). El login la lleva a `/empresa`.
  Todas las rutas existentes la rechazan (sus controles son listas permitidas de `cliente`/`chofer`/`admin`): falla cerrada.
- quien **también maneja** usa su cuenta de **chofer** (aprobada por TILA, con su documentación) y registra la empresa desde
  su panel. Así administra y conduce con la misma cuenta. Una cuenta `empresa` no puede tener el rol `chofer`.

### Panel `/empresa`
Para cualquier cuenta que pertenezca a una transportista (la identidad es la sesión firmada; el servidor decide empresa y
permisos en cada pedido):
- **selector** cuando el usuario pertenece a varias transportistas (y enlace a `/mi-empresa` si también es de una dadora);
- estado de verificación y aviso: **sin aprobación de TILA no hay operaciones de transporte**;
- datos de la empresa y **política de aceptación** (solo titular: permiso `configurar_politica`);
- **documentación** (bucket privado, URLs firmadas): constancia de CUIT e **inscripción en el RUTA** (obligatorias; el RUTA con
  vencimiento), estatuto, poder del representante y seguro de responsabilidad civil (opcionales);
- **miembros**: roles múltiples, suspender, reactivar, desvincular;
- **invitaciones**: por email o DNI, con roles; enlace para compartir (copiar / WhatsApp); revocar.

### Miembros — reglas (servidor)
- El rol `titular` no se otorga ni se quita; el titular no se suspende ni se desvincula; nadie cambia su propio estado.
- Solo el titular otorga `administrador` o modifica a un administrador; un administrador gestiona despachantes y choferes.
- El rol `chofer` exige cuenta de chofer de TILA (`usuarios.rol = chofer`).
- Quitar el rol chofer, suspender o desvincular a quien tiene **viajes de esa empresa en curso** → 409.
- Al perder `conducir` en una empresa: su "operando como" de **esa** empresa vuelve a independiente y se cierran **solo** sus
  habilitaciones de flota de esa empresa (las de otras empresas no se tocan).
- Escritura condicionada al estado leído: si otro administrador cambió al miembro, 409 (no se pisa).

### Invitaciones
- Token aleatorio de 256 bits, mostrado **una sola vez**; en la base solo su SHA-256. Vence a los 7 días.
- El enlace lleva el token en el **fragmento** (`/empresa/invitacion#t=…`): no viaja en la navegación ni queda en registros;
  la página lo envía en el body de un POST.
- Solo la **persona invitada** puede aceptarla o rechazarla (email o DNI de su cuenta). El rol chofer exige cuenta de chofer.
- Aceptar: si ya es miembro activo suma roles; si fue desvinculado vuelve con los roles invitados; si está suspendido, 409.
- Un administrador o despachante **sin cuenta** puede crearla desde la invitación (rol `empresa`, con el email invitado).
  Los choferes se registran como chofer (con aprobación de TILA) y después aceptan.
- La aceptación "toma" la invitación con una actualización condicional (pendiente → aceptada): un token sirve una vez.

## 2. Compatibilidad

| Componente | Cambio |
|---|---|
| Chofer independiente (panel, viajes, GPS, evidencias, billetera, vehículos, registro) | **Ninguno** en la lógica. `/panel-chofer` suma una tarjeta (`TarjetaEmpresasChofer`) que con el módulo sin `completo` no renderiza nada |
| `/login` | Una línea: rol `empresa` → `/empresa`. Cliente, chofer y admin igual que antes. La API de login no cambió |
| `useProtegerRuta` | Agrega `empresa: "/empresa"` al mapa de paneles (una cuenta `empresa` que entra a otro panel es redirigida a `/empresa`) |
| `/crear-cuenta` | Botón "Empresa transportista" solo con el módulo `completo` |
| `GET /api/empresas/mias` | Agrega `rol` (de la cuenta, según la base) a la respuesta |
| Documentación y edición de empresa (fase 3) | Tipos de documento según el tipo de empresa; `politica_aceptacion` editable solo en transportistas |
| Verificación admin (fase 3) | Documentación obligatoria de transportista: constancia de CUIT + RUTA vigente |
| Dadora (fase 3) | Sin cambios de comportamiento |

## 3. Rutas nuevas (todas con `moduloTransportistaApagado()` → 404 salvo `TILA_MODULO_EMPRESAS=completo`)

| Ruta | Sesión firmada | Autorización |
|---|---|---|
| `POST /api/empresas/registro-transportista` | no (crea la cuenta) | — |
| `POST /api/empresas/transportista` | sí | cuenta chofer, `empresa` o dador |
| `GET /api/empresas/[id]/miembros` | sí | `gestionar_miembros` |
| `PATCH /api/empresas/[id]/miembros/[usuarioId]` | sí | `gestionar_miembros` + jerarquía |
| `GET/POST /api/empresas/[id]/invitaciones` | sí | `gestionar_miembros` (administrador solo lo invita el titular) |
| `DELETE /api/empresas/[id]/invitaciones/[invitacionId]` | sí | `gestionar_miembros` (revoca; no borra la fila) |
| `POST /api/empresas/invitaciones/ver` | no (exige token válido) | — (sin datos personales) |
| `POST /api/empresas/invitaciones/aceptar` · `…/rechazar` | sí | la persona invitada |
| `POST /api/empresas/invitaciones/registro` | no (exige token válido) | invitación por email, sin rol chofer |

Páginas nuevas: `/registro-transportista`, `/empresa`, `/empresa/invitacion`.

## 4. Pruebas

- `app/lib/empresas/fase4Transportista.test.mjs` (**31**): registro (éxito, campos prohibidos, validaciones, duplicados,
  compensación); alta desde cuenta (titular que maneja con la misma cuenta y sin cambios en su cuenta de chofer; reglas por
  tipo de cuenta); verificación obligatoria (pendiente → nadie despacha ni conduce; aprobada → unión de permisos de varios
  roles); multi-empresa; aislamiento (otra empresa → 404; filtros por empresa en todas las consultas); permisos por rol;
  jerarquía; titular que activa/desactiva su rol chofer; viajes en curso; cierre de contexto y habilitaciones solo de esa
  empresa; concurrencia; invitaciones (token solo como hash, vencimiento, duplicados, revocación, ver sin datos personales,
  aceptar solo el invitado, una sola vez, unión de roles, reingreso, suspendido, compensación, rechazo, alta con invitación);
  política de aceptación; documentación de transportista; aprobación admin con RUTA vigente; estáticos (interruptor de
  transportistas en las 10 rutas, sesión antes de procesar, login y guarda de rutas compatibles, chofer independiente
  intacto, sin vehículos ni viajes de empresa).
- Tests existentes ajustados sin debilitarlos:
  - `seguridadUsuarios.test.mjs`: la lista de módulos de servidor que escriben `usuarios` suma `registroTransportista.ts` y
    `miembrosEmpresa.ts` (y se verifica que ningún componente de navegador los importe);
  - `fase3Dadora.test.mjs`: el control estático de rutas acepta el interruptor de transportistas y las tres rutas públicas
    nuevas (las demás siguen exigiendo sesión antes de procesar).
- **Mutaciones: 14/14 detectadas** (destinatario de la invitación, administrador otorgado por un administrador, viajes en
  curso, token en claro, rol chofer sin cuenta de chofer, invitación vencida, reseteo de contexto, jerarquía sobre el
  titular, rol de la cuenta registrada, `conduce` sin cuenta de chofer, compensación del registro, RUTA obligatorio, sesión en
  una ruta, interruptor de transportistas).

## 5. Riesgos y pendientes antes de activar `completo`

1. Todo lo de la fase 3 (§5 de `FASE3-DADORA.md`): migración de la fase 1 aplicada, `TILA_SESSION_SECRET`, bucket privado y
   subida firmada probados en staging y Android, texto legal propio de empresas, límite de intentos en las rutas públicas.
2. **Reversiones (compensaciones) con PostgreSQL real**: registro de transportista, alta con invitación y aceptación de
   invitaciones solo se probaron con la base falsa. Validar en staging con errores concurrentes (dos aceptaciones del mismo
   token, dos registros con el mismo CUIT/email, fallo de red a mitad de la compensación). Alternativa si hay huecos: función
   SQL transaccional (requiere migración).
3. ~~**Cuentas `empresa` en el panel admin**~~ — **resuelto en la revisión pre-fase 5** (`docs/seguridad/04-VEHICULOS-SERVIDOR.md`
   §4): filtro y acciones de suspender/reactivar en "Usuarios"; una cuenta suspendida o rechazada no inicia sesión ni gestiona
   empresas aunque tenga una cookie vigente.
4. **Invitaciones sin envío automático**: TILA no envía emails; el titular comparte el enlace (copiar / WhatsApp). El enlace
   da acceso a aceptar solo a la persona con ese email o DNI, pero conviene compartirlo por un canal privado.
5. **Después de iniciar sesión** la persona invitada debe volver a abrir el enlace (el login no conserva el destino).
6. Rutas públicas nuevas (`registro-transportista`, `invitaciones/ver`, `invitaciones/registro`): sumarlas a la regla de
   límite de intentos del Firewall.
7. Un chofer pendiente de aprobación no puede iniciar sesión (regla actual del login), así que no puede aceptar invitaciones
   ni registrar su empresa hasta que TILA lo apruebe. Es coherente con la verificación obligatoria; queda documentado.
8. **BLOQUEANTE (sigue vigente):** antes de habilitar vehículos de empresa (fase 5), cerrar la lectura anónima de vehículos
   (`vehiculos_select_anon`). Las lecturas del navegador ya están migradas al servidor (local); falta desplegar y aplicar el
   cierre: ver `docs/seguridad/04-VEHICULOS-SERVIDOR.md` §5. Esta fase no crea vehículos, viajes ni contextos de conducción de empresa (lo verifica un test).
9. Viajes simultáneos: sin cambios; los controles de concurrencia, vehículo, horarios y estados se diseñan antes de la fase 6.
