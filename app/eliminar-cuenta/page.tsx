import Link from "next/link";
import SolicitudEliminacionCuenta from "../components/eliminacion/SolicitudEliminacionCuenta";
import { EMAIL_PRIVACIDAD, DESARROLLADOR_PLAY } from "../lib/eliminacion/textos";

export const metadata = {
  title: "Eliminar cuenta — TILA",
  description: "Cómo solicitar la eliminación de tu cuenta de TILA Logística y de tus datos personales.",
};

/**
 * Página PÚBLICA de eliminación de cuenta (URL que se declara en Google Play → Seguridad de los datos).
 * Funciona con y sin sesión: con sesión firmada pide solo la contraseña; sin sesión, email y contraseña.
 * Si el servicio no está disponible, el procedimiento por correo electrónico sigue siendo válido.
 */
export default function EliminarCuentaPage() {
  return (
    <main className="min-h-screen bg-black text-white px-4 py-10">
      <div className="max-w-3xl mx-auto space-y-8">
        <Link href="/" className="text-zinc-400 hover:text-yellow-400 text-sm">← Volver a TILA</Link>

        <header>
          <h1 className="text-3xl md:text-4xl font-black text-yellow-400 mt-4">Eliminar tu cuenta de TILA</h1>
          <p className="text-zinc-400 mt-2">
            App <strong className="text-white">TILA Logística</strong> · Desarrollador en Google Play: {DESARROLLADOR_PLAY}
          </p>
        </header>

        <section className="space-y-3 text-zinc-300">
          <h2 className="text-xl font-black text-white">Cómo pedirla</h2>
          <ol className="list-decimal pl-6 space-y-2">
            <li><strong className="text-white">Desde la app:</strong> en tu panel, tocá <em>Solicitar eliminación de cuenta</em>.</li>
            <li><strong className="text-white">Desde esta página:</strong> con el email y la contraseña de tu cuenta (formulario de abajo).</li>
            <li>
              <strong className="text-white">Por correo electrónico</strong> (si no recordás la contraseña): escribí a{" "}
              <a href={`mailto:${EMAIL_PRIVACIDAD}?subject=Solicitud%20de%20eliminaci%C3%B3n%20de%20cuenta`} className="text-yellow-400 hover:underline">{EMAIL_PRIVACIDAD}</a>{" "}
              desde el email registrado en TILA, indicando tu nombre y que querés eliminar tu cuenta. Podemos pedirte datos
              adicionales para verificar que sos el titular. <strong className="text-white">Nunca te vamos a pedir tu contraseña por correo.</strong>
            </li>
          </ol>
        </section>

        <SolicitudEliminacionCuenta />

        <section className="space-y-3 text-zinc-300">
          <h2 className="text-xl font-black text-white">Plazos</h2>
          <p>
            Procesamos la eliminación dentro de los <strong className="text-white">5 días hábiles</strong> desde que recibimos la
            solicitud (Ley 25.326 de Protección de Datos Personales, art. 16), una vez verificada tu identidad.
          </p>
          <p>
            Si existe una obligación pendiente —un viaje en curso, un pago o una liquidación sin resolver, un reclamo abierto o
            una obligación legal— te informamos el motivo y la eliminación se completa en cuanto se resuelve. Desde que tu
            solicitud queda confirmada <strong className="text-white">no podés publicar ni aceptar viajes nuevos</strong>; los
            viajes que ya estén en curso deben completarse.
          </p>
          <p>Podés cancelar la solicitud mientras no se haya ejecutado, desde la app o desde esta página.</p>
        </section>

        <section className="space-y-3 text-zinc-300">
          <h2 className="text-xl font-black text-white">Qué se elimina</h2>
          <ul className="list-disc pl-6 space-y-1">
            <li>Tus datos de perfil: nombre, email, teléfono, DNI, domicilio, datos de cobro y contraseña.</li>
            <li>La documentación del transportista (DNI, licencia, antecedentes, seguro, VTV) y sus archivos.</li>
            <li>Tus vehículos, sus documentos y fotos.</li>
            <li>La ubicación GPS guardada de tus viajes.</li>
            <li>Tu nombre en los chats (aparecerá como “Usuario eliminado”).</li>
          </ul>
          <p>Tu cuenta deja de poder usarse: no se puede volver a iniciar sesión con las credenciales anteriores.</p>
        </section>

        <section className="space-y-3 text-zinc-300">
          <h2 className="text-xl font-black text-white">Qué se conserva y por cuánto tiempo</h2>
          <p>Solo conservamos lo que una obligación legal, contable o contractual exige, con acceso restringido:</p>
          <ul className="list-disc pl-6 space-y-1">
            <li>
              <strong className="text-white">Registros contables y de operaciones</strong> (viajes, montos, pagos, liquidaciones
              y el nombre y documento o CUIT necesarios para respaldarlos): <strong className="text-white">10 años</strong>.
            </li>
            <li>
              <strong className="text-white">Mensajes, evidencias fotográficas de los viajes y constancias de aceptación de los
              documentos legales</strong>: por un plazo limitado, para atender reclamos y acreditar el cumplimiento.{" "}
              {/* PENDIENTE DE VALIDACIÓN JURÍDICA: publicar el plazo definitivo antes del despliegue. */}
              Plazo en definición jurídica; lo publicaremos en esta página.
            </li>
            <li>Si hay un reclamo abierto, los datos vinculados se conservan hasta que se resuelva.</li>
          </ul>
          <p>
            Las copias de seguridad técnicas se gestionan con acceso restringido y se renuevan o eliminan según su propio
            procedimiento. Mercado Pago conserva los registros de los pagos que procesó, como responsable independiente.
          </p>
        </section>

        <section className="space-y-2 text-zinc-400 text-sm">
          <p>
            Más información en la <Link href="/privacidad" className="text-yellow-400 hover:underline">Política de Privacidad</Link>.
            Si tu solicitud no es atendida en plazo, podés recurrir a la Agencia de Acceso a la Información Pública (AAIP),
            órgano de control de la Ley 25.326.
          </p>
        </section>
      </div>
    </main>
  );
}
