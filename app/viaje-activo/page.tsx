"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "../lib/supabase";
import { useProtegerRuta } from "../hooks/useProtegerRuta";
import MapaTILA, { ParadaMapa } from "../components/MapaTILA";
import HudChofer from "../components/HudChofer";
import ChatAsistencia from "../components/ChatAsistencia";
import ChatToast from "../components/ChatToast";
import { registrarEvidenciaApi, estadoAEvento } from "../lib/evidencias";
import { avisarSesionVencida } from "../lib/sesionVencida";
import AvisoSesionVencida from "../components/AvisoSesionVencida";
import { playChatSound } from "../utils/chatSound";
import type { TramoRecorrido } from "../lib/geo/desgloseRecorrido";
import VueltaACasaPanel from "../components/VueltaACasaPanel";
import { actualizarEstadoChofer } from "../lib/estadoChoferCliente";
import { hablar, detenerVoz } from "../utils/vozNavegacion";
import { diagLog } from "../utils/diagLoggerNav";

const LS_VOZ_ACTIVA = "tila_voz_activa";

// ─── GPS: arranque, reintento y watchdog ───────────────────────────────────────
// maximumAge del watch: 5s (antes 0, fresco siempre). Un fix cacheado de hasta 5s
// alcanza para mostrar camión/ruta de inmediato al abrir Viaje Activo; los próximos
// callbacks del mismo watch siguen llegando con posiciones reales según las vaya
// entregando el proveedor de ubicación — maximumAge no "cachea" los siguientes fixes,
// sólo afecta si el primero puede resolverse con uno reciente en vez de esperar un GPS
// fix 100% nuevo.
const GPS_MAXIMUM_AGE_ARRANQUE_MS = 5000;
// Backoff antes de reintentar armar el watch después de un timeout (code===3) — evita
// reintentar instantáneamente en loop si el GPS sigue sin responder.
const GPS_REINTENTO_BACKOFF_MS = 1500;
// Si pasan estos ms sin ningún fix desde que se armó el watcher (o desde el último fix
// real), se asume que el watcher "murió" en silencio (sin más callbacks de éxito NI de
// error — el caso observado en la prueba real) y se lo reinicia por las suyas.
const GPS_WATCHDOG_SIN_FIX_MS = 15000;

// ─── Estados y flujo ──────────────────────────────────────────────────────────
const ESTADOS_ORDEN = [
  { nombre: "En camino",           color: "bg-yellow-400 text-black",  label: "INICIAR VIAJE",          abreNav: true  },
  { nombre: "Carga retirada",      color: "bg-blue-600 text-white",    label: "CARGA RETIRADA",         abreNav: false },
  { nombre: "En ruta",             color: "bg-purple-600 text-white",  label: "INICIAR TRAMO A DESTINO", abreNav: true  },
  { nombre: "Descarga completada", color: "bg-red-600 text-white",     label: "DESCARGA COMPLETADA",    abreNav: false },
  { nombre: "Viaje finalizado",    color: "bg-green-600 text-white",   label: "FINALIZAR VIAJE",        abreNav: false },
];

const LABELS = ["A", "B", "C", "D", "E", "F"];

// ─── Recorrido restante (planilla 📋) ─────────────────────────────────────────
const REFRESCO_RECORRIDO_MS = 150 * 1000; // 2,5 min — la caché del servidor dura 3 min
type EstadoRecorrido =
  | { estado: "calculando" | "sin_gps" | "error" }
  | { estado: "ok"; datos: { tramos: TramoRecorrido[]; totalTexto: string | null; totalDuracionTexto: string | null; sinPendientes: boolean } };

// ─── Instrucción operativa ────────────────────────────────────────────────────
interface Instruccion { emoji: string; titulo: string; subtitulo: string; colorBorde: string; }

function getInstruccion(estado: string, paradas: any[], idx: number): Instruccion {
  const label = paradas.length > 0 && idx < paradas.length
    ? paradas[idx]?.tipo === "retiro" ? "retiro"
    : paradas[idx]?.tipo === "entrega" ? "entrega"
    : `parada ${String.fromCharCode(65 + idx)}`
    : null;
  switch (estado) {
    case "Chofer asignado":    return { emoji: "🚚", titulo: "Iniciá el viaje",         subtitulo: "Dirigite al punto de retiro",                                      colorBorde: "border-green-500"  };
    case "En camino":          return { emoji: "📍", titulo: "Punto de retiro",          subtitulo: label ? `Llegá al ${label} y confirmá` : "Llegá al lugar de carga", colorBorde: "border-yellow-400" };
    case "Carga retirada":     return { emoji: "🚛", titulo: "Carga retirada",           subtitulo: "Dirigite al destino de entrega",                                   colorBorde: "border-blue-500"   };
    case "En ruta":            return { emoji: "🏁", titulo: "En ruta al destino",       subtitulo: label ? `Dirigite a la ${label}` : "Dirigite al punto de entrega",  colorBorde: "border-purple-500" };
    case "Descarga completada":return { emoji: "✅", titulo: "Descarga completada",      subtitulo: "Confirmá la finalización del viaje",                               colorBorde: "border-red-500"    };
    case "Viaje finalizado":   return { emoji: "🎉", titulo: "Viaje finalizado",         subtitulo: "Excelente trabajo",                                                colorBorde: "border-green-400"  };
    default:                   return { emoji: "🚛", titulo: estado || "Viaje activo",   subtitulo: "Seguí las instrucciones",                                          colorBorde: "border-zinc-600"   };
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
const esUuidValido = (v: any) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || ""));
const fmt = (iso: string | null | undefined) => {
  if (!iso) return null;
  const d = new Date(iso);
  return `${String(d.getDate()).padStart(2,"0")}/${String(d.getMonth()+1).padStart(2,"0")}/${d.getFullYear()} ${String(d.getHours()).padStart(2,"0")}:${String(d.getMinutes()).padStart(2,"0")}`;
};

// ─── Aviso legal ──────────────────────────────────────────────────────────────
const AVISO_LEGAL = "TILA no se responsabiliza por el navegador utilizado por el conductor. La elección de ruta, restricciones viales, multas, accesos, desvíos y decisiones de conducción son responsabilidad exclusiva del conductor.";

// ─── Sonido finalización — función sincrónica pura, fuera del componente ──────
// Al estar fuera del componente, no hay closures ni async que interfieran con el
// user-gesture token del browser. Se llama DIRECTO desde el onClick del botón.
function reproducirFinalizadoChofer() {
  console.log("🎉 CLICK FINALIZAR: intentando audio");
  const audio = new Audio("/sounds/alerta-viaje.mp3?v=final");
  audio.volume = 1;
  audio.currentTime = 0;
  audio.loop = false;
  audio.play()
    .then(() => console.log("🎉 CLICK FINALIZAR: audio OK"))
    .catch(err => console.warn("🎉 CLICK FINALIZAR: audio ERROR", err));
}

export default function ViajeActivoPage() {
  const { autorizado } = useProtegerRuta("chofer");
  const router = useRouter();

  const [viaje, setViaje]             = useState<any>(null);
  const [cargando, setCargando]       = useState(true);
  const [festejo, setFestejo]         = useState(false);
  const [gpsEstado, setGpsEstado]     = useState("GPS...");
  const [velocidadGps, setVelocidadGps] = useState(0);
  const [headingChofer, setHeadingChofer] = useState<number | null>(null);
  const [bateriaNivel, setBateriaNivel]     = useState<number | null>(null);
  const [bateriaCargando, setBateriaCargando] = useState<boolean | null>(null);
  const [bateriaDisponible, setBateriaDisponible] = useState(false);
  const [ultimaSenal, setUltimaSenal] = useState("");
  // ─── GPS fresco vs. posición persistida ───────────────────────────────────
  // viaje.lat/lng se pisa tanto por la carga inicial desde la base (última posición
  // guardada de una sesión anterior, potencialmente vieja) como por watchPosition (GPS
  // real de ESTA sesión) — MapaTILA no podía distinguir el origen. Mientras
  // gpsFrescoDisponible sea false, NO se le pasa ninguna posición de navegación a
  // MapaTILA (lat/lng van en null): más vale esperar unos segundos al primer fix real
  // que arrancar el filtro GPS/detector de desvío/origen de recálculo anclados a una
  // posición de la base de datos.
  const [gpsFrescoDisponible, setGpsFrescoDisponible] = useState(false);
  const [ultimoGpsFresco, setUltimoGpsFresco]         = useState<{ lat: number; lng: number } | null>(null);
  // accuracy del último GPS fresco: SÍ es estado (no ref) — MapaTILA la recibe como
  // prop para no reelegir segmento/sumar lectura de desvío con un fix de mala
  // precisión (ver UMBRAL_ACCURACY_MALA_METROS en MapaTILA.tsx). timestamp sigue en
  // ref: sólo se usa para loguear evidencia en el momento en que llega, nadie más lo
  // vuelve a leer después.
  const [accuracyGpsFresco, setAccuracyGpsFresco] = useState<number | null>(null);
  const timestampGpsFrescoRef = useRef<number | null>(null);
  // Ref espejo de gpsFrescoDisponible: el callback de watchPosition vive dentro de un
  // useEffect de larga duración (no se recrea en cada tick) — leer el STATE ahí adentro
  // quedaría con el valor de cuando el efecto se armó (siempre false), marcando cada
  // tick como "primero". El ref, en cambio, siempre está al día.
  const gpsFrescoRecibidoRef = useRef(false);
  const [vozActiva, setVozActiva] = useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    const guardado = localStorage.getItem(LS_VOZ_ACTIVA);
    return guardado === null ? true : guardado === "1";
  });
  const toggleVoz = useCallback(() => {
    setVozActiva(prev => {
      const nuevo = !prev;
      localStorage.setItem(LS_VOZ_ACTIVA, nuevo ? "1" : "0");
      // Al silenciar, corta también cualquier locución YA en curso — sin esto, un
      // anuncio que estaba hablando en el momento de tocar el botón seguía hasta
      // terminar solo, dando la impresión de que el botón "no apaga realmente".
      if (!nuevo) detenerVoz();
      return nuevo;
    });
  }, []);
  // MapaTILA sólo detecta el evento y arma el texto — acá se decide si efectivamente
  // se habla (según vozActiva) y se reproduce (ver app/utils/vozNavegacion.ts).
  const onAnuncioVoz = useCallback((mensaje: string) => {
    if (vozActiva) hablar(mensaje);
  }, [vozActiva]);

  // ─── navegadorActivo: quién es el navegador turn-by-turn vigente ───────────
  // 'tila' | 'waze' | 'google'. NO afecta el seguimiento/logística del viaje (tracking
  // GPS, estado de viaje/parada/carga/pago, botones — todo eso sigue igual siempre).
  // Sólo gatea si TILA actúa como navegador turn-by-turn: recalcula ruta, evalúa
  // desvío, corre la máquina de maniobra y habla — ver navegacionTilaActiva en
  // MapaTILAProps. Elegir Waze/Google en el selector (abrirNavegador) es la ÚNICA forma
  // de pasar a 'waze'/'google'. Vuelve a 'tila' de dos formas: el botón "🗺️ Mapa TILA"
  // del mismo selector (elegirMapaTila), o automáticamente al detectar que la app volvió
  // a primer plano tras usar el navegador externo (ver volverATila/appStateChange más
  // abajo) — la auditoría de sesión real mostró que, sin esto último, el chofer que sólo
  // cambiaba de app y volvía se quedaba con TILA suspendido indefinidamente.
  const [navegadorActivo, setNavegadorActivo] = useState<"tila" | "waze" | "google">("tila");
  const navegacionTilaActiva = navegadorActivo === "tila";
  // Con navegador externo activo, TILA no debe seguir armando/hablando anuncios
  // propios — se withholdea la prop entera en vez de dejar que MapaTILA arme el texto
  // y descartarlo acá, para que quede un solo punto de verdad (ver uso en el JSX).
  const onAnuncioVozTila = navegacionTilaActiva ? onAnuncioVoz : undefined;
  const onDetenerVozTila = navegacionTilaActiva ? detenerVoz : undefined;

  // Espejo en ref de navegadorActivo — el listener de appStateChange (más abajo) se
  // registra una sola vez y vive mientras dure la página; leer el STATE directamente
  // ahí adentro quedaría con el valor de cuando el efecto se armó (mismo motivo que
  // silenciarChatViajeRef/mostrarChatRef un poco más abajo en este archivo).
  const navegadorActivoRef = useRef<"tila" | "waze" | "google">(navegadorActivo);
  useEffect(() => { navegadorActivoRef.current = navegadorActivo; }, [navegadorActivo]);

  // Única lógica real de "volver a navegadorActivo=tila" — compartida entre el botón
  // explícito del selector (elegirMapaTila) y el listener de foreground/resume. origen
  // sólo es informativo para el log, para distinguir un caso del otro en la evidencia.
  const volverATila = useCallback((origen: "boton" | "foreground") => {
    if (navegadorActivoRef.current === "tila") return;
    const navegadorAnterior = navegadorActivoRef.current;
    setNavegadorActivo("tila");
    diagLog(`[TILA_NAV_DIAG] NAVEGADOR_ACTIVO_CAMBIO anterior=${navegadorAnterior} nuevo=tila origen=${origen} t=${Math.round(performance.now())}`);
    diagLog(`[TILA_NAV_DIAG] TILA_NAV_REANUDADA origen=${origen} t=${Math.round(performance.now())}`);
  }, []);

  // Detecta el regreso real a primer plano tras abrir Waze/Google como app externa —
  // TILA nunca se cierra en ese momento, sólo pierde el foreground (AppLauncher/Browser
  // abren la otra app por encima). Sin este listener, sólo el botón del selector podía
  // revertir a 'tila' (ver comentario junto a navegadorActivo). Sólo se registra en
  // plataforma nativa — en web no existe este ciclo de vida ni tiene sentido.
  useEffect(() => {
    let handle: { remove: () => void } | null = null;
    let cancelado = false;
    (async () => {
      const { Capacitor } = await import("@capacitor/core");
      if (!Capacitor.isNativePlatform()) return;
      const { App } = await import("@capacitor/app");
      const h = await App.addListener("appStateChange", ({ isActive }) => {
        if (isActive) volverATila("foreground");
      });
      if (cancelado) { h.remove(); return; }
      handle = h;
    })();
    return () => { cancelado = true; handle?.remove(); };
  }, [volverATila]);

  const [paradas, setParadas]                     = useState<any[]>([]);
  const [paradaActivaIndex, setParadaActivaIndex] = useState(0);
  const [confirmandoParada, setConfirmandoParada] = useState(false);

  const [viajeCanceladoPorCliente, setViajeCanceladoPorCliente] = useState(false);

  // UI
  // Arranca minimizado: el mapa debe ser la prioridad visual durante la conducción.
  // Sin localStorage a propósito — sólo dura mientras este viaje siga montado.
  const [panelExpandido, setPanelExpandido]   = useState(false);
  // Posición Y real (viewport, getBoundingClientRect().top) del borde superior del panel
  // flotante inferior — se la pasamos a MapaTILA para que ubique al camión pegado arriba
  // del panel, no sólo restando una altura (ver panelTopPx en MapaTILA). Se remide con
  // ResizeObserver (cambios de tamaño del panel — expandir/minimizar, contenido nuevo
  // como el aviso de pago) y también en resize/orientationchange (cambios del viewport
  // que no necesariamente redimensionan el panel en sí).
  const panelRef = useRef<HTMLDivElement>(null);
  const [panelTopPx, setPanelTopPx] = useState<number | undefined>(undefined);
  useEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    const medir = () => setPanelTopPx(el.getBoundingClientRect().top);
    const observer = new ResizeObserver(medir);
    observer.observe(el);
    window.addEventListener("resize", medir);
    window.addEventListener("orientationchange", medir);
    medir();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", medir);
      window.removeEventListener("orientationchange", medir);
    };
  }, []);
  const [mostrarChat, setMostrarChat]         = useState(false);
  const [mostrarDetalles, setMostrarDetalles] = useState(false);
  const [mostrarVueltaCasa, setMostrarVueltaCasa] = useState(false);
  const [mostrarSoporte, setMostrarSoporte]   = useState(false);
  // Contadores de no leídos por canal
  const [noLeidosViaje, setNoLeidosViaje]           = useState(0);
  const [noLeidosSoporte, setNoLeidosSoporte]       = useState(0);
  const noLeidosViajeRef    = useRef(0);
  const noLeidosSoporteRef  = useRef(0);
  // Alerta de mensaje nuevo
  const [alertaMensaje, setAlertaMensaje]           = useState<string | null>(null);
  const alertaTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Silencio por sector (refs para que los callbacks lean siempre el valor actual)
  const [silenciarChatViaje, setSilenciarChatViaje]           = useState(false);
  const [silenciarSoporteChofer, setSilenciarSoporteChofer]   = useState(false);
  const silenciarChatViajeRef     = useRef(false);
  const silenciarSoporteChoferRef = useRef(false);
  // Refs para saber si el panel ya está abierto (para no incrementar si ya lo ven)
  const mostrarChatRef    = useRef(false);
  const mostrarSoporteRef = useRef(false);
  const [mostrarNavSel, setMostrarNavSel]     = useState(false);
  const [destNavPendiente, setDestNavPendiente] = useState<string | null>(null);
  const [navegadorPreferido, setNavegadorPreferido] = useState<string | null>(null);

  // Modal evidencia de carga
  const [modalCarga, setModalCarga]               = useState(false);
  const [cargaEntrego, setCargaEntrego]           = useState("");
  const [cargaTipoCarga, setCargaTipoCarga]       = useState("");
  const [cargaObsv, setCargaObsv]                 = useState("");
  const [cargaFoto, setCargaFoto]                 = useState<File | null>(null);
  const [cargaSubiendo, setCargaSubiendo]         = useState(false);

  // Modal evidencia de descarga (entrega)
  const [modalEntrega, setModalEntrega]           = useState(false);
  const [entregaReceptor, setEntregaReceptor]     = useState("");
  const [entregaTipoCarga, setEntregaTipoCarga]   = useState("");
  const [entregaObservacion, setEntregaObservacion] = useState("");
  const [entregaFoto, setEntregaFoto]             = useState<File | null>(null);
  const [entregaSubiendo, setEntregaSubiendo]     = useState(false);

  const viajeTerminado       = useRef(false);
  const usuarioRef           = useRef<any>(null);
  const festejoSonadoRef     = useRef(false);
  const finalizadoAudioRef   = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const u = localStorage.getItem("usuario");
    if (u) usuarioRef.current = JSON.parse(u);
  }, []);

  // Sincronizar refs de silencio y paneles abiertos con sus estados
  useEffect(() => { silenciarChatViajeRef.current     = silenciarChatViaje; },     [silenciarChatViaje]);
  useEffect(() => { silenciarSoporteChoferRef.current = silenciarSoporteChofer; }, [silenciarSoporteChofer]);
  useEffect(() => { mostrarChatRef.current    = mostrarChat; },    [mostrarChat]);
  useEffect(() => { mostrarSoporteRef.current = mostrarSoporte; }, [mostrarSoporte]);
  useEffect(() => { noLeidosViajeRef.current   = noLeidosViaje; },   [noLeidosViaje]);
  useEffect(() => { noLeidosSoporteRef.current = noLeidosSoporte; }, [noLeidosSoporte]);

  useEffect(() => {
    finalizadoAudioRef.current = new Audio("/sounds/alerta-viaje.mp3?v=final");
    finalizadoAudioRef.current.preload = "auto";
    finalizadoAudioRef.current.volume = 1;
    finalizadoAudioRef.current.loop = false;
    return () => {
      finalizadoAudioRef.current?.pause();
      finalizadoAudioRef.current = null;
    };
  }, []);

  // ─── Battery ─────────────────────────────────────────────────────────────
  useEffect(() => {
    const init = async () => {
      try {
        if (!("getBattery" in navigator)) { setBateriaDisponible(false); return; }
        const bat = await (navigator as any).getBattery();
        setBateriaDisponible(true);
        setBateriaNivel(Math.round(bat.level * 100));
        setBateriaCargando(bat.charging);
        bat.addEventListener("levelchange",    () => setBateriaNivel(Math.round(bat.level * 100)));
        bat.addEventListener("chargingchange", () => setBateriaCargando(bat.charging));
      } catch { setBateriaDisponible(false); }
    };
    init();
  }, []);

  useEffect(() => {
    if (!bateriaDisponible || bateriaNivel === null || !usuarioRef.current?.id) return;
    void actualizarEstadoChofer(usuarioRef.current.id, { bateria_nivel: bateriaNivel, bateria_cargando: bateriaCargando, senal: true });
  }, [bateriaNivel, bateriaCargando, bateriaDisponible]);

  // ─── Parada activa ────────────────────────────────────────────────────────
  const paradaActiva = useMemo(() => {
    if (paradas.length > 0) {
      const p = paradas[paradaActivaIndex];
      if (!p) return null;
      return { tipo: p.tipo === "retiro" ? "RETIRO" : "ENTREGA", direccion: p.direccion };
    }
    if (!viaje) return null;
    if (["Chofer asignado","En camino"].includes(viaje.estado))  return { tipo: "RETIRO",  direccion: viaje.origen  };
    if (["Carga retirada","En ruta"].includes(viaje.estado))     return { tipo: "ENTREGA", direccion: viaje.destino };
    return null;
  }, [paradas, paradaActivaIndex, viaje?.estado, viaje?.origen, viaje?.destino]);

  // ─── destinoRuta para MapaTILA ────────────────────────────────────────────
  const destinoRuta = useMemo((): string | null => {
    if (!viaje) return null;
    const estado = viaje.estado || "Chofer asignado";
    if (["Chofer asignado","En camino"].includes(estado)) {
      return paradas.length > 0
        ? (paradas.find(p => p.tipo === "retiro")?.direccion ?? viaje.origen)
        : viaje.origen;
    }
    if (["Carga retirada","En ruta"].includes(estado)) {
      if (paradas.length > 0 && paradaActivaIndex < paradas.length) return paradas[paradaActivaIndex].direccion;
      return viaje.destino;
    }
    if (estado === "Descarga completada") return viaje.destino;
    return null;
  }, [viaje?.estado, viaje?.origen, viaje?.destino, paradas, paradaActivaIndex]);

  // Para viajes con filas reales en paradas_viaje, se usan tal cual. Para viajes legados
  // sin esas filas (sólo viaje.origen/viaje.destino), se sintetiza un retiro+entrega con el
  // mismo criterio de estado, para que MapaTILA siempre reciba una ruta continua de al menos
  // 2 puntos (chofer → retiro → destino) en vez de un solo tramo suelto a la vez.
  const paradasParaMapa: ParadaMapa[] = useMemo(() => {
    if (paradas.length > 0) {
      return paradas.map((p, i) => ({
        direccion: p.direccion,
        tipo:      p.tipo as "retiro" | "entrega" | "parada",
        estado:    i < paradaActivaIndex ? "completada" : i === paradaActivaIndex ? "en_curso" : "pendiente",
      }));
    }
    const origenViaje  = viaje?.origen;
    const destinoViaje = viaje?.destino;
    const estado       = viaje?.estado || "Chofer asignado";
    if (!origenViaje || !destinoViaje) return [];
    const retiroCompletado  = ["Carga retirada", "En ruta", "Descarga completada", "Viaje finalizado"].includes(estado);
    const entregaCompletada = ["Descarga completada", "Viaje finalizado"].includes(estado);
    return [
      { direccion: origenViaje,  tipo: "retiro"  as const, estado: (retiroCompletado ? "completada" : "en_curso") as "completada" | "en_curso" },
      { direccion: destinoViaje, tipo: "entrega" as const, estado: (entregaCompletada ? "completada" : retiroCompletado ? "en_curso" : "pendiente") as "completada" | "en_curso" | "pendiente" },
    ];
  }, [paradas, paradaActivaIndex, viaje?.estado, viaje?.origen, viaje?.destino]);

  const todasParadasCompletadas = useMemo(() => paradas.length > 0 && paradaActivaIndex >= paradas.length, [paradas, paradaActivaIndex]);

  // ─── Botón activo ─────────────────────────────────────────────────────────
  const botonActivo = useMemo(() => {
    if (!viaje?.estado || viaje.estado === "Chofer asignado") return ESTADOS_ORDEN[0];
    const idx = ESTADOS_ORDEN.findIndex(e => e.nombre === viaje.estado);
    if (idx >= 0 && idx < ESTADOS_ORDEN.length - 1) return ESTADOS_ORDEN[idx + 1];
    if (idx === ESTADOS_ORDEN.length - 1) return ESTADOS_ORDEN[idx];
    return ESTADOS_ORDEN[0];
  }, [viaje?.estado]);

  const bloqueadoPorParadas = botonActivo?.nombre === "Viaje finalizado" && paradas.length > 0 && !todasParadasCompletadas;

  // ─── Recorrido restante (planilla 📋) ─────────────────────────────────────
  // Se calcula SÓLO mientras la planilla está abierta: al abrirla y cada 2,5 min. El
  // endpoint arma GPS actual → paradas pendientes → destino final y reutiliza la caché de
  // Directions del servidor. Sin GPS fresco o si falla el cálculo NO se muestra ningún
  // número (nunca km_estimados como si fuera el recorrido real). No toca MapaTILA.
  const [recorrido, setRecorrido] = useState<EstadoRecorrido>({ estado: "calculando" });
  const ultimoGpsFrescoRef = useRef(ultimoGpsFresco);
  useEffect(() => { ultimoGpsFrescoRef.current = ultimoGpsFresco; }, [ultimoGpsFresco]);
  // Vuelta a Casa sólo LEE el último GPS fresco (no lo modifica ni pide GPS por su cuenta).
  const obtenerGpsVueltaCasa = useCallback(() => ultimoGpsFrescoRef.current, []);
  // Id del último pedido: descarta respuestas viejas (planilla cerrada o pedido superado).
  const recorridoReqRef = useRef(0);
  // Cambia cuando se completa una parada o cambia el estado → recálculo con las pendientes.
  const recorridoClaveParadas = `${paradas.map(p => `${p.id}:${p.estado}`).join(",")}|${viaje?.estado ?? ""}`;

  const calcularRecorrido = useCallback(async () => {
    const miReq = ++recorridoReqRef.current;
    const gps = ultimoGpsFrescoRef.current;
    const uid = usuarioRef.current?.id;
    if (!viaje?.id) return;
    if (!gps || !uid) { setRecorrido({ estado: "sin_gps" }); return; }
    setRecorrido(prev => (prev.estado === "ok" ? prev : { estado: "calculando" }));
    try {
      const res = await fetch("/api/chofer/recorrido-viaje", {
        method:  "POST",
        headers: { "Content-Type": "application/json", "x-user-id": String(uid) },
        body:    JSON.stringify({ carga_id: viaje.id, lat: gps.lat, lng: gps.lng }),
      });
      const json = await res.json().catch(() => null);
      if (miReq !== recorridoReqRef.current) return;
      if (!res.ok || !json?.ok) { setRecorrido({ estado: json?.codigo === "sin_gps" ? "sin_gps" : "error" }); return; }
      setRecorrido({ estado: "ok", datos: json });
    } catch {
      if (miReq === recorridoReqRef.current) setRecorrido({ estado: "error" });
    }
  }, [viaje?.id]);

  useEffect(() => {
    if (!mostrarDetalles) { recorridoReqRef.current++; return; } // cerrada: sin requests, y se ignora lo que esté en vuelo
    void calcularRecorrido();
    const t = setInterval(() => { void calcularRecorrido(); }, REFRESCO_RECORRIDO_MS);
    return () => clearInterval(t);
  }, [mostrarDetalles, calcularRecorrido, recorridoClaveParadas, gpsFrescoDisponible]);

  const instruccion = useMemo(() => getInstruccion(viaje?.estado || "", paradas, paradaActivaIndex), [viaje?.estado, paradas, paradaActivaIndex]);

  // ─── Polling: detectar si el cliente canceló el viaje ────────────────────
  useEffect(() => {
    const viajeId = localStorage.getItem("viajeActivoId");
    if (!viajeId) return;
    const poll = setInterval(async () => {
      const uid = usuarioRef.current?.id;
      if (!uid) return;
      const res = await fetch(`/api/cargas/activa?carga_id=${viajeId}`, {
        headers: { "x-user-id": String(uid) },
      });
      if (!res.ok) return;
      const { carga } = await res.json();
      if (!carga) return;
      if (carga.estado === "Cancelado por cliente") {
        clearInterval(poll);
        // Intentar reproducir alerta (no bloquea si el navegador lo impide)
        try {
          const snd = new Audio("/sounds/alerta-viaje.mp3");
          snd.volume = 1;
          snd.loop = false;
          snd.play().catch(() => {});
          setTimeout(() => { snd.pause(); snd.currentTime = 0; }, 7100);
        } catch { /* silencioso */ }
        setViajeCanceladoPorCliente(true);
      }
    }, 5000);
    return () => clearInterval(poll);
  }, [router]);

  // ─── Realtime ─────────────────────────────────────────────────────────────
  useEffect(() => {
    const viajeId = localStorage.getItem("viajeActivoId");
    if (!viajeId) return;
    const canal = supabase.channel(`viaje-activo-rt-${viajeId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "cargas", filter: `id=eq.${viajeId}` },
        (payload) => {
          const nuevo = payload.new as Record<string, unknown>;
          if (!nuevo || Object.keys(nuevo).length === 0) return;
          setViaje((prev: any) => {
            if (!prev) return nuevo;
            // El PATCH de GPS ya se aplicó de forma optimista en el efecto de watchPosition;
            // si el realtime sólo trae ese mismo eco, evitamos un re-render redundante
            // (cada tick de GPS generaba hasta 2 renders del mapa por esta duplicación).
            const soloEcoGps =
              prev.lat === nuevo.lat &&
              prev.lng === nuevo.lng &&
              prev.velocidad === nuevo.velocidad &&
              prev.estado === nuevo.estado &&
              prev.pago_estado === nuevo.pago_estado;
            return soloEcoGps ? prev : nuevo;
          });
        })
      .on("postgres_changes", { event: "*", schema: "public", table: "paradas_viaje", filter: `carga_id=eq.${viajeId}` },
        () => {
          supabase.from("paradas_viaje").select("*").eq("carga_id", Number(viajeId)).order("orden", { ascending: true })
            .then(({ data }) => {
              if (data?.length) {
                setParadas(data);
                const i = data.findIndex(p => p.estado !== "completada");
                setParadaActivaIndex(i === -1 ? data.length : i);
              }
            });
        })
      .subscribe();
    return () => { supabase.removeChannel(canal); };
  }, []);

  // ─── Listener externo de mensajes (independiente del panel de chat) ────────
  useEffect(() => {
    const viajeId = localStorage.getItem("viajeActivoId");
    if (!viajeId) return;

    // Carga inicial de no leídos
    const cargarNoLeidos = async () => {
      const uid = usuarioRef.current?.id;
      if (!uid) return;
      const headers = { "x-user-id": uid };
      const [resViaje, resSoporte] = await Promise.all([
        fetch(`/api/chat/no-leidos?viaje_id=${viajeId}&tipo_chat=viaje`,          { headers }).then(r => r.ok ? r.json() : { count: 0 }),
        fetch(`/api/chat/no-leidos?viaje_id=${viajeId}&tipo_chat=soporte_chofer`, { headers }).then(r => r.ok ? r.json() : { count: 0 }),
      ]);
      setNoLeidosViaje(resViaje.count   ?? 0);
      setNoLeidosSoporte(resSoporte.count ?? 0);
    };
    // Pequeño delay para que usuarioRef esté cargado
    const t = setTimeout(cargarNoLeidos, 500);

    const dispararAlerta = (texto: string) => {
      if (alertaTimerRef.current) clearTimeout(alertaTimerRef.current);
      setAlertaMensaje(texto);
      alertaTimerRef.current = setTimeout(() => setAlertaMensaje(null), 4000);
    };

    // Con RLS ON payload.new llega vacío → usamos el evento como trigger y pedimos la API
    const actualizarNoLeidos = async () => {
      const uid = usuarioRef.current?.id;
      if (!uid) return;
      const headers = { "x-user-id": uid };
      const [resViaje, resSoporte] = await Promise.all([
        fetch(`/api/chat/no-leidos?viaje_id=${viajeId}&tipo_chat=viaje`,          { headers }).then(r => r.ok ? r.json() : { count: 0 }),
        fetch(`/api/chat/no-leidos?viaje_id=${viajeId}&tipo_chat=soporte_chofer`, { headers }).then(r => r.ok ? r.json() : { count: 0 }),
      ]);
      const nuevoViaje   = resViaje.count   ?? 0;
      const nuevoSoporte = resSoporte.count ?? 0;

      if (nuevoViaje > noLeidosViajeRef.current) {
        if (!mostrarChatRef.current) dispararAlerta("📦 Cliente · Nuevo mensaje");
        if (!silenciarChatViajeRef.current) playChatSound();
      }
      if (nuevoSoporte > noLeidosSoporteRef.current) {
        if (!mostrarSoporteRef.current) dispararAlerta("🛟 Soporte TILA · Nuevo mensaje");
        if (!silenciarSoporteChoferRef.current) playChatSound();
      }

      setNoLeidosViaje(nuevoViaje);
      setNoLeidosSoporte(nuevoSoporte);
    };

    const canalMensajes = supabase
      .channel(`viaje-activo-chat-${viajeId}`)
      .on("postgres_changes",
        { event: "INSERT", schema: "public", table: "mensajes_viaje", filter: `viaje_id=eq.${viajeId}` },
        (_payload) => {
          console.log("CHAT ALERT trigger (RLS-safe)");
          actualizarNoLeidos();
        })
      .subscribe((status) => {
        console.log("CHAT ALERT realtime status", status);
      });

    // Polling fallback por si Realtime no dispara con RLS sin SELECT policy
    const polling = setInterval(() => actualizarNoLeidos(), 4000);

    return () => {
      clearTimeout(t);
      clearInterval(polling);
      supabase.removeChannel(canalMensajes);
      if (alertaTimerRef.current) clearTimeout(alertaTimerRef.current);
    };
  }, []);

  useEffect(() => { cargarViajeActivo(); }, []);

  // ─── Retomar viaje: reabrir el selector de navegación ────────────────────
  // Un viaje sólo puede llegar a "En camino"/"Carga retirada"/"En ruta" mediante
  // actualizarEstado(), que corre dentro de una sesión de /viaje-activo ya montada.
  // Si al MONTAR la página (cargarViajeActivo recién terminó) el viaje YA está en
  // alguno de esos estados, esto sólo puede significar que la sesión anterior se
  // perdió (cerró la app, se quedó sin conexión, reinició el teléfono, volvió a
  // loguearse) y ésta es una recuperación. En ese caso mostramos el selector con
  // las tres opciones — nunca abrimos Google Maps/Waze automáticamente. Se dispara
  // una única vez por montaje (selectorResumeAbiertoRef), no en cada actualización
  // posterior de destinoRuta (p. ej. al completar una parada).
  const selectorResumeAbiertoRef = useRef(false);
  useEffect(() => {
    if (cargando || selectorResumeAbiertoRef.current) return;
    if (!viaje?.estado) return;
    const viajeEnCurso = ["En camino", "Carga retirada", "En ruta"].includes(viaje.estado);
    if (!viajeEnCurso) return;
    selectorResumeAbiertoRef.current = true;
    const destino = destinoRuta ?? viaje.destino;
    if (destino) {
      setDestNavPendiente(destino);
      setMostrarNavSel(true);
    }
  }, [cargando, viaje?.estado, viaje?.destino, destinoRuta]);

  // ─── GPS: refs espejo de batería ────────────────────────────────────────────
  // El efecto de GPS ya NO depende de bateriaNivel/bateriaCargando (ver por qué en el
  // comentario del efecto principal, más abajo) — estos refs le dan al callback de
  // watchPosition acceso al valor MÁS RECIENTE sin necesitar esa dependencia.
  const bateriaNivelRef    = useRef<number | null>(null);
  const bateriaCargandoRef = useRef<boolean | null>(null);
  useEffect(() => { bateriaNivelRef.current = bateriaNivel; }, [bateriaNivel]);
  useEffect(() => { bateriaCargandoRef.current = bateriaCargando; }, [bateriaCargando]);

  // ─── GPS ──────────────────────────────────────────────────────────────────
  // watchIdRef: el watcher activo (nunca más de uno — iniciarWatch() siempre limpia el
  // anterior antes de crear uno nuevo). intentoRef: sólo para numerar logs.
  // ultimoFixTsRef: cuándo llegó el último fix real, lo usa el watchdog. reintentoRef/
  // watchdogRef: timers pendientes, para poder cancelarlos (evita que sobrevivan al
  // cleanup o se superpongan entre sí). desmontadoRef: true desde que el efecto se
  // desmonta (cambia viaje.id o se desmonta el componente) — cualquier timer que
  // dispare después no debe poder armar un watcher nuevo.
  const watchIdRef          = useRef<number | null>(null);
  const intentoWatchRef     = useRef(0);
  const ultimoFixTsRef      = useRef<number | null>(null);
  const reintentoTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const watchdogTimeoutRef  = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gpsDesmontadoRef    = useRef(false);

  useEffect(() => {
    if (!viaje?.id) return;
    if (!navigator.geolocation) { setGpsEstado("Sin GPS"); return; }
    const viajeId = viaje.id;
    gpsDesmontadoRef.current = false;
    intentoWatchRef.current = 0;

    // Limpia el watcher activo (si hay) y cualquier timer de reintento/watchdog
    // pendiente — se llama SIEMPRE antes de crear uno nuevo (arranque, reintento por
    // timeout, o restart del watchdog), así nunca coexisten dos watchers ni un timer
    // "viejo" con el watcher nuevo que lo reemplazó.
    const limpiarWatcherActual = () => {
      if (watchIdRef.current !== null) {
        const idPrevio = watchIdRef.current;
        navigator.geolocation.clearWatch(idPrevio);
        watchIdRef.current = null;
        diagLog(`[TILA_NAV_DIAG] viaje-activo WATCH_POSITION_CLEANUP watchId=${idPrevio} t=${Math.round(performance.now())}`);
      }
      if (reintentoTimeoutRef.current !== null) {
        clearTimeout(reintentoTimeoutRef.current);
        reintentoTimeoutRef.current = null;
      }
      if (watchdogTimeoutRef.current !== null) {
        clearTimeout(watchdogTimeoutRef.current);
        watchdogTimeoutRef.current = null;
      }
    };

    // Arranca (o reinicia) la cuenta regresiva de 15s sin fix — se vuelve a llamar cada
    // vez que llega un fix real (lo reinicia) y cada vez que se arma un watcher nuevo.
    const armarWatchdog = () => {
      if (watchdogTimeoutRef.current !== null) clearTimeout(watchdogTimeoutRef.current);
      watchdogTimeoutRef.current = setTimeout(() => {
        watchdogTimeoutRef.current = null;
        if (gpsDesmontadoRef.current || viajeTerminado.current) return;
        diagLog(`[TILA_NAV_DIAG] viaje-activo WATCH_POSITION_WATCHDOG_RESTART sinFixDesdeMs=${GPS_WATCHDOG_SIN_FIX_MS} t=${Math.round(performance.now())}`);
        iniciarWatch();
      }, GPS_WATCHDOG_SIN_FIX_MS);
    };

    const iniciarWatch = () => {
      if (gpsDesmontadoRef.current || viajeTerminado.current) return;
      limpiarWatcherActual();
      intentoWatchRef.current += 1;
      const miIntento = intentoWatchRef.current;
      setGpsEstado("...");
      diagLog(`[TILA_NAV_DIAG] viaje-activo WATCH_POSITION_INICIADO intento=${miIntento} viajeId=${viajeId} t=${Math.round(performance.now())}`);

      const nuevoWatchId = navigator.geolocation.watchPosition(
        async (pos) => {
          // Se loguea ANTES que cualquier otra cosa (incluso antes del guard de
          // viajeTerminado) — así queda evidencia de que el callback de éxito de
          // watchPosition realmente se ejecutó, sin importar qué pase después.
          diagLog(
            `[TILA_NAV_DIAG] viaje-activo WATCH_POSITION_FIX_RECIBIDO `
            + `latLngEnviadaAMapa=${pos.coords.latitude.toFixed(6)},${pos.coords.longitude.toFixed(6)} `
            + `viajeTerminado=${viajeTerminado.current} t=${Math.round(performance.now())}`
          );
          ultimoFixTsRef.current = Date.now();
          armarWatchdog(); // se reinicia con cada fix real — ver comentario en armarWatchdog
          if (viajeTerminado.current) return;
          const lat = pos.coords.latitude, lng = pos.coords.longitude;
          const vel = pos.coords.speed ? Math.round(pos.coords.speed * 3.6) : 0;
          // heading viene null cuando el GPS no puede inferir dirección (vehículo
          // detenido, primera lectura, señal débil) — sólo se actualiza el estado con
          // valores válidos, así se conserva el último rumbo conocido en vez de
          // pasarle null a MapaTILA (que "resetearía" la orientación de la cámara).
          const rumbo = pos.coords.heading;
          if (rumbo !== null && !Number.isNaN(rumbo)) {
            setHeadingChofer(rumbo);
          }
          const now = new Date().toISOString();
          setGpsEstado("🟢"); setVelocidadGps(vel);
          setUltimaSenal(new Date(now).toLocaleTimeString("es-AR", { hour:"2-digit", minute:"2-digit" }));
          setViaje((prev: any) => prev ? { ...prev, lat, lng, velocidad: vel, gps_actualizado: now } : prev);

          // GPS fresco de ESTA sesión (ver comentario junto a gpsFrescoDisponible más
          // arriba) — es lo único que se le pasa a MapaTILA como posición de navegación.
          if (Number.isFinite(lat) && Number.isFinite(lng)) {
            const esPrimero = !gpsFrescoRecibidoRef.current;
            gpsFrescoRecibidoRef.current = true;
            setUltimoGpsFresco({ lat, lng });
            setAccuracyGpsFresco(Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null);
            timestampGpsFrescoRef.current = pos.timestamp;
            if (esPrimero) setGpsFrescoDisponible(true);
            diagLog(
              `[TILA_NAV_DIAG] viaje-activo GPS_FRESCO_RECIBIDO primero=${esPrimero} `
              + `accuracy=${Number.isFinite(pos.coords.accuracy) ? Math.round(pos.coords.accuracy) + "m" : "n/a"} `
              + `timestamp=${pos.timestamp} `
              + `latLngPersistida=${viaje?.lat ?? "n/a"},${viaje?.lng ?? "n/a"} `
              + `latLngEnviadaAMapa=${lat.toFixed(6)},${lng.toFixed(6)}`
            );
          }
          if (usuarioRef.current?.id) {
            fetch("/api/cargas/gps", {
              method:  "PATCH",
              headers: { "Content-Type": "application/json", "x-user-id": usuarioRef.current.id },
              body:    JSON.stringify({ carga_id: viajeId, lat, lng, velocidad: vel }),
            }).catch((err) => console.error("[gps] error:", err));
          }
          if (usuarioRef.current?.id) {
            await actualizarEstadoChofer(usuarioRef.current.id, {
              senal: true,
              bateria_nivel: bateriaNivelRef.current,
              bateria_cargando: bateriaCargandoRef.current,
            });
          }
        },
        (err) => {
          setGpsEstado(err.code === 1 ? "🔴 Denegado" : "🔴 Error");
          diagLog(`[TILA_NAV_DIAG] viaje-activo WATCH_POSITION_ERROR code=${err.code} message=${err.message} intento=${miIntento} t=${Math.round(performance.now())}`);
          // Timeout (code 3): el watcher actual quedó sin resolver — se limpia y se
          // reintenta solo, con un pequeño backoff (no instantáneo, para no loopear
          // agresivamente si el GPS sigue sin responder). code 1 (permiso denegado) y
          // code 2 (posición no disponible) NO reintentan automáticamente: reintentar
          // un permiso denegado no lo va a resolver solo.
          if (err.code === 3 && !gpsDesmontadoRef.current && !viajeTerminado.current) {
            diagLog(`[TILA_NAV_DIAG] viaje-activo WATCH_POSITION_REINTENTO_PROGRAMADO backoffMs=${GPS_REINTENTO_BACKOFF_MS} intento=${miIntento} t=${Math.round(performance.now())}`);
            if (reintentoTimeoutRef.current !== null) clearTimeout(reintentoTimeoutRef.current);
            reintentoTimeoutRef.current = setTimeout(() => {
              reintentoTimeoutRef.current = null;
              if (gpsDesmontadoRef.current || viajeTerminado.current) return;
              iniciarWatch();
            }, GPS_REINTENTO_BACKOFF_MS);
          }
        },
        { enableHighAccuracy: true, maximumAge: GPS_MAXIMUM_AGE_ARRANQUE_MS, timeout: 10000 }
      );
      watchIdRef.current = nuevoWatchId;
      diagLog(`[TILA_NAV_DIAG] viaje-activo WATCH_POSITION_ACTIVO watchId=${nuevoWatchId} intento=${miIntento} t=${Math.round(performance.now())}`);
      armarWatchdog();
    };

    iniciarWatch();

    return () => {
      gpsDesmontadoRef.current = true;
      limpiarWatcherActual();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viaje?.id]);

  const cargarViajeActivo = async () => {
    const viajeId = localStorage.getItem("viajeActivoId");
    if (!viajeId) { router.replace("/panel-chofer"); return; }
    const u2 = localStorage.getItem("usuario");
    const userId = u2 ? JSON.parse(u2).id : null;
    if (!userId) { router.replace("/panel-chofer"); return; }
    const res = await fetch(`/api/cargas/activa?carga_id=${viajeId}`, {
      headers: { "x-user-id": String(userId) },
    });
    if (!res.ok) {
      alert("Error al cargar viaje");
      return;
    }
    const { carga } = await res.json();
    setViaje(carga);
    const { data: dp } = await supabase.from("paradas_viaje").select("*").eq("carga_id", Number(viajeId)).order("orden", { ascending: true });
    if (dp?.length) {
      setParadas(dp);
      const i = dp.findIndex(p => p.estado !== "completada");
      setParadaActivaIndex(i === -1 ? dp.length : i);
    }
    const u = localStorage.getItem("usuario");
    if (u) {
      const usuario = JSON.parse(u);
      const { data: perfil } = await supabase.from("usuarios").select("navegador_preferido").eq("id", usuario.id).single();
      if (perfil?.navegador_preferido) setNavegadorPreferido(perfil.navegador_preferido);
    }
    setCargando(false);
  };

  const confirmarParadaCompletada = async () => {
    if (confirmandoParada || paradaActivaIndex >= paradas.length) return;
    const p = paradas[paradaActivaIndex];
    if (!p?.id) return;
    setConfirmandoParada(true);
    const { error } = await supabase.from("paradas_viaje").update({ estado: "completada", completada_at: new Date().toISOString() }).eq("id", p.id);
    if (error) { alert("Error: " + error.message); setConfirmandoParada(false); return; }
    const nuevas = [...paradas];
    nuevas[paradaActivaIndex] = { ...p, estado: "completada", completada_at: new Date().toISOString() };
    setParadas(nuevas);
    const nuevoIndice = paradaActivaIndex + 1;
    setParadaActivaIndex(nuevoIndice);
    setConfirmandoParada(false);
    // No se reabre el selector de navegación acá: si el chofer ya eligió una app,
    // sigue en la misma. Mapa TILA recalcula solo hacia el próximo punto pendiente.
    // Si el chofer quiere cambiar de navegación, usa el botón "Cambiar navegación".
  };

  const acreditarBilletera = async (data: any) => {
    const viajeId = data?.id;
    if (!viajeId) return;
    const usuarioGuardado = localStorage.getItem("usuario");
    if (!usuarioGuardado) return;
    const { id: userId } = JSON.parse(usuarioGuardado);
    try {
      const res = await fetch("/api/chofer/billetera/acreditar", {
        method: "POST",
        headers: { "x-user-id": userId, "Content-Type": "application/json" },
        body: JSON.stringify({ viaje_id: viajeId }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        console.error("[acreditarBilletera] error API:", res.status, err);
      }
    } catch (err) {
      console.error("[acreditarBilletera] error de red:", err);
    }
    // Los errores NO bloquean el cierre del viaje ni el redirect
  };

  // ─── Navegación externa ───────────────────────────────────────────────────
  // Fallback web — SÓLO si la app nativa correspondiente no está instalada. Google Maps
  // usa acá la URL de "vista previa" (?api=1...) a propósito: es la única opción posible
  // sin la app nativa, y de todos modos abre en el navegador, no en Maps.
  const buildNavUrl = (navId: string, dest: string): string => {
    const enc = encodeURIComponent(dest + ", Argentina");
    if (navId === "waze") return `https://waze.com/ul?q=${enc}&navigate=yes`;
    return `https://www.google.com/maps/dir/?api=1&destination=${enc}&travelmode=driving`;
  };

  const buildWazeAppUrl = (dest: string): string => {
    const enc = encodeURIComponent(dest + ", Argentina");
    return `waze://?q=${enc}&navigate=yes`;
  };

  // Intent/esquema nativo Android — arranca navegación turn-by-turn directamente en
  // Google Maps, sin pasar por la vista previa que obliga a tocar "Iniciar".
  const buildGoogleNavAppUrl = (dest: string): string => {
    const enc = encodeURIComponent(dest + ", Argentina");
    return `google.navigation:q=${enc}&mode=d`;
  };

  const abrirNavegador = async (navId: string, dest: string) => {
    const url = buildNavUrl(navId, dest);
    try {
      const { Capacitor } = await import("@capacitor/core");
      if (Capacitor.isNativePlatform()) {
        if (navId === "waze") {
          const { AppLauncher } = await import("@capacitor/app-launcher");
          const wazeUrl = buildWazeAppUrl(dest);
          const { value: instalada } = await AppLauncher.canOpenUrl({ url: wazeUrl });
          if (instalada) {
            await AppLauncher.openUrl({ url: wazeUrl });
          } else {
            const { Browser } = await import("@capacitor/browser");
            await Browser.open({ url });
          }
        } else if (navId === "google_maps") {
          const { AppLauncher } = await import("@capacitor/app-launcher");
          const googleNavUrl = buildGoogleNavAppUrl(dest);
          const { value: instalada } = await AppLauncher.canOpenUrl({ url: googleNavUrl });
          if (instalada) {
            await AppLauncher.openUrl({ url: googleNavUrl });
          } else {
            const { Browser } = await import("@capacitor/browser");
            await Browser.open({ url });
          }
        } else {
          const { Browser } = await import("@capacitor/browser");
          await Browser.open({ url });
        }
      } else {
        window.open(url, `_nav_${Date.now()}`);
      }
    } catch {
      window.open(url, `_nav_${Date.now()}`);
    }

    // Navegador externo pasa a ser la única autoridad de navegación — TILA deja de
    // actuar como navegador turn-by-turn (voz, recálculo, maniobras) de inmediato, sin
    // esperar a que MapaTILA vuelva a renderizar. El tracking GPS/estado del viaje
    // sigue funcionando igual: eso no depende de navegadorActivo.
    const nuevoNavegador: "waze" | "google" = navId === "waze" ? "waze" : "google";
    const navegadorAnterior = navegadorActivo;
    setNavegadorActivo(nuevoNavegador);
    diagLog(`[TILA_NAV_DIAG] NAVEGADOR_ACTIVO_CAMBIO anterior=${navegadorAnterior} nuevo=${nuevoNavegador} t=${Math.round(performance.now())}`);
    diagLog(`[TILA_NAV_DIAG] TILA_NAV_SUSPENDIDA_POR_EXTERNO navegador=${nuevoNavegador} t=${Math.round(performance.now())}`);
    detenerVoz();
    diagLog(`[TILA_NAV_DIAG] TILA_VOZ_DETENIDA_POR_EXTERNO navegador=${nuevoNavegador} t=${Math.round(performance.now())}`);

    setMostrarNavSel(false);
    setDestNavPendiente(null);
  };

  // Siempre muestra el selector — nunca abre una app externa sin elección expresa
  // del chofer. navegadorPreferido sólo se usa para destacar visualmente la opción
  // habitual dentro del selector (ver modal), nunca para saltearlo.
  const iniciarNavegacion = (dest: string) => {
    setDestNavPendiente(dest);
    setMostrarNavSel(true);
  };

  // Vía explícita del chofer para volver a navegadorActivo='tila' desde el selector —
  // ver volverATila para la lógica compartida con el regreso automático por foreground.
  const elegirMapaTila = () => {
    volverATila("boton");
    setMostrarNavSel(false);
    setDestNavPendiente(null);
  };

  // ─── Actualizar estado + navegación automática ────────────────────────────
  // skipEvidencia=true cuando el modal ya registró la evidencia manualmente
  const actualizarEstado = async (nuevoEstado: string, skipEvidencia = false) => {
    if (!viaje?.id) return;
    if (bloqueadoPorParadas) { alert("Completá todas las paradas antes de finalizar"); return; }

    if (nuevoEstado === "Viaje finalizado") viajeTerminado.current = true;
    const uid = usuarioRef.current?.id;
    if (!uid) { alert("Error al actualizar estado"); return; }
    const res = await fetch("/api/cargas/estado", {
      method:  "PATCH",
      headers: { "Content-Type": "application/json", "x-user-id": uid },
      body:    JSON.stringify({ carga_id: viaje.id, nuevo_estado: nuevoEstado }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      alert(err?.error ?? "Error al actualizar estado");
      viajeTerminado.current = false;
      return;
    }
    const { carga: data } = await res.json();
    setViaje(data);

    // "Llegaste al destino" — arribo al punto final de entrega.
    if (nuevoEstado === "Descarga completada" && vozActiva) {
      hablar("Llegaste al destino.");
    }

    // ── Evidencia automática — se omite si el modal ya la registró ───────────
    if (!skipEvidencia) {
      const evento = estadoAEvento(nuevoEstado);
      if (evento) {
        registrarEvidenciaApi(viaje.id, evento, {
          estadoViaje: nuevoEstado,
          lat:         viaje.lat ?? null,
          lng:         viaje.lng ?? null,
        }, usuarioRef.current?.id);
      }
    }

    // Navegación automática en transiciones que abren mapa
    if (nuevoEstado === "En camino") {
      const dest = paradas.find(p => p.tipo === "retiro")?.direccion ?? viaje.origen;
      iniciarNavegacion(dest);
    }
    if (nuevoEstado === "En ruta") {
      const dest = paradas.length > 0
        ? (paradas.find((p, i) => i >= paradaActivaIndex && p.tipo !== "retiro")?.direccion ?? viaje.destino)
        : viaje.destino;
      iniciarNavegacion(dest);
    }

    if (nuevoEstado === "Viaje finalizado") {
      await acreditarBilletera(data);
      localStorage.removeItem("viajeActivoId");
      setFestejo(true);
      setTimeout(() => router.push("/panel-chofer"), 5000);
    }
  };

  // ─── Helper: subir foto a storage ────────────────────────────────────────
  const subirFotoEvidencia = async (file: File, prefijo: string): Promise<string | undefined> => {
    try {
      const ext  = file.name.split(".").pop() || "jpg";
      // Subida FIRMADA: el servidor verifica (sesión firmada) que sea el chofer de ESTA carga y fija la ruta
      // evidencias/{carga}/…; sin token nadie sube al bucket (privado). Si falla, la evidencia se registra sin foto.
      const res = await fetch("/api/cargas/evidencia/subida", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ carga_id: viaje.id, prefijo, ext }),
      });
      const subida = await res.json().catch(() => null);
      if (!res.ok || !subida?.token) {
        if (res.status === 401) avisarSesionVencida();
        console.warn("[EVIDENCIA] No se pudo preparar la subida:", res.status, subida?.error);
        return undefined;
      }
      const { error: uploadErr } = await supabase.storage
        .from("documentacion-choferes")
        .uploadToSignedUrl(subida.ruta, subida.token, file);
      if (uploadErr) { console.warn("[EVIDENCIA] Error subiendo foto:", uploadErr.message); return undefined; }
      // Referencia (formato URL pública); el admin la ve con URL firmada.
      return subida.referencia as string;
    } catch (e: any) {
      console.warn("[EVIDENCIA] Excepción subiendo foto:", e?.message);
      return undefined;
    }
  };

  // ─── Confirmar carga (modal) ──────────────────────────────────────────────
  const confirmarCarga = async () => {
    setCargaSubiendo(true);
    const fotoUrl = cargaFoto ? await subirFotoEvidencia(cargaFoto, "carga") : undefined;

    await registrarEvidenciaApi(viaje.id, "carga_retirada", {
      estadoViaje:   "Carga retirada",
      lat:           viaje.lat ?? null,
      lng:           viaje.lng ?? null,
      tipoOperacion: "carga",
      tipoCarga:     cargaTipoCarga.trim() || undefined,
      entregaNombre: cargaEntrego.trim() || undefined,
      observacion:   cargaObsv.trim() || undefined,
      fotoUrl,
    }, usuarioRef.current?.id);

    setCargaSubiendo(false);
    setModalCarga(false);
    setCargaEntrego(""); setCargaTipoCarga(""); setCargaObsv(""); setCargaFoto(null);
    actualizarEstado("Carga retirada", true); // skip evidencia automática — ya registrada
  };

  // ─── Confirmar descarga (modal) ───────────────────────────────────────────
  const confirmarEntrega = async () => {
    setEntregaSubiendo(true);
    const fotoUrl = entregaFoto ? await subirFotoEvidencia(entregaFoto, "descarga") : undefined;

    await registrarEvidenciaApi(viaje.id, "descarga_completada", {
      estadoViaje:    "Descarga completada",
      lat:            viaje.lat ?? null,
      lng:            viaje.lng ?? null,
      tipoOperacion:  "descarga",
      tipoCarga:      entregaTipoCarga.trim() || undefined,
      recibioNombre:  entregaReceptor.trim() || undefined,
      observacion:    entregaObservacion.trim() || undefined,
      fotoUrl,
    }, usuarioRef.current?.id);

    setEntregaSubiendo(false);
    setModalEntrega(false);
    setEntregaReceptor(""); setEntregaTipoCarga(""); setEntregaObservacion(""); setEntregaFoto(null);
    actualizarEstado("Descarga completada", true); // skip evidencia automática — ya registrada
  };

  // Extraído para que el panel expandido y el minimizado usen exactamente la misma
  // lógica (mismo botón, en dos lugares) sin duplicar el cuerpo del onClick.
  const manejarClickBotonPrincipal = () => {
    if (!botonActivo) return;
    if (botonActivo.nombre === "Viaje finalizado") {
      console.log("FINALIZAR CLICK");
      const audio = finalizadoAudioRef.current;
      console.log("audioRef", audio);
      if (audio) {
        audio.pause();
        audio.currentTime = 0;
        audio.play()
          .then(() => { console.log("FINALIZADO PLAY OK"); })
          .catch((err) => { console.error("FINALIZADO PLAY ERROR", err); });
      }
    }
    // "Carga retirada" abre modal de evidencia de carga
    if (botonActivo.nombre === "Carga retirada") {
      setModalCarga(true);
      return;
    }
    // "Descarga completada" abre modal de evidencia de descarga
    if (botonActivo.nombre === "Descarga completada") {
      setModalEntrega(true);
      return;
    }
    actualizarEstado(botonActivo.nombre);
  };

  // ─── Guards ───────────────────────────────────────────────────────────────
  if (!autorizado) return <main className="min-h-screen bg-black flex items-center justify-center"><p className="text-yellow-400 font-black text-2xl animate-pulse">Cargando...</p></main>;
  if (cargando)    return <main className="min-h-screen bg-black flex items-center justify-center"><p className="text-yellow-400 font-black text-2xl animate-pulse">Cargando viaje...</p></main>;

  if (viajeCanceladoPorCliente) return (
    <main className="min-h-screen bg-black flex items-center justify-center p-6">
      <div className="relative bg-red-950 border-4 border-red-500 rounded-3xl p-8 text-center shadow-2xl max-w-sm w-full overflow-hidden animate-pulse">
        <div className="absolute inset-0 rounded-3xl ring-4 ring-red-500/30 animate-ping pointer-events-none" />
        <p className="text-5xl mb-4">🚫</p>
        <p className="text-red-400 font-black text-2xl mb-2 tracking-wide">VIAJE CANCELADO</p>
        <p className="text-red-300 font-black text-sm mb-1">El cliente canceló el viaje</p>
        <p className="text-zinc-400 text-xs mb-6">El viaje ya no está activo.</p>
        <button
          type="button"
          onClick={() => {
            localStorage.removeItem("viajeActivoId");
            router.push("/panel-chofer");
          }}
          className="w-full py-4 rounded-2xl font-black text-lg bg-red-600 hover:bg-red-500 text-white transition active:scale-95"
        >
          Volver al panel
        </button>
      </div>
    </main>
  );
  if (festejo)     return (
    <main className="min-h-screen bg-black flex items-center justify-center p-6">
      <div className="relative bg-green-950 border-4 border-green-400 rounded-3xl p-8 text-center shadow-2xl max-w-xl w-full overflow-hidden">
        {/* Decoración de fondo */}
        <div className="absolute inset-0 flex flex-wrap items-center justify-center pointer-events-none select-none opacity-10 text-6xl gap-2 p-4">
          {["💼","💰","🎉","🌟","💼","💰","🎉","🌟","💼","💰","🎉","🌟"].map((e, i) => <span key={i}>{e}</span>)}
        </div>
        {/* Contenido — orientado al chofer */}
        <div className="relative z-10">
          <div className="text-7xl mb-3 animate-bounce">💼</div>
          <h1 className="text-4xl md:text-5xl font-black text-white mb-2">🎉 VIAJE FINALIZADO 🎉</h1>
          <p className="text-2xl font-black text-yellow-400 mb-6">¡Felicitaciones!</p>
          <div className="bg-green-900 border border-green-500 rounded-2xl px-6 py-4 mb-4 inline-block">
            <p className="text-zinc-400 text-xs font-black mb-1">GANANCIA ACREDITADA</p>
            <p className="text-4xl font-black text-green-400">${Number(viaje?.pago_chofer || 0).toLocaleString()}</p>
          </div>
          <p className="text-zinc-300 text-lg font-bold mb-1">Excelente trabajo 🚛</p>
          <p className="text-zinc-500 text-sm">Volviendo al panel...</p>
        </div>
      </div>
    </main>
  );

  const colorEstadoBadge = (): string => {
    const c: Record<string,string> = {
      "Chofer asignado": "bg-green-600", "En camino": "bg-yellow-400 text-black",
      "Carga retirada": "bg-blue-600", "En ruta": "bg-purple-600",
      "Descarga completada": "bg-red-600", "Viaje finalizado": "bg-green-500",
    };
    return c[viaje.estado] || "bg-zinc-700";
  };

  return (
    <main className="fixed inset-0 bg-black overflow-hidden">
      <AvisoSesionVencida />

      {/* ─── TOAST MENSAJE NUEVO ─────────────────────────────────────────── */}
      <ChatToast texto={alertaMensaje} />

      {/* ─── MAPA ────────────────────────────────────────────────────────── */}
      <div className="absolute inset-0" style={{ height: "100dvh", width: "100vw" }}>
        <MapaTILA
          lat={gpsFrescoDisponible ? ultimoGpsFresco?.lat ?? null : null}
          lng={gpsFrescoDisponible ? ultimoGpsFresco?.lng ?? null : null}
          heading={headingChofer}
          accuracy={accuracyGpsFresco}
          origen={viaje.origen} destino={viaje.destino}
          paradaActivaDireccion={destinoRuta}
          paradas={paradasParaMapa.length > 0 ? paradasParaMapa : undefined}
          altura="100dvh"
          modoNavegacion={true}
          vozActiva={vozActiva}
          onToggleVoz={toggleVoz}
          onAnuncioVoz={onAnuncioVozTila}
          onDetenerVoz={onDetenerVozTila}
          panelTopPx={panelTopPx}
          navegacionTilaActiva={navegacionTilaActiva}
        />
        <HudChofer
          velocidadKmh={velocidadGps}
          bateriaNivel={bateriaNivel}
          bateriaDisponible={bateriaDisponible}
          bateriaCargando={bateriaCargando}
        />
      </div>

      {/* ─── HEADER FLOTANTE ─────────────────────────────────────────────── */}
      <div className="absolute top-0 left-0 right-0 z-20 p-3 pointer-events-none">
        <div className="bg-black/85 backdrop-blur-sm rounded-2xl px-3 py-2 flex items-center gap-2">
          <button
            type="button"
            className="pointer-events-auto text-yellow-400 font-black text-sm flex-shrink-0 px-1"
            onClick={() => router.push("/panel-chofer")}
          >
            ← Panel
          </button>
          <p className="text-yellow-400 font-black text-sm truncate flex-1">
            {viaje.origen} → {viaje.destino}
          </p>
          <span className={`text-xs font-black px-2 py-1 rounded-lg flex-shrink-0 ${colorEstadoBadge()}`}>
            {viaje.estado || "Asignado"}
          </span>
        </div>
      </div>

      {/* ─── BOTTOM FLOTANTE ─────────────────────────────────────────────── */}
      <div
        ref={panelRef}
        className="absolute bottom-0 left-0 right-0 z-20 p-3"
        style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}
      >
        {panelExpandido ? (
          <div className="bg-black/92 backdrop-blur-sm rounded-3xl px-4 pt-3 pb-4 border border-zinc-800 space-y-2">

            {/* Minimizar */}
            <button
              type="button"
              onClick={() => setPanelExpandido(false)}
              aria-label="Minimizar panel"
              className="w-full flex items-center justify-center gap-1 text-zinc-500 hover:text-zinc-300 text-xs font-black py-1 transition"
            >
              ▾ Minimizar
            </button>

            {/* Instrucción corta + dirección */}
            <div className="px-1">
              <p className="text-zinc-400 text-xs">{instruccion.subtitulo}</p>
              {paradaActiva && (
                <p className="text-white font-black text-sm truncate">{paradaActiva.direccion}</p>
              )}
            </div>

            {/* Confirmar parada */}
            {paradas.length > 0 && !todasParadasCompletadas && paradaActivaIndex < paradas.length && (
              <button type="button" onClick={confirmarParadaCompletada} disabled={confirmandoParada}
                className={`w-full py-3 rounded-2xl font-black text-sm transition ${confirmandoParada ? "bg-zinc-700 text-zinc-400" : "bg-blue-600 hover:bg-blue-500 text-white"}`}>
                {confirmandoParada ? "Confirmando..." : `✅ Confirmar parada ${LABELS[paradaActivaIndex] || ""}`}
              </button>
            )}

            {/* Aviso pago pendiente — solo informativo, no bloquea */}
            {viaje.pago_estado && viaje.pago_estado !== "pagado" && (
              <div className={`w-full px-3 py-2 rounded-xl text-xs font-black text-center ${
                viaje.pago_estado === "rechazado" ? "bg-red-900/60 text-red-300 border border-red-700" :
                "bg-orange-900/60 text-orange-300 border border-orange-700"
              }`}>
                {viaje.pago_estado === "rechazado"
                  ? "❌ Pago rechazado — el cliente debe reintentar"
                  : "💳 Pago pendiente del cliente"}
              </div>
            )}

            {/* Botón principal */}
            {botonActivo && (
              <button
                type="button"
                disabled={bloqueadoPorParadas}
                className={`w-full py-4 rounded-2xl font-black text-lg transition ${
                  bloqueadoPorParadas ? "bg-zinc-800 text-zinc-500 cursor-not-allowed"
                  : `${botonActivo.color} hover:opacity-90 active:scale-[0.98]`
                }`}
                onClick={manejarClickBotonPrincipal}
              >
                {botonActivo.label}{bloqueadoPorParadas ? " 🔒" : ""}
              </button>
            )}

            {/* Secundarios — solo íconos */}
            <div className="flex gap-2 pt-1">
              <button type="button"
                onClick={() => {
                  const abriendo = !mostrarChat;
                  setMostrarChat(abriendo);
                  setMostrarSoporte(false);
                  setMostrarDetalles(false);
                  if (abriendo) {
                    setNoLeidosViaje(0);
                    setAlertaMensaje(null);
                    if (alertaTimerRef.current) clearTimeout(alertaTimerRef.current);
                  }
                }}
                className={`relative flex-1 py-2 rounded-xl text-lg transition ${mostrarChat ? "bg-blue-600" : noLeidosViaje > 0 ? "bg-blue-900 border border-blue-500" : "bg-zinc-800 hover:bg-zinc-700"}`}>
                💬
                {noLeidosViaje > 0 && !mostrarChat && (
                  <span className="absolute -top-1.5 -right-1.5 bg-red-500 text-white text-xs font-black rounded-full min-w-5 h-5 flex items-center justify-center px-1 animate-pulse">
                    {noLeidosViaje}
                  </span>
                )}
              </button>
              <button type="button"
                onClick={() => { setMostrarDetalles(v => !v); setMostrarChat(false); setMostrarSoporte(false); }}
                className={`flex-1 py-2 rounded-xl text-lg transition ${mostrarDetalles ? "bg-zinc-600" : "bg-zinc-800 hover:bg-zinc-700"}`}>
                📋
              </button>
              <button type="button"
                onClick={() => {
                  const abriendo = !mostrarSoporte;
                  setMostrarSoporte(abriendo);
                  setMostrarChat(false);
                  setMostrarDetalles(false);
                  if (abriendo) {
                    setNoLeidosSoporte(0);
                    setAlertaMensaje(null);
                    if (alertaTimerRef.current) clearTimeout(alertaTimerRef.current);
                  }
                }}
                className={`relative flex-1 py-2 rounded-xl text-lg transition ${mostrarSoporte ? "bg-orange-600" : noLeidosSoporte > 0 ? "bg-orange-900 border border-orange-500" : "bg-zinc-800 hover:bg-zinc-700"}`}>
                🛟
                {noLeidosSoporte > 0 && !mostrarSoporte && (
                  <span className="absolute -top-1.5 -right-1.5 bg-red-500 text-white text-xs font-black rounded-full min-w-5 h-5 flex items-center justify-center px-1 animate-pulse">
                    {noLeidosSoporte}
                  </span>
                )}
              </button>
              {/* Silencio por sector */}
              <button type="button"
                onClick={() => setSilenciarChatViaje(v => !v)}
                title={silenciarChatViaje ? "Activar sonido chat viaje" : "Silenciar chat viaje"}
                className={`flex-1 py-2 rounded-xl text-base transition ${silenciarChatViaje ? "bg-zinc-700 opacity-60" : "bg-zinc-800 hover:bg-zinc-700"}`}>
                {silenciarChatViaje ? "💬🔕" : "💬🔔"}
              </button>
              <button type="button"
                onClick={() => setSilenciarSoporteChofer(v => !v)}
                title={silenciarSoporteChofer ? "Activar sonido soporte" : "Silenciar soporte TILA"}
                className={`flex-1 py-2 rounded-xl text-base transition ${silenciarSoporteChofer ? "bg-zinc-700 opacity-60" : "bg-zinc-800 hover:bg-zinc-700"}`}>
                {silenciarSoporteChofer ? "🛟🔕" : "🛟🔔"}
              </button>
              {/* Cambiar navegación — disponible siempre, en cualquier estado recuperable */}
              <button type="button"
                onClick={() => {
                  const destino = destinoRuta ?? viaje?.destino;
                  if (!destino) return;
                  setDestNavPendiente(destino);
                  setMostrarNavSel(true);
                }}
                title="Cambiar navegación"
                aria-label="Cambiar navegación"
                className="flex-1 py-2 rounded-xl text-lg bg-zinc-800 hover:bg-zinc-700 transition">
                🧭
              </button>
            </div>

            {/* Cancelar viaje — solo antes de "Carga retirada" */}
            {viaje && ["Chofer asignado", "En camino"].includes(viaje.estado) && (
              <div className="pt-1">
                <button
                  type="button"
                  onClick={async () => {
                    const ok = window.confirm("¿Cancelar el viaje? El viaje volverá a estado pendiente y quedará disponible para otro chofer.");
                    if (!ok) return;
                    const usuario = usuarioRef.current;
                    if (!usuario?.id) return;
                    const res = await fetch("/api/cargas/cancelar-chofer", {
                      method: "POST",
                      headers: { "Content-Type": "application/json", "x-user-id": String(usuario.id) },
                      body: JSON.stringify({ carga_id: viaje.id }),
                    });
                    if (!res.ok) {
                      const d = await res.json().catch(() => ({}));
                      alert("No se pudo cancelar: " + (d?.error ?? res.status));
                      return;
                    }
                    localStorage.removeItem("viajeActivoId");
                    router.push("/panel-chofer");
                  }}
                  className="w-full py-2.5 rounded-xl font-black text-sm bg-zinc-900 border border-red-700 text-red-400 hover:bg-red-950 transition"
                >
                  Cancelar viaje
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="bg-black/92 backdrop-blur-sm rounded-2xl px-4 py-3 border border-zinc-800 space-y-2">

            {/* Aviso pago pendiente — compacto, sigue visible aunque esté minimizado */}
            {viaje.pago_estado && viaje.pago_estado !== "pagado" && (
              <div className={`w-full px-3 py-1.5 rounded-lg text-xs font-black text-center ${
                viaje.pago_estado === "rechazado" ? "bg-red-900/60 text-red-300 border border-red-700" :
                "bg-orange-900/60 text-orange-300 border border-orange-700"
              }`}>
                {viaje.pago_estado === "rechazado"
                  ? "❌ Pago rechazado — el cliente debe reintentar"
                  : "💳 Pago pendiente del cliente"}
              </div>
            )}

            {/* Resumen: próxima parada/destino + estado + expandir */}
            <div className="flex items-center gap-2">
              <div className="flex-1 min-w-0">
                <p className="text-zinc-400 text-[11px] truncate">{instruccion.subtitulo}</p>
                <p className="text-white font-black text-sm truncate">
                  {paradaActiva?.direccion ?? viaje.destino}
                </p>
                {viaje.km_estimados ? (
                  <p className="text-zinc-500 text-[11px]">{viaje.km_estimados} km restantes</p>
                ) : null}
              </div>
              <span className={`text-xs font-black px-2 py-1 rounded-lg flex-shrink-0 ${colorEstadoBadge()}`}>
                {viaje.estado || "Asignado"}
              </span>
              <button
                type="button"
                onClick={() => setPanelExpandido(true)}
                aria-label="Expandir panel"
                title="Expandir panel"
                className="flex-shrink-0 w-9 h-9 rounded-full bg-zinc-800 hover:bg-zinc-700 text-zinc-300 flex items-center justify-center text-base transition"
              >
                ▴
              </button>
            </div>

            {/* Confirmar parada — acción crítica, sigue visible aunque esté minimizado */}
            {paradas.length > 0 && !todasParadasCompletadas && paradaActivaIndex < paradas.length && (
              <button type="button" onClick={confirmarParadaCompletada} disabled={confirmandoParada}
                className={`w-full py-3 rounded-2xl font-black text-sm transition ${confirmandoParada ? "bg-zinc-700 text-zinc-400" : "bg-blue-600 hover:bg-blue-500 text-white"}`}>
                {confirmandoParada ? "Confirmando..." : `✅ Confirmar parada ${LABELS[paradaActivaIndex] || ""}`}
              </button>
            )}

            {/* Botón principal — acción crítica, sigue visible aunque esté minimizado */}
            {botonActivo && (
              <button
                type="button"
                disabled={bloqueadoPorParadas}
                className={`w-full py-3.5 rounded-2xl font-black text-base transition ${
                  bloqueadoPorParadas ? "bg-zinc-800 text-zinc-500 cursor-not-allowed"
                  : `${botonActivo.color} hover:opacity-90 active:scale-[0.98]`
                }`}
                onClick={manejarClickBotonPrincipal}
              >
                {botonActivo.label}{bloqueadoPorParadas ? " 🔒" : ""}
              </button>
            )}
          </div>
        )}
      </div>

      {/* ─── CHAT VIAJE — ventana flotante sobre el mapa ────────────────── */}
      {mostrarChat && viaje?.id && usuarioRef.current?.id && (
        <div
          className="fixed bottom-24 right-6 z-40 w-80 bg-zinc-900 border border-blue-600 rounded-3xl shadow-2xl flex flex-col overflow-hidden"
          style={{ height: "min(420px, 70vh)" }}
        >
          <div className="flex-shrink-0 flex items-center justify-between px-4 py-3 border-b border-zinc-800">
            <p className="text-blue-400 font-black text-sm">💬 Chat del viaje</p>
            <button type="button" onClick={() => setMostrarChat(false)} className="text-zinc-500 hover:text-white w-7 h-7 flex items-center justify-center">✕</button>
          </div>
          <div className="flex-1 min-h-0">
            <ChatAsistencia viajeId={viaje.id} usuarioId={usuarioRef.current.id} usuarioRol="chofer" usuarioNombre={usuarioRef.current.nombre || "Chofer"} tipoChat="viaje" modoInline onNoLeidosChange={setNoLeidosViaje} />
          </div>
        </div>
      )}

      {/* ─── SOPORTE TILA — ventana flotante sobre el mapa ──────────────── */}
      {mostrarSoporte && viaje?.id && usuarioRef.current?.id && (
        <div
          className="fixed bottom-24 right-6 z-40 w-80 bg-zinc-900 border border-orange-600 rounded-3xl shadow-2xl flex flex-col overflow-hidden"
          style={{ height: "min(420px, 70vh)" }}
        >
          <div className="flex-shrink-0 flex items-center justify-between px-4 py-3 border-b border-zinc-800">
            <p className="text-orange-400 font-black text-sm">🛟 Soporte TILA</p>
            <button type="button" onClick={() => setMostrarSoporte(false)} className="text-zinc-500 hover:text-white w-7 h-7 flex items-center justify-center">✕</button>
          </div>
          <div className="flex-1 min-h-0">
            <ChatAsistencia viajeId={viaje.id} usuarioId={usuarioRef.current.id} usuarioRol="chofer" usuarioNombre={usuarioRef.current.nombre || "Chofer"} tipoChat="soporte_chofer" modoInline onNoLeidosChange={setNoLeidosSoporte} />
          </div>
        </div>
      )}

      {/* ─── PANEL DETALLES ──────────────────────────────────────────────── */}
      {mostrarDetalles && (
        <div className="absolute bottom-0 left-0 right-0 z-30 max-h-[70vh] overflow-y-auto bg-zinc-900 border-t border-zinc-700 rounded-t-3xl">
          <div className="flex items-center justify-between px-4 pt-3 pb-2 border-b border-zinc-800 sticky top-0 bg-zinc-900">
            <p className="text-yellow-400 font-black text-sm">📋 VIAJE #{viaje.id}</p>
            <button type="button" onClick={() => setMostrarDetalles(false)} className="text-zinc-400 font-black px-2">✕</button>
          </div>
          <div className="p-4 space-y-4 text-xs">

            {/* Acceso a Vuelta a Casa — módulo aislado, sólo lectura */}
            <button type="button" onClick={() => { setMostrarDetalles(false); setMostrarVueltaCasa(true); }}
              className="w-full py-2 rounded-xl bg-green-900/40 border border-green-700 text-green-300 font-black">
              🏠 VUELTA A CASA
            </button>

            {/* Info del viaje */}
            <div className="grid grid-cols-2 gap-2">
              <div className="bg-zinc-800 rounded-xl p-3"><p className="text-zinc-500 font-black mb-1">ORIGEN</p><p className="text-white font-black">{viaje.origen}</p></div>
              <div className="bg-zinc-800 rounded-xl p-3"><p className="text-zinc-500 font-black mb-1">DESTINO</p><p className="text-white font-black">{viaje.destino}</p></div>
              <div className="bg-zinc-800 rounded-xl p-3"><p className="text-zinc-500 font-black mb-1">CARGA</p><p className="text-white">{viaje.tipo_carga || "—"}</p></div>
              <div className="bg-zinc-800 rounded-xl p-3"><p className="text-zinc-500 font-black mb-1">GPS</p><p className={gpsEstado === "🟢" ? "text-green-400 font-black" : "text-yellow-400"}>{gpsEstado} · {velocidadGps} km/h</p></div>
              <div className="bg-zinc-800 rounded-xl p-3"><p className="text-zinc-500 font-black mb-1">BATERÍA</p>
                <p className={!bateriaDisponible ? "text-zinc-500" : bateriaNivel !== null && bateriaNivel < 20 ? "text-red-400 font-black" : "text-green-400 font-black"}>
                  {!bateriaDisponible ? "—" : bateriaNivel !== null ? `${bateriaNivel}%${bateriaCargando ? " ⚡" : ""}` : "..."}
                </p>
              </div>
            </div>

            {/* Recorrido restante: GPS actual → paradas pendientes → destino final */}
            <div>
              <p className="text-zinc-500 font-black mb-2">RECORRIDO</p>
              {recorrido.estado === "ok" && recorrido.datos.sinPendientes ? (
                <p className="text-zinc-400 bg-zinc-800 rounded-xl p-3">No quedan paradas pendientes.</p>
              ) : recorrido.estado === "ok" ? (
                <div className="space-y-2">
                  {recorrido.datos.tramos.map((t, i) => (
                    <div key={`${t.desde}-${t.hasta}-${i}`} className="bg-zinc-800 rounded-xl p-3">
                      <p className="text-zinc-400 font-black">{t.desde} → {t.hasta}</p>
                      <p className="text-zinc-500 truncate">{t.hastaDireccion}</p>
                      <p className="text-white font-black">{t.distanciaTexto}{t.duracionTexto ? ` · ${t.duracionTexto}` : ""}</p>
                    </div>
                  ))}
                  <div className="grid grid-cols-2 gap-2">
                    <div className="bg-zinc-800 rounded-xl p-3 border border-yellow-400/40">
                      <p className="text-zinc-500 font-black mb-1">KM TOTALES</p>
                      <p className="text-yellow-400 font-black text-sm">{recorrido.datos.totalTexto ?? "—"}</p>
                    </div>
                    <div className="bg-zinc-800 rounded-xl p-3 border border-yellow-400/40">
                      <p className="text-zinc-500 font-black mb-1">TIEMPO TOTAL ESTIMADO</p>
                      <p className="text-yellow-400 font-black text-sm">{recorrido.datos.totalDuracionTexto ?? "—"}</p>
                    </div>
                  </div>
                </div>
              ) : recorrido.estado === "error" ? (
                <div className="bg-zinc-800 rounded-xl p-3 flex items-center justify-between gap-2">
                  <p className="text-red-400">No se pudo calcular el recorrido.</p>
                  <button type="button" onClick={() => { void calcularRecorrido(); }}
                    className="px-3 py-1.5 rounded-lg bg-zinc-700 hover:bg-zinc-600 text-white font-black">
                    Reintentar
                  </button>
                </div>
              ) : (
                <p className="text-zinc-400 bg-zinc-800 rounded-xl p-3 animate-pulse">
                  {recorrido.estado === "sin_gps" ? "Esperando tu ubicación GPS…" : "Calculando recorrido…"}
                </p>
              )}
            </div>

            {/* Paradas */}
            {paradas.length > 0 && (
              <div>
                <p className="text-zinc-500 font-black mb-2">PARADAS</p>
                <div className="space-y-2">
                  {paradas.map((p, i) => {
                    const activa = i === paradaActivaIndex, comp = i < paradaActivaIndex;
                    return (
                      <div key={p.id} className={`flex items-center gap-3 p-3 rounded-xl border ${activa ? "bg-yellow-400/10 border-yellow-400" : comp ? "bg-green-900/30 border-green-700" : "bg-zinc-800 border-zinc-700"}`}>
                        <span className={`w-7 h-7 rounded-full flex items-center justify-center font-black text-xs flex-shrink-0 ${comp ? "bg-green-500 text-white" : activa ? "bg-yellow-400 text-black" : "bg-zinc-600 text-zinc-400"}`}>{LABELS[i] || i}</span>
                        <div className="flex-1 min-w-0">
                          <p className="text-zinc-400">{p.tipo === "retiro" ? "📦 Retiro" : p.tipo === "entrega" ? "🏁 Entrega" : "📍 Parada"}</p>
                          <p className={`font-black truncate ${activa ? "text-yellow-400" : comp ? "text-green-400" : "text-zinc-300"}`}>{p.direccion}</p>
                          {p.completada_at && <p className="text-zinc-500">{fmt(p.completada_at)}</p>}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Cronología */}
            <div>
              <p className="text-zinc-500 font-black mb-2">CRONOLOGÍA</p>
              <div className="space-y-1 text-zinc-300">
                {viaje.created_at      && <p>📋 Publicado: {fmt(viaje.created_at)}</p>}
                {viaje.hora_aceptacion && <p>✅ Aceptado: <span className="text-green-400">{fmt(viaje.hora_aceptacion)}</span></p>}
                {viaje.hora_inicio     && <p>🚛 En camino: <span className="text-yellow-400">{fmt(viaje.hora_inicio)}</span></p>}
                {paradas.filter(p => p.completada_at).map((p, i) => (
                  <p key={p.id}>{LABELS[i]} completada: <span className="text-green-400">{fmt(p.completada_at)}</span></p>
                ))}
                {viaje.hora_finalizacion && <p>🏆 Finalizado: <span className="text-green-400">{fmt(viaje.hora_finalizacion)}</span></p>}
              </div>
            </div>

          </div>
        </div>
      )}

      {/* ─── VUELTA A CASA (sólo lectura, aislado del mapa/navegación) ─────── */}
      {mostrarVueltaCasa && (
        <VueltaACasaPanel
          cargaId={viaje?.id}
          usuarioId={usuarioRef.current?.id}
          obtenerGps={obtenerGpsVueltaCasa}
          onCerrar={() => setMostrarVueltaCasa(false)}
        />
      )}

      {/* ─── MODAL SELECTOR NAVEGADOR ────────────────────────────────────── */}
      {/* navegadorPreferido sólo destaca visualmente la opción habitual (borde +
          etiqueta "Habitual") — nunca decide ni abre nada por sí solo. Las tres
          opciones quedan siempre bajo elección expresa del chofer. */}
      {mostrarNavSel && destNavPendiente && (
        <div className="absolute inset-0 z-50 bg-black/80 flex items-end p-4">
          <div className="w-full bg-zinc-900 border border-zinc-700 rounded-3xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-yellow-400 font-black">🧭 Elegí cómo navegar</p>
              <button type="button" onClick={() => { setMostrarNavSel(false); setDestNavPendiente(null); }} className="text-zinc-400 font-black px-2">✕</button>
            </div>
            {/* Aviso legal */}
            <div className="bg-zinc-800 rounded-xl px-3 py-2 text-xs text-zinc-400 border border-yellow-700/40">
              ⚠️ {AVISO_LEGAL}
            </div>
            <p className="text-zinc-300 text-xs px-1">📍 <span className="text-white font-black">{destNavPendiente}</span></p>
            <div className="grid grid-cols-1 gap-3">
              <button type="button" onClick={elegirMapaTila}
                className={`flex items-center justify-center gap-3 border rounded-2xl px-4 py-4 font-black text-sm text-white transition ${
                  navegadorPreferido === "mapa_tila" ? "bg-zinc-800 border-yellow-400" : "bg-zinc-800 hover:bg-zinc-700 border-zinc-600"
                }`}>
                🗺️ Mapa TILA
                {navegadorPreferido === "mapa_tila" && <span className="text-yellow-400 text-xs">✓ Habitual</span>}
              </button>
              <button type="button" onClick={() => abrirNavegador("google_maps", destNavPendiente)}
                className={`flex items-center justify-center gap-3 border rounded-2xl px-4 py-4 font-black text-sm text-white transition ${
                  navegadorPreferido === "google_maps" ? "bg-zinc-800 border-yellow-400" : "bg-zinc-800 hover:bg-zinc-700 border-zinc-600"
                }`}>
                🗺️ Google Maps
                {navegadorPreferido === "google_maps" && <span className="text-yellow-400 text-xs">✓ Habitual</span>}
              </button>
              <button type="button" onClick={() => abrirNavegador("waze", destNavPendiente)}
                className={`flex items-center justify-center gap-3 border rounded-2xl px-4 py-4 font-black text-sm text-white transition ${
                  navegadorPreferido === "waze" ? "bg-zinc-800 border-yellow-400" : "bg-zinc-800 hover:bg-zinc-700 border-zinc-600"
                }`}>
                📡 Waze
                {navegadorPreferido === "waze" && <span className="text-yellow-400 text-xs">✓ Habitual</span>}
              </button>
            </div>
            <p className="text-zinc-600 text-xs text-center">TILA mantiene el tracking interno independientemente de la opción elegida.</p>
          </div>
        </div>
      )}

      {/* ─── MODAL EVIDENCIA DE CARGA ────────────────────────────────────── */}
      {modalCarga && (
        <div className="fixed inset-0 z-[9999] bg-black/90 flex items-end justify-center p-4">
          <div className="bg-zinc-900 border border-zinc-700 rounded-3xl w-full max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between">
              <p className="text-yellow-400 font-black text-base">📦 Evidencia de carga</p>
              <button type="button" onClick={() => setModalCarga(false)} className="text-zinc-500 font-black text-lg px-2">✕</button>
            </div>

            <div>
              <label className="text-zinc-400 text-xs font-black mb-1 block">¿Quién entregó la carga?</label>
              <input type="text" value={cargaEntrego} onChange={e => setCargaEntrego(e.target.value)}
                placeholder="Nombre (opcional)"
                className="w-full bg-black border border-zinc-700 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-yellow-400" />
            </div>

            <div>
              <label className="text-zinc-400 text-xs font-black mb-1 block">Tipo de carga</label>
              <input type="text" value={cargaTipoCarga} onChange={e => setCargaTipoCarga(e.target.value)}
                placeholder="Ej: pallets, electrodomésticos... (opcional)"
                className="w-full bg-black border border-zinc-700 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-yellow-400" />
            </div>

            <div>
              <label className="text-zinc-400 text-xs font-black mb-1 block">Observación</label>
              <textarea value={cargaObsv} onChange={e => setCargaObsv(e.target.value)}
                placeholder="Sin novedad, carga incompleta... (opcional)"
                rows={2}
                className="w-full bg-black border border-zinc-700 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-yellow-400 resize-none" />
            </div>

            <div>
              <label className="text-zinc-400 text-xs font-black mb-1 block">📷 Foto de carga (opcional)</label>
              <label className={`flex items-center gap-3 px-4 py-3 rounded-xl border cursor-pointer transition ${
                cargaFoto ? "border-green-600 bg-green-950/30" : "border-zinc-700 bg-zinc-800 hover:border-zinc-500"
              }`}>
                <span className="text-sm font-black text-zinc-300">
                  {cargaFoto ? `✅ ${cargaFoto.name}` : "📁 Seleccionar foto"}
                </span>
                <input type="file" accept="image/*" capture="environment" className="hidden"
                  onChange={e => setCargaFoto(e.target.files?.[0] ?? null)} />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3 pt-1">
              <button type="button" disabled={cargaSubiendo}
                onClick={() => {
                  setModalCarga(false);
                  registrarEvidenciaApi(viaje.id, "carga_retirada", {
                    estadoViaje: "Carga retirada",
                    lat: viaje.lat ?? null, lng: viaje.lng ?? null, tipoOperacion: "carga",
                  }, usuarioRef.current?.id);
                  actualizarEstado("Carga retirada", true);
                }}
                className="py-3 rounded-2xl font-black text-sm bg-zinc-700 text-zinc-300 hover:bg-zinc-600 transition">
                Omitir
              </button>
              <button type="button" onClick={confirmarCarga} disabled={cargaSubiendo}
                className="py-3 rounded-2xl font-black text-sm bg-yellow-400 text-black hover:bg-yellow-300 transition disabled:opacity-50">
                {cargaSubiendo ? "Guardando..." : "Confirmar carga"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─── MODAL EVIDENCIA DE DESCARGA ─────────────────────────────────── */}
      {modalEntrega && (
        <div className="fixed inset-0 z-[9999] bg-black/90 flex items-end justify-center p-4">
          <div className="bg-zinc-900 border border-zinc-700 rounded-3xl w-full max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between">
              <p className="text-yellow-400 font-black text-base">📦 Evidencia de descarga</p>
              <button type="button" onClick={() => setModalEntrega(false)} className="text-zinc-500 font-black text-lg px-2">✕</button>
            </div>

            <div>
              <label className="text-zinc-400 text-xs font-black mb-1 block">¿Quién recibió la carga?</label>
              <input type="text" value={entregaReceptor} onChange={e => setEntregaReceptor(e.target.value)}
                placeholder="Nombre del receptor (opcional)"
                className="w-full bg-black border border-zinc-700 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-yellow-400" />
            </div>

            <div>
              <label className="text-zinc-400 text-xs font-black mb-1 block">Tipo de carga</label>
              <input type="text" value={entregaTipoCarga} onChange={e => setEntregaTipoCarga(e.target.value)}
                placeholder="Ej: pallets, electrodomésticos... (opcional)"
                className="w-full bg-black border border-zinc-700 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-yellow-400" />
            </div>

            <div>
              <label className="text-zinc-400 text-xs font-black mb-1 block">Observación</label>
              <textarea value={entregaObservacion} onChange={e => setEntregaObservacion(e.target.value)}
                placeholder="Ej: entregado en portería, sin novedad... (opcional)"
                rows={2}
                className="w-full bg-black border border-zinc-700 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-yellow-400 resize-none" />
            </div>

            <div>
              <label className="text-zinc-400 text-xs font-black mb-1 block">📷 Foto de descarga (opcional)</label>
              <label className={`flex items-center gap-3 px-4 py-3 rounded-xl border cursor-pointer transition ${
                entregaFoto ? "border-green-600 bg-green-950/30" : "border-zinc-700 bg-zinc-800 hover:border-zinc-500"
              }`}>
                <span className="text-sm font-black text-zinc-300">
                  {entregaFoto ? `✅ ${entregaFoto.name}` : "📁 Seleccionar foto"}
                </span>
                <input type="file" accept="image/*" capture="environment" className="hidden"
                  onChange={e => setEntregaFoto(e.target.files?.[0] ?? null)} />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3 pt-1">
              <button type="button" disabled={entregaSubiendo}
                onClick={() => {
                  setModalEntrega(false);
                  registrarEvidenciaApi(viaje.id, "descarga_completada", {
                    estadoViaje: "Descarga completada",
                    lat: viaje.lat ?? null, lng: viaje.lng ?? null, tipoOperacion: "descarga",
                  }, usuarioRef.current?.id);
                  actualizarEstado("Descarga completada", true);
                }}
                className="py-3 rounded-2xl font-black text-sm bg-zinc-700 text-zinc-300 hover:bg-zinc-600 transition">
                Omitir
              </button>
              <button type="button" onClick={confirmarEntrega} disabled={entregaSubiendo}
                className="py-3 rounded-2xl font-black text-sm bg-yellow-400 text-black hover:bg-yellow-300 transition disabled:opacity-50">
                {entregaSubiendo ? "Guardando..." : "Confirmar descarga"}
              </button>
            </div>
          </div>
        </div>
      )}

    </main>
  );
}