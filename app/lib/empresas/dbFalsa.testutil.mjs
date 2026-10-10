// Base de datos FALSA en memoria para los tests del módulo de empresas (no se conecta a nada).
// Imita lo que usan las bibliotecas: from(t).select/insert/update/upsert/delete + eq/in/is/order/limit/maybeSingle/single.
// Registra cada consulta (tabla, operación, filtros) para poder verificar el AISLAMIENTO entre empresas.
import crypto from "node:crypto";

export function crearDb(tablas = {}, { fallarEn = new Set() } = {}) {
  const T = {};
  for (const [k, v] of Object.entries(tablas)) T[k] = v.map((f) => ({ ...f }));
  const log = [];

  class Q {
    constructor(tabla) { Object.assign(this, { tabla, op: "select", cols: "*", f: [], ret: null, lim: null, uno: null, v: null, conflicto: null }); }
    select(c = "*") { if (this.op === "select") this.cols = c; else this.ret = c; return this; }
    insert(v) { this.op = "insert"; this.v = v; return this; }
    update(v) { this.op = "update"; this.v = v; return this; }
    upsert(v, o = {}) { this.op = "upsert"; this.v = v; this.conflicto = o.onConflict ?? "id"; return this; }
    delete() { this.op = "delete"; return this; }
    eq(c, v) { this.f.push({ t: "eq", c, v }); return this; }
    in(c, vs) { this.f.push({ t: "in", c, vs }); return this; }
    is(c, v) { this.f.push({ t: "is", c, v }); return this; }
    order() { return this; }
    limit(n) { this.lim = n; return this; }
    maybeSingle() { this.uno = "maybe"; return this; }
    single() { this.uno = "single"; return this; }
    then(a, b) { return this.run().then(a, b); }
    coincide(r) {
      return this.f.every((x) => x.t === "eq" ? String(r[x.c]) === String(x.v)
        : x.t === "in" ? x.vs.some((v) => String(v) === String(r[x.c]))
        : (r[x.c] ?? null) === x.v);
    }
    proy(r, cols) { if (!cols || cols === "*") return { ...r }; const o = {}; for (const c of cols.split(",").map((s) => s.trim())) o[c] = r[c]; return o; }
    async run() {
      log.push({ tabla: this.tabla, op: this.op, filtros: this.f.map((x) => ({ ...x })), valores: this.v });
      if (fallarEn.has(this.tabla)) return { data: null, error: { message: "falla simulada" } };
      if (!T[this.tabla]) return { data: null, error: { code: "PGRST205", message: `tabla ${this.tabla} inexistente` } };
      const filas = T[this.tabla];
      if (this.op === "select") {
        let r = filas.filter((x) => this.coincide(x)).map((x) => this.proy(x, this.cols));
        if (this.lim) r = r.slice(0, this.lim);
        if (this.uno) {
          if (r.length > 1) return { data: null, error: { code: "PGRST116", message: "más de una fila" } };
          if (r.length === 0) return this.uno === "single" ? { data: null, error: { code: "PGRST116", message: "sin filas" } } : { data: null, error: null };
          return { data: r[0], error: null };
        }
        return { data: r, error: null };
      }
      if (this.op === "insert") {
        const nuevas = (Array.isArray(this.v) ? this.v : [this.v]).map((x) => ({ id: x.id ?? crypto.randomUUID(), ...x }));
        filas.push(...nuevas);
        return { data: this.ret ? nuevas.map((x) => this.proy(x, this.ret)) : null, error: null };
      }
      if (this.op === "upsert") {
        const fila = this.v, k = this.conflicto;
        const existente = filas.find((x) => String(x[k]) === String(fila[k]));
        if (existente) Object.assign(existente, fila); else filas.push({ ...fila });
        return { data: null, error: null };
      }
      const af = filas.filter((x) => this.coincide(x));
      if (this.op === "update") for (const x of af) Object.assign(x, this.v);
      else for (const x of af) filas.splice(filas.indexOf(x), 1);
      return { data: this.ret ? af.map((x) => this.proy(x, this.ret)) : null, error: null };
    }
  }
  return { from: (t) => new Q(t), T, log };
}
