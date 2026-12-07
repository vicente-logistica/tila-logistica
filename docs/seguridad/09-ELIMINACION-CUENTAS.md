# 09 · Eliminación de cuentas (Google Play · Ley 25.326 art. 16)

Rama: `feat/eliminacion-cuenta` (worktree aislado). Estado: **desarrollo local terminado; NADA ejecutado contra ninguna base, NADA desplegado**.
Prerrequisito de lanzamiento: resolver las vulnerabilidades de la auditoría 2026-09-18 (auth por `x-user-id` en producción,
lectura anon de `usuarios`, buckets públicos). Ver la sección 9.

> ⚠️ **Irreversibilidad.** Una anonimización ejecutada NO se puede deshacer. Los rollbacks de este documento revierten la
> ESTRUCTURA (tablas, funciones, triggers); no recuperan ningún dato borrado o anonimizado. Lo mismo vale para los archivos
> borrados de Storage.

---

## 1. Reglas de negocio implementadas

| Regla | Implementación |
|---|---|
| Sin período de arrepentimiento de 15 días ni plazo general de 30 | La solicitud por app/web queda **confirmada** al recibirse. Puede cancelarse mientras no se ejecute. |
| Plazo legal: 5 días hábiles (art. 16) | `fecha_limite` = recepción + `configuracion_eliminacion.plazo_dias_habiles` (default 5), fecha de Argentina (UTC−3), sin fines de semana ni `feriados` (configurables). |
| Plazos configurables | `configuracion_eliminacion` (fila única) y `politica_retencion_datos` (una fila por categoría). |
| Excepciones justificadas | Acción admin `registrar_excepcion` (códigos `obligacion_legal`, `obligacion_economica`, `obligacion_contractual`, `reclamo`, `otro`) con motivo y base legal obligatorios. Queda en el historial de la solicitud (append-only en la práctica, con control de concurrencia). |
| Solicitud confirmada bloquea operaciones NUEVAS | Trigger en `cargas`: impide publicar (INSERT) y asignar/aceptar (UPDATE de `chofer_id`). |
| …sin interrumpir viajes activos | Los cambios de estado, GPS, evidencias, chat, pagos/webhook de Mercado Pago y republicación NO se bloquean. La ejecución espera a que no haya viajes activos (bloqueo `viaje_activo_*`). |
| 10 años para documentación contable | `identidad_fiscal`, `cobro_transportista`, `registros_operaciones` = 120 meses, `definido`. |
| Chats, consentimientos, evidencias | Plazos **PROVISORIOS** (12/60/12 meses), marcados `pendiente_validacion_juridica` en la base y en la UI. |
| Reclamos abiertos | `reclamo_abierto` bloquea la ejecución y suspende la purga de retenciones de esa solicitud. |

### Estados de la solicitud

```
            (app / web: identidad verificada)          (manual por email)
                         │                                    │
                         ▼                                    ▼
                    confirmada  ◄──── verificar (nota ≥10) ── pendiente_verificacion
                     │   │   │                                    │
          ejecutar ──┘   │   └── cancelar / rechazar ──► cancelada / rechazada
   (sin bloqueos,        │
    texto "ELIMINAR")    ▼
                     ejecutada  (idempotente; archivos pendientes reintentables)
```

Una sola solicitud abierta por usuario (índice único parcial). Reintentos y carreras devuelven la existente.

### Bloqueos de la ejecución (se re-evalúan DENTRO de la transacción)

`rol_admin` · `viaje_activo_cliente` · `viaje_activo_transportista` · `pago_en_revision` (`pago_estado = requiere_revision`) ·
`conciliacion_pendiente` (movimientos de billetera o pagos cancelados sin conciliación confirmada por un admin) ·
`titular_empresa_con_miembros` (solo si existe el módulo empresas) · `reclamo_abierto`.

## 2. Qué se borra, qué se anonimiza y qué se conserva

| Dato | Acción al ejecutar |
|---|---|
| Fila de `usuarios` | **Se anonimiza, no se borra** (32 columnas). `consentimientos_legales` tiene FK `ON DELETE CASCADE` + triggers de inmutabilidad: un DELETE fallaría o borraría la prueba del consentimiento. Email → `baja-<id>@eliminado.invalid`, contraseña → NULL, `eliminado = true`, `anonimizado_at = now()`. |
| Columnas de `usuarios` no clasificadas | La función **aborta** (cualquier columna nueva debe clasificarse en `reglas.ts` y en el SQL; un test lo controla). |
| `documentacion_chofer` + archivos | Se borran filas y archivos (Storage API, verificado por listado). |
| `vehiculos` propios + fotos/documentos | Se borran; `vehiculo_activo_id` → NULL. |
| Carpeta `{usuarioId}/` en ambos buckets | Barrido recursivo (huérfanos incluidos). |
| GPS en `cargas` (lat/lng/velocidad/señal) | → NULL. El viaje (montos, estados, ids de pago) se conserva. |
| `mensajes_viaje` | Remitente → "Usuario eliminado". Contenido: según política (`chat_mensajes`, hoy 12 meses provisorio). |
| Evidencias | Según política (`evidencias_viaje`, hoy 12 meses provisorio); al vencer se borran filas y fotos. |
| Identidad fiscal y datos de cobro | Copia mínima en `retenciones_baja.datos` (solo estas 2 categorías pueden tener `datos`) por 120 meses. |
| Viajes, pagos, billetera, paradas | Se conservan (registros contables), vinculados al id técnico ya anonimizado. A los 120 meses pasan a **revisión manual** (no se borran solos). |
| Consentimientos legales | Se conservan (tabla inmutable). A los 60 meses (provisorio) → revisión manual. |
| Módulo empresas (si existe) | `chofer_contexto` borrado, `flota_habilitaciones` cerradas, membresías → `desvinculado`, invitaciones revocadas, contacto de empresa limpiado si coincide. |
| Auditoría | Fila en `auditoria_operaciones` (si existe) solo con conteos e ids. |

## 3. Seguridad (verificaciones pedidas)

| Punto | Cómo se cubre | Dónde se prueba |
|---|---|---|
| Revocación de sesiones/tokens | Las sesiones son HMAC sin estado (no hay revocación por usuario). La cuenta queda `eliminado = true`, y `motivoBloqueoCuenta` + login lo rechazan en cada request que re-lee la base. **Riesgo residual**: rutas que no re-leen el estado (lista en §8) — verificar en staging. `localStorage.usuario` del dispositivo queda con datos viejos hasta cerrar sesión (no es fuente de autorización). | staging (matriz R-SEG) |
| Login con credenciales viejas | Email reemplazado + contraseña NULL; `verificarPassword(null, x)` = false. | `eliminacion.test.mjs` + staging |
| Solicitudes fraudulentas | App: sesión firmada + contraseña + confirmación. Web: email+contraseña, respuesta idéntica ante email inexistente o clave errónea, límite por cuenta y por origen, campo trampa, solo JSON. Manual: nota de verificación obligatoria. Admins no pueden pedir su baja por este circuito ni ejecutar la propia. Toda solicitud se puede cancelar hasta la ejecución, que la hace un admin. | `eliminacion.test.mjs` |
| Carreras baja ↔ viajes ↔ pagos | Trigger `FOR KEY SHARE` sobre la fila del usuario vs `FOR UPDATE` de la ejecución: serializan. La ejecución re-evalúa bloqueos con el lock tomado. | estático + staging (R-CON) |
| Idempotencia / reintentos | Índice único de solicitud abierta, 23505 → devuelve la existente; ejecución sobre `ejecutada` devuelve el resultado guardado; archivos pendientes reintentables. | `eliminacion.test.mjs` |
| Borrado efectivo de Storage | Storage API (el trigger `protect_delete` impide borrar por SQL) + verificación por listado; lo no verificado queda en `archivos_pendientes`. | `eliminacion.test.mjs` + staging |
| Protección de datos retenidos | Tablas nuevas con RLS, sin policies, `REVOKE` a anon/authenticated; funciones solo `service_role`. | `supabase/tests/eliminacionCuentas.test.mjs` |
| Sin datos personales en logs/auditoría | Logs con ids y códigos de error; intentos web como HMAC; auditoría con conteos. | test "logs" |

## 4. Inventario de datos personales

| Lugar | Datos | Cubierto por la ejecución |
|---|---|---|
| `usuarios` | identidad, contacto, documentos, cobro, vehículo, batería, zona | Sí (anonimiza) |
| `documentacion_chofer` | estados y URLs de documentos | Sí (borra) |
| `vehiculos` | patente, seguro, fotos | Sí (borra propios) |
| `cargas` | GPS del transportista; direcciones/contactos de carga del cliente | GPS sí; direcciones/contactos de la carga se conservan como registro de operación (**decisión jurídica pendiente**) |
| `mensajes_viaje` | nombre del remitente, texto | Nombre sí; texto según política |
| `evidencias_viaje` / fotos `evidencias/{carga}/` | fotos, firmas/datos de entrega | Según política |
| `billetera_chofer`, pagos MP | montos, ids de pago | Se conservan (contable) |
| `paradas_viaje` | direcciones | Se conservan (operación) |
| `consentimientos_legales` | fecha, versión, hash, **IP, user-agent** | Se conservan (inmutable) — decisión pendiente |
| `auditoria_operaciones` | ids de actor/objeto | Se conserva |
| Módulo empresas (no está en prod) | membresías, invitaciones (email/DNI), contexto | Sí |
| Buckets `documentacion-choferes`, `vehiculos` | archivos (**públicos en prod**) | Sí (borra y verifica) |
| Tablas `backup_*_20260614` | copia completa de usuarios/cargas/mensajes/billetera | **NO** (prohibido tocarlas) → §6 |
| Supabase PITR / backups diarios | copia de todo | No (expiran según el plan de Supabase) — declarar en la política |
| Logs de Vercel / Supabase | URLs, IPs, posibles ids | No — revisar retención en los paneles |
| Mercado Pago | datos del pagador | Fuera de TILA (responsable: MP) — informado en `/eliminar-cuenta` |
| Google Maps | consultas de direcciones | Sin datos persistidos por TILA |
| Dispositivo (`localStorage`: `usuario`, `viajeActivoId`, `tila_mp_checkout_activo`) | copia del perfil | Se borra al cerrar sesión / desinstalar |
| Emails recibidos en `legal@` | solicitudes manuales | Fuera del sistema — definir retención |

## 5. Procedimiento en staging (cuando se autorice)

1. Snapshot / backup del proyecto de staging.
2. Verificar paridad de esquema con producción (`docs/seguridad/07-…`).
3. Aplicar E1 `20261203_eliminacion_cuentas_modelo.sql` → debe imprimir `E1 OK`.
4. Aplicar E2 `20261203_eliminacion_cuentas_funciones.sql` → `E2 OK`.
5. Configurar `TILA_SESSION_SECRET` (≥32) y `TILA_AUTH_MODE=strict` en staging.
6. Desplegar la rama en un preview de Vercel apuntado a staging (nunca a producción).
7. Correr la matriz de regresión (§7) con usuarios de prueba.
8. Probar el rollback completo (R2 → R1) en una base limpia y en una base con solicitudes (R1 debe negarse).

## 6. Tablas backup (`backup_*_20260614`) — procedimiento independiente, SUJETO A AUTORIZACIÓN

No se tocaron. Propuesta para decidir más adelante:

1. **Conservación**: definir plazo (propuesta: hasta validar la migración de junio y no más de 12 meses).
2. **Acceso restringido**: ya tienen RLS sin policies; agregar `REVOKE ALL ... FROM anon, authenticated` (borrador abajo).
3. **Bajas ejecutadas**: mientras existan, registrar en la solicitud que hay copias en backups (no se anonimizan para no alterarlas).
4. **Eliminación segura**: exportación cifrada fuera de Supabase si se requiere conservar → verificación → `DROP TABLE` con acta.

```sql
-- BORRADOR, NO EJECUTAR sin autorización expresa. No está en supabase/migrations/.
-- REVOKE ALL ON public.backup_usuarios_20260614, public.backup_cargas_20260614,
--               public.backup_mensajes_20260614, public.backup_billetera_20260614 FROM anon, authenticated;
```

## 7. Matriz de regresión

**Funcionalidades existentes (deben quedar iguales)**

| ID | Flujo | Esperado |
|---|---|---|
| R-CLI-1 | Registro y login de cliente | Igual que antes |
| R-CLI-2 | Publicar carga + pago Mercado Pago (sandbox) | Igual; webhook `pendiente_pago → pendiente` funciona |
| R-CLI-3 | Seguimiento GPS, chat, cancelación, historial | Igual |
| R-CHO-1 | Registro de transportista, documentación, vehículos | Igual |
| R-CHO-2 | Aceptar viaje, estados, evidencias, paradas, GPS en segundo plano | Igual |
| R-CHO-3 | Billetera y liquidaciones | Igual |
| R-EMP-1 | Empresas: registro dadora/transportista, invitaciones, flota (si está activo) | Igual |
| R-ADM-1 | Admin: aprobaciones, documentación, reasignar/liberar, comisiones, suspender | Igual |
| R-ADM-2 | Admin: nuevo módulo "Eliminación de cuentas" visible y aislado | Sin efecto en los otros módulos |
| R-UI-1 | Paneles cliente/transportista: enlace "Eliminar mi cuenta" | Solo un enlace nuevo |

**Eliminación**

| ID | Caso | Esperado |
|---|---|---|
| E-1 | Pedir desde app con contraseña errónea ×N | 401 y luego 429 |
| E-2 | Pedir desde app OK | Confirmada, plazo = 5 hábiles |
| E-3 | Con solicitud confirmada: publicar carga / aceptar viaje | Error `TILA_BAJA_CONFIRMADA` |
| E-4 | Con solicitud confirmada y viaje en curso: avanzar estados, GPS, evidencias, chat, cobrar | Todo funciona |
| E-5 | Ejecutar con viaje activo | 409 con bloqueo, nada borrado |
| E-6 | Ejecutar sin bloqueos | Anonimizado; archivos borrados (comprobar en el bucket); retenciones creadas |
| E-7 | Login con credenciales viejas | Rechazado |
| E-8 | Cookie de sesión vieja en cada ruta de §8 | Rechazada |
| E-9 | Web: email inexistente vs clave errónea | Respuesta idéntica |
| E-10 | Manual: registrar, verificar, ejecutar | Plazo desde la fecha de recepción |
| E-11 | Doble clic / dos admins ejecutando a la vez | Una ejecución; la otra devuelve el resultado |
| R-CON-1 | Aceptar viaje en paralelo a la ejecución | O se acepta y la ejecución se bloquea, o se ejecuta y el aceptar falla |
| E-12 | Procesar vencimientos con reclamo abierto | No purga esa solicitud |
| E-13 | Verificar logs de Vercel/Supabase tras E-1…E-12 | Sin emails, contraseñas ni IPs propios del flujo |

## 8. Rutas que no re-leen el estado de cuenta directamente (verificar en staging, E-8)

Admin: `cargas/estado`, `reasignar`, `liberar`, `choferes/[id]/documentacion`, `configuracion/*`, `evidencias` ·
`cargas/evidencia/subida`, `cargas/paradas`, `cargas/publicar` (cubierta por el trigger), `vehiculos-cliente` ·
`chofer/archivos/subida`, `chofer/estado`, `chofer/oportunidades-vuelta` · `auth/logout`. Delegan en librerías que pueden
o no consultar `eliminado`; no se modificaron para no alterar funcionalidades existentes.

## 9. Dependencias y prerrequisitos

- **Prerrequisito de lanzamiento**: corregir la auditoría 2026-09-18. Con `TILA_AUTH_MODE=legacy` cualquiera que envíe
  `x-user-id` se hace pasar por otro usuario en las rutas viejas; las rutas nuevas de eliminación usan siempre sesión
  firmada, pero la seguridad global depende del paso a `strict`.
- `TILA_SESSION_SECRET` configurado (sin él, la solicitud web/app responde 503).
- Las rutas de eliminación no dependen del módulo empresas (lo detectan si existe).
- Rama `fix/ios-appstore-prep` (solo `MapaTILA.tsx`): sin relación.

## 10. Rollback

1. `supabase/rollbacks/20261203_eliminacion_cuentas_funciones.rollback.sql` (triggers + funciones). Seguro en cualquier momento.
2. `supabase/rollbacks/20261203_eliminacion_cuentas_modelo.rollback.sql` (tablas + columna). **Se niega** si hay
   solicitudes, retenciones o cuentas anonimizadas: con datos reales, conservar las tablas (son el registro del
   cumplimiento) y solo revertir el código.
3. Código: revertir el merge de la rama. Las rutas responden "no disponible" (503) si faltan las tablas.

## 11. Decisiones jurídicas pendientes

1. Plazos de chats, evidencias, consentimientos y del propio registro de solicitud (hoy provisorios).
2. Si las direcciones y contactos de las cargas del cliente se conservan como registro contable o se anonimizan.
3. IP y user-agent en `consentimientos_legales`: conservar completos o truncar al cumplirse la finalidad.
4. Base legal exacta de los 10 años (CCyC art. 328 / Ley 11.683) y si aplica a datos de cobro del transportista.
5. Email de privacidad (`contacto@msvtecnologia.com`) y datos del responsable (MSV TECNOLOGIA S.A.S.) en la página pública.
6. Plazo de conservación de las tablas backup y de los emails de solicitudes manuales.
7. Texto de la política de privacidad sobre backups de Supabase (PITR) y logs.
