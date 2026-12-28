# Giltza — Tasklist de correcciones (production-ready review)

- Origen: consolidación PM del 2026-12-28 tras las diez revisiones solo lectura (veredicto: NO-GO para exposición pública a internet tal cual; apto LAN/red de confianza).
- Spec: no existe `ai/memory-bank/site-setup.md` ni `ai/agents/pm.md` en este repo; las referencias por tarea son los informes de revisión ya entregados en el grupo Giltza, con evidencia fichero:línea.
- Stack constatado en las revisiones (no extraído de spec): Astro 7 server + Vue, Bun como runtime, Drizzle (SQLite por defecto, Postgres opcional), Playwright e2e, semantic-release desde main.
- Regla del owner: ninguna tarea de merge a main sin aprobación; cada worker deja su arreglo en su worktree/rama para revisión.
- Tamaño objetivo: 30–60 minutos por tarea.

## Lote 1 — Bloqueos pre-publicación (aprobado por el owner el 2026-12-28)

### T1. Cerrar la reclamación de cuenta admin en instalación virgen
- Problema: con HA incompleto y el puerto ya expuesto, se puede crear la primera cuenta admin sin sesión y queda quien llegue primero (Security Architect C-01; API Tester alta 1; Reality Checker bloqueo 3).
- Hacer: exigir secreto de enrolamiento de un solo uso (setup token generado e impreso en log local del operador o por entorno) o aceptar la primera cuenta solo desde loopback/ingress; nunca desde un peer público. No fiarlo a un aviso en log.
- Aceptación: POST de creación sin secreto y desde peer no confiable es rechazado antes de completar el wizard; el flujo legítimo del wizard sigue funcionando; tests existentes verdes.
- Ficheros/componentes: `src/web/pages/api/giltza/auth/create-local-account.ts`, `src/web/pages/api/giltza/setup.ts`, `src/web/pages/api/giltza/auth/status.ts`, tests de auth/setup.

### T2. Rechazar secrets de sesión conocidos/débiles
- Problema: el valor de ejemplo de `.env.example` se acepta como `SESSION_SECRET` válido y no hay longitud mínima (Security Architect C-02; AI Auditor F7 parcial).
- Hacer: denegar placeholders conocidos (incluidos los de `.env.example` y ha-test) y exigir secreto aleatorio de al menos 32 caracteres; `.env.example` con instrucción de generación (`openssl rand -hex 32`) y sin valor utilizable.
- Aceptación: arrancar/validad con cada placeholder conocido falla cerrado; un secreto de 32+ caracteres funciona; test nuevo cubre la denylist.
- Ficheros/componentes: `src/shared/auth.ts`, `.env.example`, `ha-test/docker-compose.yml` si aplica, tests de auth.

### T3. Primer bind atómico (device y passkey)
- Problema: el check de «sin dispositivos/credenciales» y el registro no son atómicos; dos POST concurrentes pueden ser «el primero» (Code Reviewer bloqueo 2).
- Hacer: mutex async por slug alrededor de check+register en ambos endpoints, o insert condicional/transacción en BD; capturar la violación de unicidad como already-bound, no 500. Test concurrente espejo del de open.
- Aceptación: test concurrente con dos keys/credenciales distintas deja exactamente un bind; la misma key dos veces no devuelve 500; suite verde.
- Ficheros/componentes: `src/web/pages/api/giltza/guests/[slug]/devices.ts`, `src/web/pages/api/giltza/guests/[slug]/webauthn/register.ts`, `src/db/guests.ts`, tests de single-bind.

### T4. Política de entropía para slugs personalizados
- Problema: slugs cortos/adivinables anulan la entropía de 128 bits del generado y habilitan la carrera del primer bind (Security Architect H-01; AI Auditor F1).
- Hacer: mínimo de longitud/aleatoriedad para slug a medida (o sufijo aleatorio obligatorio), advertencia explícita en UI, ejemplos MCP sin nombres propios, y no exponer `bindDeadline`/`linkable` sin auth si es viable sin romper el flujo invitado.
- Aceptación: crear slug corto/predecible es rechazado con mensaje claro; el ejemplo de nombre propio desaparece de MCP/docs de código; tests de validación actualizados.
- Ficheros/componentes: `src/shared/guest-api.ts`, `src/db/guests.ts`, `src/shared/mcp.ts`, UI de creación de invitado en `AccessConsole.vue`, tests.

### T5. Fallo fatal de init de BD = fail-fast (no arrancar a medias)
- Problema: `_initError` se captura pero `getDb` puede devolver la BD parcialmente migrada; `probeWritable` solo loguea; sin `busy_timeout` con web+cron migrando a la vez (Code Reviewer bloqueo 1; Backend C2 parcial; Software Architect A1 parcial).
- Hacer: que `getDb`/`_ready` lancen el error de init primero; `PRAGMA busy_timeout` (p. ej. 5000) en cada conexión SQLite; probe de escritura fatal al arrancar; test con BD readonly.
- Aceptación: con BD readonly o ALTER estricto fallido el proceso no queda sirviendo con esquema a medias; arranque normal y tests verdes.
- Ficheros/componentes: `src/db/connection.ts`, tests de conexión/init.

### T6. Límite de tamaño de body en endpoints públicos
- Problema: `request.json()` sin cap en endpoints pre-auth y campos sin cota en `validateOpenBody` (Code Reviewer bloqueo 3; Backend A6; API Tester media 3).
- Hacer: rechazar `Content-Length` por encima de 16–64 KB en middleware para `/api/*` (o límite del adaptador) y acotar campos en `validateOpenBody` (slug/entity_id, deviceKey como en devices).
- Aceptación: POST anónimo oversize a `/open` es rechazado sin materializar el body entero; flujo normal intacto; tests nuevos verdes.
- Ficheros/componentes: `src/web/middleware.ts` (o adaptador), `src/shared/giltza.ts`, `src/web/pages/api/giltza/guests/[slug]/open.ts`, tests.

### T7. Arreglar el harness e2e (webServer de Playwright)
- Problema: tal como está configurado, Playwright aborta («Process from config.webServer exited early») y deja un servidor huérfano; en CI presumiblemente rojo (Reality Checker bloqueo 1).
- Hacer: levantar el servidor de forma que el proceso padre no salga (comando/entry directa no daemonizante), sin servidor huérfano al terminar.
- Aceptación: `bun run test:e2e` arranca solo y ejecuta las specs desde limpio (con y sin servidor preexistente según CI).
- Ficheros/componentes: `playwright.config.ts`, scripts en `package.json`, workflow e2e si aplica.

### T8. Corregir la spec e2e roja de cambio de contraseña
- Problema: con servidor pre-arrancado, 81 pass / 1 fail en `e2e/change-password.e2e.ts:132` («Administrator account» no aparece; puerta `localAccountSet === true` en `AccessConsole.vue`).
- Hacer: determinar el comportamiento correcto (¿la spec o la puerta?) y alinearlos; no debilitar la aserción sin justificar.
- Aceptación: suite e2e completa en verde, incluido el flujo de cambio de contraseña.
- Ficheros/componentes: `e2e/change-password.e2e.ts`, `AccessConsole.vue` solo si el comportamiento correcto lo exige.

### T9. Gate de release: e2e + typecheck bloquean la publicación
- Problema: el job de test del release solo corre `bun test` + build; e2e es un workflow paralelo que nadie espera y no hay typecheck (Software Architect A6; Reality Checker bloqueo 1).
- Hacer: meter e2e y `astro check`/`tsc` dentro del job test de `release.yml` (o equivalente que semantic-release espere), y script de typecheck en `package.json` si falta.
- Aceptación: un push con e2e o tipos en rojo no llega a publicar; CI verde pasa el gate.
- Ficheros/componentes: `.github/workflows/release.yml`, `package.json`, `tsconfig.json` solo si hace falta.

## Lote 2 — Endurecimiento (pendiente de aprobación por tarea)

- T10. Validar `schedule` al guardar, fail-closed (hoy inválido = permanente): `guest-api.ts`, `guests.ts`, `mcp.ts` + tests.
- T11. Dejar de imprimir DATABASE_URL con password en logs; rotar la password PG ya emitida y purgar logs: `src/db/connection.ts`, `scripts/dev-seed.ts`.
- T12. Cabeceras de seguridad en middleware (CSP frame-ancestors none, X-Frame-Options, nosniff, Referrer-Policy en rutas guest) + tests.
- T13. HSTS/aviso HTTPS según URL pública efectiva (env+BD), no solo env: `middleware.ts`, `run.sh`, `src/env.ts`.
- T14. `NODE_ENV=production` en Dockerfile/compose y cerrar el bypass dev-admin sin loopback: `Dockerfile`, `docker-compose.yml`, `admin-auth.ts`, `astro.config.ts`.
- T15. Confianza loopback en ingress solo en dev, no en add-on: `admin-auth.ts`.
- T16. Tokens API: expiración, step-up al acuñar write, invalidación al cambiar password, proyección read sin slug/geo exactas, rate-limit en v1/MCP.
- T17. Supervisión de cron (ambos PIDs) y readiness real (BD+HA+heartbeat): `run.sh`, endpoint health/ready, `config.yaml` watchdog si aplica.
- T18. Apagado graceful (trap que reenvíe TERM a web+cron) e idempotencia/timeouts alineados en apertura de puerta.
- T19. Dependencias: parchear `bun audit` (astro/css-select, tar), arreglar Dependabot (ecosystem vacío) y añadir gate de auditoría en CI.
- T20. Drift de esquema: test schema↔DDL en SQLite y PG, camino a migraciones versionadas (decisión ADR previa).

## Lote 3 — Público, docs y accesibilidad (pendiente de aprobación por tarea)

- T21. Quick-start Docker: publicar 8099 en compose/README y aclarar perfil PG; DOCS.md: HTTPS obligatorio (no «Prefer») y ruta MCP `/mcp`.
- T22. Documentar passkeys de admin y Pocket ID/OIDC (README + tabla de entorno `OIDC_*`), disclaimer inicial «not a certified access-control system / no pentest» y requisitos completos.
- T23. Añadir `LICENSE` y citarla; banner de vigencia en `SECURITY_NOTES.md` y corregir estado M10; runbook de backup/restauración.
- T24. Accesibilidad guest/admin: nombres distintos por puerta, trampa de foco en todos los modales y cajón móvil, nombre accesible en fallback de enlace, foco visible.
- T25. Higiene git (cada cambio con OK expreso): endurecer `.gitignore`, confirmar/rotar `HA_TOKEN` de `.env.example` si fuera real, borrar ramas remotas mergeadas, dedupe `icon.png`/`logo.png`.
- T26. ADR de monoinstancia (qué se rompe al replicar) + texto visible en setup/docs; rendimiento N+1/full-scans como seguimiento.
