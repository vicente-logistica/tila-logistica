import Link from "next/link";

/**
 * Acceso a "Solicitar eliminación de cuenta" para los perfiles de cliente y transportista (requisito de Google Play:
 * la opción debe estar dentro de la app). Solo navega a /eliminar-cuenta; no consulta nada ni cambia el panel.
 */
export default function EnlaceEliminarCuenta() {
  return (
    <div className="mt-4 flex justify-center">
      <Link href="/eliminar-cuenta" className="text-zinc-500 hover:text-red-400 text-sm underline underline-offset-4">
        Solicitar eliminación de cuenta
      </Link>
    </div>
  );
}
