"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useProtegerRuta } from "../hooks/useProtegerRuta";
import BotonCerrarSesion from "../components/BotonCerrarSesion";
import SelectorEmpresaPublicacion from "../components/SelectorEmpresaPublicacion";

const SOPORTE_WHATSAPP = "5491158689383";
const SOPORTE_EMAIL = "contacto@tilalogistica.com";

const CATEGORIAS_LEGALES = ["N1", "N2", "N3"];

const TIPOS_VEHICULO = [
  { nombre: "Moto",           categoria: "N1" },
  { nombre: "Utilitario",     categoria: "N1" },
  { nombre: "Furgón",         categoria: "N1" },
  { nombre: "Pick-up",        categoria: "N1" },
  { nombre: "Camión rígido",  categoria: "N2" },
  { nombre: "Camión tractor", categoria: "N3" },
  { nombre: "Bitrén",         categoria: "N3" },
];

const TIPOS_CARROCERIA = [
  "Furgón", "Furgón térmico", "Plataforma", "Baranda volcable",
  "Cisterna", "Jaula", "Tolva", "Batea",
  "Portacontenedor", "Mosquito", "Grúa plancha",
];

const TIPOS_CARGA = [
  { nombre: "Carga común",        tipo: "general"     },
  { nombre: "Carga frágil",       tipo: "fragil"      },
  { nombre: "Carga cara",         tipo: "fragil"      },
  { nombre: "Carga peligrosa",    tipo: "peligrosa"   },
  { nombre: "Carga refrigerada",  tipo: "refrigerada" },
];

const calcularKmAutomatico = (origen: string, destino: string) => {
  const o = origen.toLowerCase();
  const d = destino.toLowerCase();
  if (o.includes("rosario") && d.includes("cordoba")) return 400;
  if (o.includes("cordoba") && d.includes("rosario")) return 400;
  if (o.includes("buenos aires") && d.includes("santa fe")) return 475;
  if (o.includes("santa fe") && d.includes("buenos aires")) return 475;
  if (o.includes("pilar") && d.includes("corrientes")) return 900;
  if (o.includes("corrientes") && d.includes("pilar")) return 900;
  return 0;
};

const MAX_PARADAS = 4;

// Espera tras la última tecla antes de pedir la distancia a /api/distancia (→ Google).
const DEBOUNCE_DISTANCIA_MS = 600;

export default function PublicarPage() {
  const { autorizado } = useProtegerRuta("cliente");
  const router = useRouter();

  const [origen, setOrigen] = useState("");
  const [destino, setDestino] = useState("");
  // Empresa dadora en cuyo nombre se publica (null = particular, como siempre). La valida el servidor.
  const [empresaId, setEmpresaId] = useState<string | null>(null);
  const [paradasIntermedias, setParadasIntermedias] = useState<string[]>([]);

  const [categoriaLegal, setCategoriaLegal] = useState("");
  const [tipoVehiculo, setTipoVehiculo] = useState("");
  const [tipoCarroceria, setTipoCarroceria] = useState("");

  const [peso, setPeso] = useState("");
  const [tipoCargaNombre, setTipoCargaNombre] = useState("");
  const [presentacion, setPresentacion] = useState("");
  const [km, setKm] = useState("");

  const [precioCliente, setPrecioCliente] = useState(0);
  const [pagoChofer, setPagoChofer] = useState(0);
  const [comisionPlataforma, setComisionPlataforma] = useState(0);
  const [publicando, setPublicando] = useState(false);

  const tiposFiltrados = categoriaLegal
    ? TIPOS_VEHICULO.filter(t => t.categoria === categoriaLegal)
    : TIPOS_VEHICULO;

  useEffect(() => {
    if (tipoVehiculo && categoriaLegal) {
      const tipo = TIPOS_VEHICULO.find(t => t.nombre === tipoVehiculo);
      if (tipo && tipo.categoria !== categoriaLegal) setTipoVehiculo("");
    }
  }, [categoriaLegal]);

  // ─── Calcular distancia ───────────────────────────────────────────────────
  // UNA sola llamada con todos los puntos (origen, paradas, destino) — antes era una por
  // tramo — y sólo cuando el usuario deja de tipear DEBOUNCE_DISTANCIA_MS: antes cada tecla
  // disparaba una llamada a Google. Un cambio posterior cancela el pedido anterior, así una
  // respuesta vieja nunca pisa los km de las direcciones actuales.
  useEffect(() => {
    if (!origen || !destino) return;
    const paradasValidas = paradasIntermedias.filter(p => p.trim() !== "");
    const puntos = [origen, ...paradasValidas, destino];
    // Mismo respaldo que antes si Google no responde: la tabla fija, tramo por tramo.
    const kmRespaldo = puntos.slice(0, -1).reduce((acc, desde, i) => acc + calcularKmAutomatico(desde, puntos[i + 1]), 0);

    const control = new AbortController();
    const t = setTimeout(async () => {
      try {
        const q = new URLSearchParams();
        puntos.forEach(p => q.append("punto", p));
        const response = await fetch(`/api/distancia?${q}`, { signal: control.signal });
        const data = await response.json();
        if (control.signal.aborted) return;
        setKm(String(data.km && data.km > 0 ? data.km : kmRespaldo));
      } catch {
        if (!control.signal.aborted) setKm(String(kmRespaldo));
      }
    }, DEBOUNCE_DISTANCIA_MS);
    return () => { clearTimeout(t); control.abort(); };
  }, [origen, destino, paradasIntermedias]);

  // ─── Calcular tarifa (cotización del SERVIDOR) ─────────────────────────────
  // /api/tarifas/cotizar usa la misma configuración de comisiones y la misma función que
  // /api/cargas/publicar: el precio que se ve acá es exactamente el que se guarda.
  useEffect(() => {
    const kilometros = Number(km);
    if (!tipoVehiculo || !tipoCargaNombre || !kilometros || kilometros <= 0) {
      setPrecioCliente(0);
      setPagoChofer(0);
      setComisionPlataforma(0);
      return;
    }

    let usuarioId: string | undefined;
    try { usuarioId = JSON.parse(localStorage.getItem("usuario") || "null")?.id; } catch { usuarioId = undefined; }
    if (!usuarioId) return;

    const control = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await fetch("/api/tarifas/cotizar", {
          method:  "POST",
          headers: { "Content-Type": "application/json", "x-user-id": usuarioId },
          body:    JSON.stringify({
            km_estimados:        kilometros,
            tipo_vehiculo:       tipoVehiculo,
            tipo_carga:          tipoCargaNombre,
            paradas_intermedias: paradasIntermedias.map(p => p.trim()).filter(Boolean),
          }),
          signal: control.signal,
        });
        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.cotizacion) {
          // Sin cotización del servidor no se muestra un precio calculado en el navegador.
          setPrecioCliente(0); setPagoChofer(0); setComisionPlataforma(0);
          return;
        }
        console.log("[publicar] cotización →", json.cotizacion);
        setPrecioCliente(json.cotizacion.precio_cliente);
        setPagoChofer(json.cotizacion.pago_chofer);
        setComisionPlataforma(json.cotizacion.comision_plataforma);
      } catch {
        if (!control.signal.aborted) { setPrecioCliente(0); setPagoChofer(0); setComisionPlataforma(0); }
      }
    }, 300);
    return () => { clearTimeout(t); control.abort(); };
  }, [tipoVehiculo, tipoCargaNombre, categoriaLegal, tipoCarroceria, km, paradasIntermedias]);

  const agregarParada = () => {
    if (paradasIntermedias.length >= MAX_PARADAS) return;
    setParadasIntermedias([...paradasIntermedias, ""]);
  };

  const actualizarParada = (index: number, valor: string) => {
    const nuevas = [...paradasIntermedias];
    nuevas[index] = valor;
    setParadasIntermedias(nuevas);
  };

  const eliminarParada = (index: number) => {
    setParadasIntermedias(paradasIntermedias.filter((_, i) => i !== index));
  };

  const publicarCarga = async () => {
    if (publicando) return;
    if (!origen || !destino || !tipoVehiculo || !peso || !tipoCargaNombre || !categoriaLegal) {
      alert("Completá todos los campos obligatorios");
      return;
    }

    const usuarioGuardado = localStorage.getItem("usuario");
    if (!usuarioGuardado) {
      alert("Sesión no encontrada. Volvé a iniciar sesión.");
      router.push("/login");
      return;
    }
    const usuario = JSON.parse(usuarioGuardado);

    const kilometros = Number(km || calcularKmAutomatico(origen, destino));
    if (!kilometros || kilometros <= 0) {
      alert("No se pudo calcular la distancia del viaje");
      return;
    }

    setPublicando(true);

    // La tarifa la calcula y la congela el servidor al publicar (misma función que la
    // cotización de la vista previa) — acá no se calcula nada.
    const paradasValidas = paradasIntermedias.map(p => p.trim()).filter(Boolean);

    const pubRes = await fetch("/api/cargas/publicar", {
      method:  "POST",
      headers: { "Content-Type": "application/json", "x-user-id": usuario.id },
      body:    JSON.stringify({
        origen,
        destino,
        tipo_vehiculo:      tipoVehiculo,
        tipo_carroceria:    tipoCarroceria,
        categoria_legal:    categoriaLegal,
        peso,
        tipo_carga:         tipoCargaNombre,
        detalles:           presentacion,
        km_estimados:       kilometros,
        paradas_intermedias: paradasValidas,
        ...(empresaId ? { empresa_id: empresaId } : {}),
      }),
    });

    if (pubRes.status === 409) {
      // La distancia que se mostraba quedó vieja: el servidor calculó la ruta definitiva y NO
      // creó la carga. Se muestran sus km y su precio, y el cliente vuelve a publicar.
      const err = await pubRes.json().catch(() => ({}));
      if (Number(err?.km_estimados) > 0) setKm(String(err.km_estimados));
      if (err?.cotizacion) {
        setPrecioCliente(err.cotizacion.precio_cliente);
        setPagoChofer(err.cotizacion.pago_chofer);
        setComisionPlataforma(err.cotizacion.comision_plataforma);
      }
      alert(err?.error ?? "La distancia del viaje cambió. Revisá el precio y volvé a publicar.");
      setPublicando(false);
      return;
    }

    if (!pubRes.ok) {
      const err = await pubRes.json().catch(() => ({}));
      alert("Error publicando carga: " + (err?.error ?? pubRes.status));
      setPublicando(false);
      return;
    }

    // Las paradas (si las hay) ya las creó el servidor junto con la carga.
    const { carga: data } = await pubRes.json();

    // Viaje creado — redirigir al panel para que el cliente elija cuándo pagar
    setPublicando(false);
    router.push("/panel-cliente?publicado=" + data.id);
  };

  if (!autorizado) return null;

  return (
    <main className="min-h-screen bg-black text-white p-4 md:p-8">
      <div className="max-w-3xl mx-auto">

        {/* Header */}
        <div className="flex items-center justify-between mb-8">
          <h1 className="text-4xl md:text-5xl font-black text-yellow-400">Publicar carga</h1>
          <BotonCerrarSesion />
        </div>

        <div className="grid gap-6">

          {/* Publicar como empresa dadora (solo si el usuario pertenece a una; si no, no se muestra) */}
          <SelectorEmpresaPublicacion alCambiarEmpresa={setEmpresaId} alElegirDeposito={setOrigen} />

          {/* Ruta */}
          <div className="bg-zinc-900 border border-zinc-800 rounded-3xl p-6 space-y-4">
            <h2 className="text-xl font-black text-yellow-400">📍 Ruta</h2>

            <input type="text" placeholder="Origen — punto de retiro" value={origen}
              onChange={e => setOrigen(e.target.value)}
              className="w-full bg-black border border-zinc-700 text-white p-4 rounded-xl focus:border-yellow-400 outline-none" />

            {paradasIntermedias.map((parada, index) => (
              <div key={index} className="flex gap-3 items-center">
                <input type="text" placeholder={`Parada ${index + 1} — dirección intermedia`} value={parada}
                  onChange={e => actualizarParada(index, e.target.value)}
                  className="bg-black border border-zinc-700 text-white p-4 rounded-xl flex-1 focus:border-yellow-400 outline-none" />
                <button onClick={() => eliminarParada(index)}
                  className="bg-red-800 hover:bg-red-700 text-white font-black px-4 py-4 rounded-xl">✕</button>
              </div>
            ))}

            {paradasIntermedias.length < MAX_PARADAS && (
              <button onClick={agregarParada}
                className="w-full bg-zinc-800 hover:bg-zinc-700 border border-dashed border-yellow-400 text-yellow-400 font-black py-4 rounded-xl text-sm">
                + Agregar parada intermedia ({paradasIntermedias.length}/{MAX_PARADAS})
              </button>
            )}

            <input type="text" placeholder="Destino final" value={destino}
              onChange={e => setDestino(e.target.value)}
              className="w-full bg-black border border-zinc-700 text-white p-4 rounded-xl focus:border-yellow-400 outline-none" />

            {km && Number(km) > 0 && (
              <div className="bg-zinc-800 rounded-xl p-3 text-center">
                <p className="text-zinc-400 text-sm">📏 Distancia estimada: <span className="text-yellow-400 font-black">{km} km</span></p>
              </div>
            )}
          </div>

          {/* Vehículo requerido */}
          <div className="bg-zinc-900 border border-zinc-800 rounded-3xl p-6 space-y-5">
            <h2 className="text-xl font-black text-yellow-400">🚛 Vehículo requerido</h2>

            <div>
              <label className="text-zinc-400 text-sm font-black mb-2 block">Categoría legal</label>
              <div className="flex gap-3">
                {CATEGORIAS_LEGALES.map(cat => (
                  <button key={cat} type="button" onClick={() => setCategoriaLegal(cat)}
                    className={`flex-1 py-3 rounded-xl font-black text-lg transition ${
                      categoriaLegal === cat ? "bg-yellow-400 text-black" : "bg-black border border-zinc-700 text-zinc-400 hover:border-yellow-400"
                    }`}>
                    {cat}
                  </button>
                ))}
              </div>
              <p className="text-zinc-600 text-xs mt-1">N1 hasta 3.5t · N2 hasta 12t · N3 más de 12t</p>
            </div>

            <div>
              <label className="text-zinc-400 text-sm font-black mb-2 block">Tipo de vehículo *</label>
              <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
                {tiposFiltrados.map(tipo => (
                  <button key={tipo.nombre} type="button"
                    onClick={() => { setTipoVehiculo(tipo.nombre); if (!categoriaLegal) setCategoriaLegal(tipo.categoria); }}
                    className={`py-3 px-2 rounded-xl font-black text-sm transition ${
                      tipoVehiculo === tipo.nombre ? "bg-yellow-400 text-black" : "bg-black border border-zinc-700 text-zinc-400 hover:border-yellow-400"
                    }`}>
                    {tipo.nombre}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="text-zinc-400 text-sm font-black mb-2 block">Tipo de carrocería</label>
              <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
                {TIPOS_CARROCERIA.map(tipo => (
                  <button key={tipo} type="button"
                    onClick={() => setTipoCarroceria(tipoCarroceria === tipo ? "" : tipo)}
                    className={`py-3 px-2 rounded-xl font-black text-sm transition ${
                      tipoCarroceria === tipo ? "bg-blue-600 text-white" : "bg-black border border-zinc-700 text-zinc-400 hover:border-blue-400"
                    }`}>
                    {tipo}
                  </button>
                ))}
              </div>
            </div>

            {(categoriaLegal || tipoVehiculo || tipoCarroceria) && (
              <div className="bg-zinc-800 border border-yellow-400/30 rounded-2xl p-4">
                <p className="text-yellow-400 text-xs font-black mb-2">VEHÍCULO SELECCIONADO</p>
                <div className="flex flex-wrap gap-2">
                  {categoriaLegal && <span className="bg-yellow-400 text-black px-3 py-1 rounded-lg text-sm font-black">{categoriaLegal}</span>}
                  {tipoVehiculo && <span className="bg-blue-600 text-white px-3 py-1 rounded-lg text-sm font-black">{tipoVehiculo}</span>}
                  {tipoCarroceria && <span className="bg-zinc-600 text-white px-3 py-1 rounded-lg text-sm font-black">{tipoCarroceria}</span>}
                </div>
              </div>
            )}
          </div>

          {/* Detalles de la carga */}
          <div className="bg-zinc-900 border border-zinc-800 rounded-3xl p-6 space-y-4">
            <h2 className="text-xl font-black text-yellow-400">📦 Detalles de la carga</h2>

            <input type="text" placeholder="Peso (ej: 500 kg, 2 toneladas)" value={peso}
              onChange={e => setPeso(e.target.value)}
              className="w-full bg-black border border-zinc-700 text-white p-4 rounded-xl focus:border-yellow-400 outline-none" />

            <div>
              <label className="text-zinc-400 text-sm font-black mb-2 block">Tipo de carga *</label>
              <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
                {TIPOS_CARGA.map(c => (
                  <button key={c.nombre} type="button" onClick={() => setTipoCargaNombre(c.nombre)}
                    className={`py-3 px-2 rounded-xl font-black text-sm transition ${
                      tipoCargaNombre === c.nombre ? "bg-yellow-400 text-black" : "bg-black border border-zinc-700 text-zinc-400 hover:border-yellow-400"
                    }`}>
                    {c.nombre}
                  </button>
                ))}
              </div>
            </div>

            <input type="text" placeholder="Presentación / detalles adicionales" value={presentacion}
              onChange={e => setPresentacion(e.target.value)}
              className="w-full bg-black border border-zinc-700 text-white p-4 rounded-xl focus:border-yellow-400 outline-none" />
          </div>

          {/* Tarifa — igual que antes */}
          {precioCliente > 0 && (
            <div className="bg-zinc-900 border border-yellow-400 rounded-3xl p-6">
              <h2 className="text-xl font-black text-yellow-400 mb-4">💰 Tarifa estimada</h2>
              <div className="text-center">
                <p className="text-zinc-400 text-sm mb-1">Precio total del servicio</p>
                <p className="text-5xl font-black text-green-400">${precioCliente.toLocaleString()}</p>
                <p className="text-zinc-500 text-sm mt-2">{km} km · {tipoVehiculo} · {tipoCargaNombre}</p>
              </div>
            </div>
          )}

          {/* Publicar */}
          <button type="button" onClick={publicarCarga} disabled={publicando}
            className={`w-full p-5 rounded-2xl font-black text-xl transition ${
              publicando ? "bg-zinc-700 text-zinc-400 cursor-not-allowed" : "bg-yellow-400 hover:bg-yellow-500 text-black hover:scale-105"
            }`}>
            {publicando ? "Publicando..." : "Publicar carga"}
          </button>

          {/* Soporte */}
          <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4">
            <p className="text-zinc-500 text-xs font-black mb-3 text-center">🆘 SOPORTE TILA</p>
            <div className="flex gap-3 justify-center">
              <a href={`https://wa.me/${SOPORTE_WHATSAPP}`} target="_blank" rel="noreferrer"
                className="bg-green-600 hover:bg-green-500 text-white font-black px-4 py-2 rounded-xl text-sm">💬 WhatsApp</a>
              <a href={`mailto:${SOPORTE_EMAIL}`}
                className="bg-zinc-700 hover:bg-zinc-600 text-white font-black px-4 py-2 rounded-xl text-sm">📧 Email</a>
            </div>
          </div>

        </div>
      </div>
    </main>
  );
}