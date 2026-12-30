// Demo-only banner copy and locale resolution for the static demo.
//
// The prerendered HTML ships the Spanish strings (see DemoLayout.astro);
// this module swaps them for the resolved UI language on the client.
// Resolution mirrors src/web/lib/i18n.ts exactly: an explicit supported
// `lang` cookie wins, otherwise the browser language's primary subtag
// decides when supported, and anything else falls back to English.
// Production files are left untouched; this dictionary is demo-local.

export type DemoBannerLang = "es" | "en" | "pt" | "it" | "fr" | "de" | "eu" | "zh" | "ja";

export const DEMO_BANNER_LANGS: DemoBannerLang[] = ["es", "en", "pt", "it", "fr", "de", "eu", "zh", "ja"];

export interface DemoBannerCopy {
  title: string;
  description: string;
  banner: string;
  creds: string;
  ana: string;
  nadia: string;
  openConsole: string;
  openAsGuest: string;
  reset: string;
  skip: string;
}

// `skip` values match `c.skipToContent` in src/web/i18n/*.json.
// demo-admin / DemoAdmin1! stay literal in every locale.
export const DEMO_BANNER_COPY: Record<DemoBannerLang, DemoBannerCopy> = {
  es: {
    title: "Giltza — accesos para tu casa (DEMO)",
    description: "Demo estática de Giltza: datos ficticios y API simulada en el navegador.",
    banner: "DEMO — datos ficticios · la API está simulada en tu navegador, no se guarda nada en un servidor",
    creds: "Usuario demo: demo-admin · Contraseña demo: DemoAdmin1!",
    ana: "Puerta invitada: Ana DEMO",
    nadia: "Puerta invitada: Nadia DEMO",
    openConsole: "Abrir la consola de administración",
    openAsGuest: "Abrir una puerta como invitado",
    reset: "Restablecer datos demo",
    skip: "Saltar al contenido principal",
  },
  en: {
    title: "Giltza — guest access for your home (DEMO)",
    description: "Static Giltza demo: fictional data and a browser-simulated API.",
    banner: "DEMO — fictional data · the API is simulated in your browser, nothing is stored on a server",
    creds: "Demo user: demo-admin · Demo password: DemoAdmin1!",
    ana: "Guest pass: Ana DEMO",
    nadia: "Guest pass: Nadia DEMO",
    openConsole: "Open the admin console",
    openAsGuest: "Open a door as a guest",
    reset: "Reset demo data",
    skip: "Skip to main content",
  },
  pt: {
    title: "Giltza — acessos para a sua casa (DEMO)",
    description: "Demo estática do Giltza: dados fictícios e API simulada no navegador.",
    banner: "DEMO — dados fictícios · a API é simulada no seu navegador, nada é guardado num servidor",
    creds: "Utilizador demo: demo-admin · Palavra-passe demo: DemoAdmin1!",
    ana: "Acesso de convidada: Ana DEMO",
    nadia: "Acesso de convidada: Nadia DEMO",
    openConsole: "Abrir o painel de administração",
    openAsGuest: "Abrir uma porta como convidado",
    reset: "Repor dados demo",
    skip: "Ir para o conteúdo principal",
  },
  it: {
    title: "Giltza — accessi per la tua casa (DEMO)",
    description: "Demo statica di Giltza: dati fittizi e API simulata nel browser.",
    banner: "DEMO — dati fittizi · l'API è simulata nel tuo browser, nulla viene salvato su un server",
    creds: "Utente demo: demo-admin · Password demo: DemoAdmin1!",
    ana: "Accesso ospite: Ana DEMO",
    nadia: "Accesso ospite: Nadia DEMO",
    openConsole: "Apri la console di amministrazione",
    openAsGuest: "Apri una porta come ospite",
    reset: "Reimposta dati demo",
    skip: "Vai al contenuto principale",
  },
  fr: {
    title: "Giltza — accès pour votre maison (DEMO)",
    description: "Démo statique de Giltza : données fictives et API simulée dans le navigateur.",
    banner: "DEMO — données fictives · l'API est simulée dans votre navigateur, rien n'est stocké sur un serveur",
    creds: "Utilisateur démo : demo-admin · Mot de passe démo : DemoAdmin1!",
    ana: "Accès invité : Ana DEMO",
    nadia: "Accès invité : Nadia DEMO",
    openConsole: "Ouvrir la console d'administration",
    openAsGuest: "Ouvrir une porte en tant qu'invité",
    reset: "Réinitialiser les données démo",
    skip: "Aller au contenu principal",
  },
  de: {
    title: "Giltza — Zugänge für Ihr Zuhause (DEMO)",
    description: "Statische Giltza-Demo: fiktive Daten und eine im Browser simulierte API.",
    banner: "DEMO — fiktive Daten · die API wird in Ihrem Browser simuliert, nichts wird auf einem Server gespeichert",
    creds: "Demo-Benutzername: demo-admin · Demo-Passwort: DemoAdmin1!",
    ana: "Gastzugang: Ana DEMO",
    nadia: "Gastzugang: Nadia DEMO",
    openConsole: "Admin-Konsole öffnen",
    openAsGuest: "Eine Tür als Gast öffnen",
    reset: "Demo-Daten zurücksetzen",
    skip: "Zum Hauptinhalt springen",
  },
  eu: {
    title: "Giltza — etxerako sarbideak (DEMO)",
    description: "Giltzaren demo estatikoa: datu fiktizioak eta nabigatzailean simulatutako APIa.",
    banner: "DEMO — datu fiktizioak · APIa zure nabigatzailean simulatzen da, ez da ezer zerbitzari batean gordetzen",
    creds: "Erabiltzaile demo: demo-admin · Pasahitz demo: DemoAdmin1!",
    ana: "Gonbidatu-sarera: Ana DEMO",
    nadia: "Gonbidatu-sarera: Nadia DEMO",
    openConsole: "Administrazio-kontsola ireki",
    openAsGuest: "Ate bat gonbidatu gisa ireki",
    reset: "Berrezarri demo datuak",
    skip: "Joan eduki nagusira",
  },
  zh: {
    title: "Giltza — 您家庭的访客访问（DEMO）",
    description: "Giltza 静态演示：虚构数据，API 在浏览器中模拟。",
    banner: "DEMO — 虚构数据 · API 在您的浏览器中模拟，任何内容都不会存储在服务器上",
    creds: "演示用户：demo-admin · 演示密码：DemoAdmin1!",
    ana: "访客通行证：Ana DEMO",
    nadia: "访客通行证：Nadia DEMO",
    openConsole: "打开管理员控制台",
    openAsGuest: "以访客身份打开一扇门",
    reset: "重置演示数据",
    skip: "跳到主要内容",
  },
  ja: {
    title: "Giltza — ご自宅へのゲストアクセス（DEMO）",
    description: "Giltza の静的デモ：架空のデータとブラウザでシミュレーションされるAPI。",
    banner: "DEMO — 架空のデータ · APIはブラウザ内でシミュレーションされ、サーバーには保存されません",
    creds: "デモユーザー：demo-admin · デモパスワード：DemoAdmin1!",
    ana: "ゲストパス：Ana DEMO",
    nadia: "ゲストパス：Nadia DEMO",
    openConsole: "管理コンソールを開く",
    openAsGuest: "ゲストとしてドアを開く",
    reset: "デモデータをリセット",
    skip: "メインコンテンツへスキップ",
  },
};

export function isDemoBannerLang(value: string | null | undefined): value is DemoBannerLang {
  return typeof value === "string" && (DEMO_BANNER_LANGS as string[]).includes(value);
}

/** Mirrors `resolveInitialLang` in src/web/lib/i18n.ts. */
export function resolveDemoBannerLang(
  cookie: string | null | undefined,
  navigatorLang: string | null | undefined,
): DemoBannerLang {
  if (isDemoBannerLang(cookie)) return cookie;
  if (typeof navigatorLang === "string") {
    const primary = navigatorLang.toLowerCase().split(/[-_]/)[0];
    if (isDemoBannerLang(primary)) return primary;
  }
  return "en";
}

/** Mirrors `readCookieLang` in src/web/lib/i18n.ts. */
function readCookieLang(): string | null {
  try {
    const m = document.cookie.match(/(?:^|;\s*)lang=(es|en|pt|it|fr|de|eu|zh|ja)(?:;|$)/);
    return m?.[1] ?? null;
  } catch {
    return null;
  }
}

function readNavigatorLang(): string | null {
  try {
    return typeof navigator !== "undefined" ? (navigator.language ?? null) : null;
  } catch {
    return null;
  }
}

const TEXT_BY_ID: Array<[string, keyof DemoBannerCopy]> = [
  ["giltza-demo-skip", "skip"],
  ["giltza-demo-banner-text", "banner"],
  ["giltza-demo-creds", "creds"],
  ["giltza-demo-ana", "ana"],
  ["giltza-demo-nadia", "nadia"],
  ["giltza-demo-console", "openConsole"],
  ["giltza-demo-guest", "openAsGuest"],
  ["giltza-demo-reset", "reset"],
];

function applyCopy(lang: DemoBannerLang): void {
  const copy = DEMO_BANNER_COPY[lang];
  for (const [id, key] of TEXT_BY_ID) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.textContent = copy[key];
    el.setAttribute("lang", lang);
  }
  document.title = copy.title;
  const meta = document.querySelector('meta[name="description"]');
  if (meta) meta.setAttribute("content", copy.description);
}

/** Resolve the locale like the app does and apply it to the banner. */
export function applyDemoBannerLang(): DemoBannerLang {
  const lang = resolveDemoBannerLang(readCookieLang(), readNavigatorLang());
  applyCopy(lang);
  // Mirrors the i18n module correcting <html lang> on the client.
  document.documentElement.lang = lang;
  return lang;
}

export function installDemoBannerI18n(): void {
  let applied: DemoBannerLang | null = null;
  const start = (): void => {
    applied = applyDemoBannerLang();
    // Follow later in-app language switches: the Vue setLang() writes the
    // `lang` cookie and updates <html lang>, which re-applies the banner.
    const observer = new MutationObserver(() => {
      const next = document.documentElement.lang;
      if (isDemoBannerLang(next) && next !== applied) {
        applied = next;
        applyCopy(next);
      }
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
}
