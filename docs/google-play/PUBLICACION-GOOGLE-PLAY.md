# TILA en Google Play — paquete de publicación

Paquete `com.tilalogistica.app` · desarrollador **MSV TECNOLOGIA S.A.S.** · la app es un WebView (Capacitor) que carga
`https://tila-logistica.vercel.app`: **lo que Google revisa es lo que esté desplegado en producción**. Por eso el orden es:
producción lista (§6) → cuentas de revisión (§4) → AAB firmado (§1) → envío (§8).

Estado (2026-12-05): staging cerrado (1129 pruebas unitarias + recorridas en legacy/dual/strict). AAB de release compilado
(`android/app/build/outputs/bundle/release/app-release.aab`, versionCode 1, targetSdk 36, URL de producción, sin firmar).

## 1. Clave de subida, Play App Signing y AAB firmado

Lo corre el usuario en **su propia ventana de PowerShell** (las contraseñas se escriben ahí; nadie más las ve). `keytool`
pide la contraseña dos veces: usar una larga (≥ 16 caracteres) y guardarla en el gestor de contraseñas **antes** de seguir.

```powershell
New-Item -ItemType Directory -Force C:\Users\Martin\Documents\claves-tila | Out-Null
& "C:\Program Files\Android\Android Studio\jbr\bin\keytool.exe" -genkeypair -v `
  -keystore C:\Users\Martin\Documents\claves-tila\tila-upload.jks -storetype PKCS12 `
  -alias tila-upload -keyalg RSA -keysize 4096 -validity 10000 `
  -dname "CN=MSV TECNOLOGIA S.A.S., O=MSV TECNOLOGIA S.A.S., C=AR"
```

Firmar una copia del AAB fuera del repo y comprobarla (pide la contraseña de la clave):

```powershell
New-Item -ItemType Directory -Force C:\Users\Martin\Documents\tila-play | Out-Null
Copy-Item C:\Users\Martin\Documents\logistica-app\.claude\worktrees\eliminacion-cuenta\android\app\build\outputs\bundle\release\app-release.aab C:\Users\Martin\Documents\tila-play\TILA-1.0-1.aab
& "C:\Program Files\Android\Android Studio\jbr\bin\jarsigner.exe" -sigalg SHA256withRSA -digestalg SHA-256 `
  -keystore C:\Users\Martin\Documents\claves-tila\tila-upload.jks C:\Users\Martin\Documents\tila-play\TILA-1.0-1.aab tila-upload
cd C:\Users\Martin\Documents\logistica-app\.claude\worktrees\eliminacion-cuenta
node scripts/android/verificar-aab.mjs C:\Users\Martin\Documents\tila-play\TILA-1.0-1.aab --exigir-firma
```

Debe terminar en `✓ AAB apto para subir a Google Play` con `firmado: sí`.

**Hecho (2026-12-05):** `C:\Users\Martin\Documents\tila-play\TILA-1.0-1.aab` firmado y verificado (`jar verified`,
SHA256withRSA 4096, `firmado: sí`). Huella SHA-256 del certificado de **subida**:
`73:DF:F9:FF:12:1D:33:92:F0:1A:8B:5B:0B:28:1A:52:22:F9:F4:95:EA:91:34:9C:02:12:82:08:22:54:26:23`
(cotejar en Play Console → Integridad de la app → Firma de apps → "Certificado de clave de subida"). Los avisos de
jarsigner (autofirmado, sin timestamp) son normales para una clave de subida.

**Respaldo de la clave (obligatorio, antes de subir nada):** copiar `tila-upload.jks` a dos lugares fuera de esta PC
(pendrive cifrado y almacenamiento cifrado o gestor de contraseñas con adjuntos) y guardar la contraseña en el gestor.
Nunca al repositorio, a un chat ni a un correo sin cifrar. Si se pierde, Google la puede restablecer (con Play App Signing),
pero demora días y bloquea las actualizaciones mientras tanto.

**Play App Signing:** al subir el primer AAB, aceptar "Firma de apps de Google Play" (Google custodia la clave de firma;
la nuestra es solo de subida).

## 2. Formulario de seguridad de datos (respuestas)

| Pregunta | Respuesta |
|---|---|
| ¿Recopila o comparte datos de usuario? | **Sí, recopila.** No comparte con terceros (Supabase, Vercel, Google Maps y Mercado Pago actúan como proveedores que procesan por cuenta de TILA; lo que ve la otra parte del viaje lo inicia el usuario). |
| ¿Datos cifrados en tránsito? | **Sí** (HTTPS en todas las conexiones). |
| ¿El usuario puede pedir que se borren sus datos? | **Sí.** Desde la app (Panel → Eliminar cuenta) y en la web: `https://tila-logistica.vercel.app/eliminar-cuenta`. |
| URL para eliminar la cuenta (campo obligatorio) | `https://tila-logistica.vercel.app/eliminar-cuenta` |
| ¿Cumple la política de Familias? | No aplica: público adulto (18+). |

Datos recopilados (todos con fin **Funcionalidad de la app**; además **Prevención de fraude, seguridad y cumplimiento** donde se indica). Ninguno para publicidad ni analítica. Ninguno es "procesado efímeramente".

| Categoría de Google Play | Dato concreto en TILA | ¿Obligatorio? | Fines extra |
|---|---|---|---|
| Información personal → Nombre | nombre / razón social | Sí | Fraude y cumplimiento |
| Información personal → Correo electrónico | email de la cuenta | Sí | Gestión de la cuenta |
| Información personal → Número de teléfono | teléfono | Sí | — |
| Información personal → Dirección | domicilio, depósito, direcciones de retiro y entrega | Sí | — |
| Información personal → Otra información | DNI, CUIT/CUIL, licencia, antecedentes (transportistas) | Sí (transportistas) | Fraude y cumplimiento |
| Información financiera → Historial de compras | viajes, montos y pagos | Sí | Cumplimiento (registros contables) |
| Información financiera → Otra información financiera | CBU/CVU, alias, banco y titular (transportistas) | Sí (transportistas) | — |
| Ubicación → Ubicación precisa | GPS del transportista: lecturas puntuales al buscar cargas y seguimiento durante el viaje activo (solo con la app en primer plano) | Sí (transportistas) | Seguridad del viaje |
| Fotos y videos → Fotos | documentos, fotos del vehículo y evidencias de retiro/entrega | Sí (transportistas) | Fraude y cumplimiento |
| Mensajes → Otros mensajes en la app | chat del viaje y soporte | No (opcional) | Seguridad (denuncias) |
| Información y rendimiento de la app → Otros datos de rendimiento | nivel de batería y última señal del teléfono del transportista | Sí (transportistas) | — |

No se recopilan: contactos, calendario, audio, archivos fuera de los subidos, historial web, identificadores de publicidad.
La tarjeta la procesa Mercado Pago: TILA no recibe ni guarda números de tarjeta.

## 3. Ficha de la tienda

- **Nombre:** TILA Logística
- **Descripción breve (≤ 80):** Publicá cargas y conseguí transportistas verificados, con seguimiento en tiempo real.
- **Descripción completa:**

> TILA conecta a quienes necesitan mover cargas con transportistas independientes verificados en Argentina.
>
> Para clientes: publicá tu carga con origen, destino y tipo de vehículo, recibí un precio estimado al instante, seguí el viaje en el mapa, chateá con el transportista y recibí las fotos de retiro y entrega como comprobante. Pagás de forma segura con Mercado Pago.
>
> Para transportistas: encontrá cargas disponibles cerca tuyo, aceptá los viajes que te convienen, navegá con Google Maps o Waze, registrá la evidencia de cada etapa y consultá tus ganancias. Tu documentación se valida antes de operar para dar confianza a los clientes.
>
> Seguridad: documentos privados con acceso controlado, chat con denuncia y bloqueo de usuarios, soporte de TILA en cada viaje, y eliminación de cuenta desde la app o la web.
>
> TILA es operada por MSV TECNOLOGIA S.A.S.

- **Categoría:** Empresa · **Etiquetas:** logística, transporte, fletes
- **Correo de contacto:** `soporte@msvtecnologia.com` (soporte) · los documentos legales y la página de eliminación usan
  `contacto@msvtecnologia.com` · **Sitio web:** https://www.tilalogistica.com
- **Desarrollador (organización):** MSV TECNOLOGIA S.A.S. · CUIT 30-71969768-9 · Senillosa 571, piso 1, (C1424) CABA
- **Política de privacidad:** `https://tila-logistica.vercel.app/privacidad` (debe mostrar la versión 2026-12 al enviar)
- **Gráficos:**
  - ícono 512×512 → `public/icon-512.png` ✔
  - imagen destacada 1024×500 → `docs/google-play/graficos/imagen-destacada-1024x500.png` ✔
  - capturas de teléfono (mínimo 2, recomendadas 4–8): se toman con `adb` durante las pruebas en Android (§5), con
    cuentas sintéticas de staging (sin datos reales).
- **Clasificación de contenido (IARC):** declarar **interacción entre usuarios** (chat) con denuncia y bloqueo; sin
  violencia, sin contenido sexual, sin apuestas, sin compras digitales (los pagos son de un servicio físico).
- **Público objetivo:** 18 años o más. **Anuncios:** no contiene. **Acceso a la app:** requiere inicio de sesión → §4.
- **Permisos sensibles:** solo ubicación en primer plano y cámara; no hay ubicación en segundo plano ni acceso a fotos
  del almacenamiento, así que no corresponde ninguna declaración de permisos especiales.
- **Apps de servicios financieros:** responder que la app **no** ofrece servicios financieros (el pago lo procesa Mercado Pago).

## 4. Cuentas de revisión (en producción SOLO con autorización)

| Cuenta | Email | Rol | Estado |
|---|---|---|---|
| Revisión cliente | `revision-cliente@tilalogistica.com` | cliente | activa, con una carga de demostración publicada (sin pago) |
| Revisión transportista | `revision-transportista@tilalogistica.com` | chofer | aprobada, con documentación ficticia marcada "DOCUMENTO DE PRUEBA" |

Las crea `scripts/produccion/crear-cuentas-revision.mjs` por el **registro normal** de la app (queda el consentimiento
legal), con valores ficticios de formato válido (DNI 99000001, patente AA000AA, sin CBU real). El usuario escribe en su
consola las contraseñas y las credenciales de un admin (el script no las imprime):

```powershell
$env:REVISION_CLAVE_CLIENTE = Read-Host "Clave cliente"; $env:REVISION_CLAVE_TRANSPORTISTA = Read-Host "Clave transportista"
$env:REVISION_ADMIN_EMAIL = Read-Host "Email admin"; $env:REVISION_ADMIN_CLAVE = Read-Host "Clave admin"
cd C:\Users\Martin\Documents\logistica-app\.claude\worktrees\eliminacion-cuenta
node --use-system-ca --env-file=C:\Users\Martin\Documents\logistica-app\.env.local scripts/produccion/crear-cuentas-revision.mjs `
  --base=https://tila-logistica.vercel.app --confirmar=tila-logistica.vercel.app
```

Antes, la misma corrida contra staging (`--base=http://127.0.0.3:3133 --confirmar=127.0.0.3:3133` con `.env.staging`).
Las contraseñas van a Play Console → Contenido de la app → Acceso a la app (§8), nunca al repositorio.

## 5. Pruebas finales en Android

Necesitan un teléfono Android con "Depuración USB" activada, conectado por cable (o un emulador: requiere descargar una
imagen de sistema de ~1,5 GB y liberar memoria, porque esta PC tiene 16 GB con ~1,5 GB libres).

1. Build de prueba contra staging local: `TILA_CAP_SERVER_URL=http://localhost:3133 npx cap sync android`, `assembleDebug`,
   `adb install`, `adb reverse tcp:3133 tcp:3133`.
2. Recorrido: login cliente y transportista → publicar carga, ver precio → aceptar viaje → GPS (permiso de ubicación) →
   foto de evidencia (cámara y galería, sin permiso de almacenamiento) → ver documentos (URL firmada) → chat: denunciar y
   bloquear → Eliminar cuenta → botón atrás del sistema, girar pantalla, sin conexión.
3. Capturas para la ficha con `adb exec-out screencap -p`.
4. **Antes de subir a la tienda:** `npx cap sync android` **sin** `TILA_CAP_SERVER_URL`, `bundleRelease` y `verificar-aab.mjs`
   (rechaza cualquier URL que no sea producción).
5. Después del despliegue (§6): prueba interna en Play Console con el AAB firmado, que ya carga producción.

## 6. Respaldo y despliegue en producción (preparado, NO ejecutar sin autorización)

Regla de dependencias: **lo aditivo antes del código, el código antes de cerrar accesos.** El código actual de producción
lee con la clave pública tablas que C3–S7 cierran; el código nuevo necesita las tablas de E1/E2/M1 y la fila legal de L1.

| Paso | Qué | Quién / cómo | Verificación | Si falla |
|---|---|---|---|---|
| 0 | Respaldo de datos + Storage | `node --use-system-ca --env-file=<repo>\.env.local scripts/produccion/respaldo-produccion.mjs --destino=C:\Users\Martin\Documents\respaldos-tila --confirmar=imbtepvdscdtpxkleihi.supabase.co` (solo lectura) | `[ok]`, MANIFIESTO sin errores | no seguir |
| 0b | Esquema actual | usuario: `docs/staging/LEER-ESQUEMA-PRODUCCION.sql` en el SQL Editor → JSON al Escritorio | comparar con la foto del 2026-10-11 (columnas de `usuarios` iguales: E2 las clasifica) | no seguir |
| 1 | **Lote 1 aditivo**: S5 → E1 → E2 → M1 → L1 | usuario: `docs/seguridad/lotes/LOTE-PRODUCCION-1-ADITIVO.sql` | `LOTE PRODUCCION 1 OK`; la app actual sigue igual (alta de prueba no necesaria: L1 conserva 2026-07) | cada migración tiene su rollback; L1 no lo necesita |
| 2 | Variables en Vercel (producción) | usuario: `TILA_SESSION_SECRET` (≥ 32, distinto de staging; ver abajo), `TILA_AUTH_MODE=dual`, `TILA_AUTH_MODE_CRITICAS` y `TILA_MODULO_EMPRESAS` sin definir. Es la única variable nueva respecto de `main` | las variables se aplican en el deploy del paso 3 | quitar variables |
| 3 | **Código**: commit de este trabajo → merge a `main` → deploy de Vercel | con autorización expresa de commit/merge | recorrida rápida en producción: login, panel, `/privacidad` 2026-12, `/eliminar-cuenta` | Instant Rollback (todavía no se cerró nada) |
| 4 | **Lote 2 fase 0**: C3 → C4 → C5A → C5B | usuario: `LOTE-PRODUCCION-2-FASE0.sql` | `LOTE PRODUCCION 2 OK`; paneles cliente/chofer cargan | rollbacks en orden inverso |
| 5 | **Lote 3 cierre**: S1 → S2 → S3 → S4 → S6 → S7 | usuario: `LOTE-PRODUCCION-3-CIERRE.sql` | `LOTE PRODUCCION 3 OK`; documentos se ven con URL firmada; evidencias suben | rollbacks en orden inverso |
| 6 | R1 | usuario: Supabase → Realtime → Settings → desactivar *Allow public access* | el aviso "No Realtime RLS policies found" es esperado (`docs/seguridad/10-REALTIME-PRIVADO.md`) | volver a activarlo |
| 7 | Cuentas de revisión | §4 | login de ambas | — |
| 8 | `dual` → `strict` | cuando `[auth-migracion] sesion=ausente` sea ~0 (≥ 7 días; no bloquea el envío a Google) | — | volver a `dual` |

**Secreto de sesión sin que se vea** (PowerShell del usuario; lo deja en el portapapeles para pegarlo en Vercel → Settings →
Environment Variables → Production, tipo *Sensitive*):

```powershell
$b = New-Object byte[] 48; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b) | Set-Clipboard; $b = $null
```

**Qué entra en el commit del paso 3:** todo el trabajo de `feat/eliminacion-cuenta` **excepto** `android/capacitor.settings.gradle`
(sus rutas `../../../../node_modules` son propias del worktree; `npx cap sync` lo regenera). `main` avanza por fast-forward:
`main..feat/eliminacion-cuenta` = 15 commits ya auditados (fase 0 + empresas, con `TILA_MODULO_EMPRESAS` apagado) + este
commit; `origin/main` no se movió (verificado el 2026-12-06).

**Staging (2026-12-06):** `LOTE-STAGING-2-LEGAL` aplicado; en la instancia strict, páginas legales con los datos de MSV y
altas de cliente y transportista con consentimientos 2026-12 (versión, `documento_legal_id` y hash de la fila vigente): OK.

Pasos 1, 3, 4, 5 y 6 pueden hacerse el mismo día en horario de baja actividad (todo se validó junto en staging), o espaciados
según `docs/seguridad/07-PLAN-DESPLIEGUE-SEGURIDAD.md`. El envío a Google (§8) va **después del paso 7**.
Rollback del código a una versión anterior a este trabajo: primero los rollbacks S7 → S1 y C5B → C3; recién después el
Instant Rollback de Vercel. Los lotes se regeneran con `node scripts/produccion/armar-lotes.mjs` (verificados por
`supabase/tests/lotesProduccion.test.mjs`).

## 7. Documentos legales v2026-12

Archivos `app/lib/legal/{terminos,privacidad,contrato-transportista}/v2026-12.ts`, ya vigentes en el código. Cambios
respecto de 2026-07: identificación de MSV TECNOLOGIA S.A.S.; chat con conductas prohibidas, denuncia, bloqueo y sanciones
(Términos §13, Contrato §17); eliminación de cuenta (Términos §23, Privacidad §14: app, web y email, 5 días hábiles,
cancelable); qué se elimina y qué se conserva (Privacidad §12: 10 años lo contable; chats, evidencias y consentimientos "por
el plazo necesario", sin fijar los plazos que siguen pendientes de validación jurídica); documentos en espacios privados con
enlace firmado (Privacidad §7). Los usuarios existentes conservan su aceptación de 2026-07 (no hay reaceptación).

**Completo (2026-12-06):** CUIT 30-71969768-9, domicilio Senillosa 571, piso 1, (C1424) CABA, inscripción IGJ 18/11/2026,
contacto `contacto@msvtecnologia.com`. Migración `supabase/migrations/20261205_documentos_legales_v2026_12.sql` (L1)
generada y lotes armados en `docs/seguridad/lotes/`. Si cambia una sola letra de un .ts, regenerar ambos (las pruebas lo
detectan).

## 8. Subir el AAB y enviar a revisión (Play Console)

1. **Crear la app:** Play Console → Crear app → nombre "TILA Logística", idioma predeterminado español (Latinoamérica),
   App, Gratis; aceptar las declaraciones.
2. **Contenido de la app** (menú "Supervisar y mejorar" → Contenido de la app / "Política"): política de privacidad (§3),
   acceso a la app (las dos cuentas de §4 con sus contraseñas e instrucciones: "Iniciar sesión con email y contraseña. El
   cliente ya tiene una carga publicada; el transportista está aprobado. No hace falta pagar."), anuncios: no,
   clasificación de contenido (§3), público objetivo 18+, seguridad de los datos (§2), apps de servicios financieros: no,
   apps gubernamentales: no, salud: no.
3. **Ficha principal de Play Store:** textos y gráficos de §3.
4. **Prueba interna:** Probar y publicar → Pruebas → Prueba interna → Crear versión → aceptar Play App Signing → subir
   `TILA-1.0-1.aab` → notas "Primera versión" → Guardar → Revisar → Lanzar. Agregar como testers los emails de quienes
   prueban; instalar desde el enlace de participación y repetir la recorrida corta en producción.
5. Copiar el **SHA-256 del certificado de firma de la app** (Probar y publicar → Configuración → Integridad de la app) a
   `public/.well-known/assetlinks.json`, junto al de debug, y redeploy (App Links del retorno de Mercado Pago).
6. **Producción:** si la cuenta de desarrollador es de **organización** (MSV TECNOLOGIA S.A.S.), se puede pasar directo:
   Producción → Crear versión → "Agregar desde la biblioteca" (el mismo AAB) → países: Argentina → Revisar → Enviar a
   revisión. Si la cuenta fuera **personal** y nueva, Google exige antes una prueba cerrada con al menos 12 testers durante
   14 días.
7. **Panel → "Enviar cambios a revisión"** (Resumen de la publicación). La revisión suele tardar de 1 a 7 días; las
   observaciones llegan por email y al Inbox de Play Console.
