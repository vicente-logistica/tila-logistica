import type { SupabaseClient } from "@supabase/supabase-js";
import type { AlmacenPrivado, BucketPrivado } from "./archivosPrivados";

/** AlmacenPrivado sobre supabase.storage (cliente service_role). Solo para rutas de servidor. */
export function almacenSupabase(db: SupabaseClient): AlmacenPrivado {
  return {
    async firmarLecturas(bucket: BucketPrivado, rutas: string[], segundos: number) {
      const m = new Map<string, string>();
      if (!rutas.length) return m;
      const { data, error } = await db.storage.from(bucket).createSignedUrls(rutas, segundos);
      if (error || !data) return m;
      for (const x of data) if (x.path && x.signedUrl && !x.error) m.set(x.path, x.signedUrl);
      return m;
    },
    async firmarSubida(bucket: BucketPrivado, ruta: string, reemplazar: boolean) {
      const { data, error } = await db.storage.from(bucket).createSignedUploadUrl(ruta, { upsert: reemplazar });
      return error || !data ? null : { token: data.token };
    },
  };
}

/** Base pública del proyecto: las referencias guardadas se construyen con ella (igual que getPublicUrl del navegador). */
export function baseStorage(): string {
  return process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL ?? "";
}
