import type { ClienteDb, EmpresaAutorizada } from "./autorizarEmpresa.ts";

/**
 * AISLAMIENTO entre empresas. Toda lectura o escritura del módulo pasa por `clienteDeEmpresa(db, empresaAutorizada)`,
 * que fuerza el filtro por la empresa que devolvió autorizarEmpresa():
 *   · select / update / delete → siempre `.eq(<columna de empresa>, empresa.id)`;
 *   · insert → la columna de empresa la pone el servidor; si la fila trae OTRA empresa, se rechaza;
 *   · update → no se puede cambiar la columna de empresa (mover filas a otra empresa) ni el id;
 *   · tablas fuera de la lista → error (no hay acceso "libre" a otras tablas desde el módulo).
 * El navegador nunca decide a qué empresa pertenece una fila.
 */

export class ErrorAislamiento extends Error {
  constructor(mensaje: string) { super(mensaje); this.name = "ErrorAislamiento"; }
}

/** Tablas con columna de empresa y operaciones permitidas a través del cliente acotado. */
const TABLAS: Record<string, { columna: string; insertar: boolean; modificar: boolean; borrar: boolean }> = {
  empresas:              { columna: "id",         insertar: false, modificar: true,  borrar: false },
  empresa_miembros:      { columna: "empresa_id", insertar: true,  modificar: true,  borrar: false },
  empresa_invitaciones:  { columna: "empresa_id", insertar: true,  modificar: true,  borrar: false },
  empresa_depositos:     { columna: "empresa_id", insertar: true,  modificar: true,  borrar: true },
  documentacion_empresa: { columna: "empresa_id", insertar: true,  modificar: true,  borrar: false },
  flota_habilitaciones:  { columna: "empresa_id", insertar: true,  modificar: true,  borrar: false },
  vehiculos:             { columna: "empresa_id", insertar: true,  modificar: true,  borrar: false },
  viaje_asignaciones:    { columna: "empresa_id", insertar: true,  modificar: false, borrar: false }, // append-only
  billetera_empresa:     { columna: "empresa_id", insertar: true,  modificar: false, borrar: false },
};

/** Columna de empresa en `cargas` según el tipo: la dadora es el cliente; la transportista, el titular del servicio. */
export function columnaEmpresaEnCargas(tipo: EmpresaAutorizada["tipo"]): string {
  return tipo === "dadora" ? "empresa_cliente_id" : "empresa_transportista_id";
}

function configTabla(tabla: string, tipo: EmpresaAutorizada["tipo"]) {
  if (tabla === "cargas") return { columna: columnaEmpresaEnCargas(tipo), insertar: false, modificar: true, borrar: false };
  const c = TABLAS[tabla];
  if (!c) throw new ErrorAislamiento(`Tabla no permitida en el módulo de empresas: ${tabla}`);
  return c;
}

export function clienteDeEmpresa(db: ClienteDb, empresa: Pick<EmpresaAutorizada, "id" | "tipo">) {
  if (!empresa?.id) throw new ErrorAislamiento("Empresa sin autorizar");
  const id = empresa.id;
  return {
    empresaId: id,
    /** SELECT acotado a la empresa. Se pueden encadenar más filtros (.eq, .in, .order…). */
    select(tabla: string, columnas = "*") {
      const c = configTabla(tabla, empresa.tipo);
      return db.from(tabla).select(columnas).eq(c.columna, id);
    },
    /** INSERT: la columna de empresa la fija el servidor. */
    insert(tabla: string, filas: Record<string, unknown> | Record<string, unknown>[]) {
      const c = configTabla(tabla, empresa.tipo);
      if (!c.insertar) throw new ErrorAislamiento(`No se permite insertar en ${tabla} desde el módulo de empresas`);
      const lista = (Array.isArray(filas) ? filas : [filas]).map((f) => {
        const v = f[c.columna];
        if (v !== undefined && v !== null && String(v) !== id) throw new ErrorAislamiento(`Intento de insertar en ${tabla} para otra empresa`);
        return { ...f, [c.columna]: id };
      });
      return db.from(tabla).insert(lista);
    },
    /** UPDATE acotado a la empresa; no puede cambiar la columna de empresa ni el id. */
    update(tabla: string, cambios: Record<string, unknown>) {
      const c = configTabla(tabla, empresa.tipo);
      if (!c.modificar) throw new ErrorAislamiento(`No se permite modificar ${tabla}`);
      if (c.columna in cambios || "id" in cambios) throw new ErrorAislamiento(`No se puede cambiar la empresa ni el id de una fila de ${tabla}`);
      return db.from(tabla).update(cambios).eq(c.columna, id);
    },
    /** DELETE acotado a la empresa (solo donde está permitido). */
    delete(tabla: string) {
      const c = configTabla(tabla, empresa.tipo);
      if (!c.borrar) throw new ErrorAislamiento(`No se permite borrar en ${tabla}`);
      return db.from(tabla).delete().eq(c.columna, id);
    },
  };
}

/** Claves que NUNCA se aceptan del navegador en el módulo (las decide el servidor). */
export const CLAVES_PROHIBIDAS_DEL_NAVEGADOR = [
  "id", "empresa_id", "usuario_id", "chofer_id", "cliente_id", "user_id", "userId", "x-user-id",
  "empresa_cliente_id", "empresa_transportista_id", "aceptada_por", "creada_por", "invitado_por", "otorgada_por",
  "verificada_por", "validado_por", "estado_verificacion", "roles_efectivos", "created_at", "updated_at",
] as const;

/**
 * Valida un body contra una lista blanca. Rechaza cualquier clave desconocida y, con un mensaje explícito, cualquier
 * identificador que el servidor debe decidir (empresa_id, usuario_id, chofer_id…), salvo que la ruta lo permita
 * expresamente en `permitidas` (p. ej. el vehiculo_id que elige el chofer, que después se valida contra la empresa).
 */
export function validarCampos(body: unknown, permitidas: readonly string[]):
  { ok: true; datos: Record<string, unknown> } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "Body inválido" };
  const b = body as Record<string, unknown>;
  const prohibidas = Object.keys(b).filter((k) => (CLAVES_PROHIBIDAS_DEL_NAVEGADOR as readonly string[]).includes(k) && !permitidas.includes(k));
  if (prohibidas.length) return { ok: false, error: `No se aceptan identificadores enviados por el navegador: ${prohibidas.join(", ")}` };
  const desconocidas = Object.keys(b).filter((k) => !permitidas.includes(k));
  if (desconocidas.length) return { ok: false, error: `Campos no permitidos: ${desconocidas.join(", ")}` };
  return { ok: true, datos: { ...b } };
}
