import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.tilalogistica.app",
  appName: "TILA Logística",
  // webDir apunta a public porque usamos server.url (modo server — no bundle estático).
  // Capacitor necesita un webDir válido aunque no lo use para contenido en modo server.
  webDir: "public",
  server: {
    // Toda la lógica (API Routes, Supabase, Mercado Pago) sigue en Vercel.
    // La app nativa es un WebView que carga esta URL.
    // SOLO para builds de PRUEBA en un dispositivo (p. ej. TILA_CAP_SERVER_URL=http://localhost:3133 + `adb reverse`):
    // sin la variable, siempre producción. El AAB de Google Play se verifica con scripts/android/verificar-aab.mjs,
    // que rechaza cualquier otra URL.
    url: process.env.TILA_CAP_SERVER_URL || "https://tila-logistica.vercel.app",
    cleartext: (process.env.TILA_CAP_SERVER_URL ?? "").startsWith("http://"),
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 1500,
      backgroundColor: "#09090b",
      showSpinner: false,
      androidSplashResourceName: "splash",
      androidScaleType: "CENTER_CROP",
    },
    StatusBar: {
      style: "Light",
      backgroundColor: "#facc15",
      overlaysWebView: false,
    },
  },
};

export default config;
