# 1.0.0 (2026-12-05)


### Bug Fixes

* **dev:** ignorar sqlite/dist/.astro en el watcher de Vite (evita reinicios en bucle e hidratacion rota) ([9001a49](https://github.com/mikelgmh/giltza/commit/9001a49a3483be46da73d5e43e7c6f8d00ddbca3))
* drop scripts/ COPY from Dockerfile (dir removed with bun adapter) ([2997dc4](https://github.com/mikelgmh/giltza/commit/2997dc4a222b422f6aae241042f855e35920b96c))
* homeassistant_api true para acceso a Core via supervisor, version 1.0.1, log DATABASE_URL real ([cba920b](https://github.com/mikelgmh/giltza/commit/cba920be5541d2717b57dc18fd4a0cb421357159))
* only auto-init DB under Bun runtime to avoid bun:sqlite error in Vite SSR ([bd29610](https://github.com/mikelgmh/giltza/commit/bd29610d870c60cf4d9b76b377397efc5e1c61c9))
* prefix maplibre worker URL with ingress base ([9c9aa25](https://github.com/mikelgmh/giltza/commit/9c9aa253c66c74b1fb4e9d1582bc94c2c173941a))
* refresco de tabla tras crear/editar, boton eliminar invitado, fix import deleteGuest roto, timeout apertura 30s con codigo ha_timeout y log servidor, version 1.0.5 ([a05c94d](https://github.com/mikelgmh/giltza/commit/a05c94d75da3297ac7fd105a787f5a813cfbc91d))
* regenerar no arrastra vinculacion (enlace fresco se vincula en primera visita), fix import deleteGuest, refresco de tabla, timeout 30s con ha_timeout, version 1.0.7 ([6003493](https://github.com/mikelgmh/giltza/commit/6003493339138ccb37fde959fa2e719268601fee))
* repository.yaml apuntaba a una URL inexistente ([1e8d9ac](https://github.com/mikelgmh/giltza/commit/1e8d9ace1b1ae3b6279f228772e68108d079f70b))
* revert to bun:sqlite, configure Vite SSR external, fix test env vars ([27967cb](https://github.com/mikelgmh/giltza/commit/27967cb1e1a30ff645eb92cd490cc771824580b4))
* rewrite component-url/renderer-url tras ingress (hidratacion rota), version 1.0.2 ([9ae5e78](https://github.com/mikelgmh/giltza/commit/9ae5e78487872ff1f0329594613feb34a5e536d0))
* sin dispositivos precargados + boton eliminar dispositivo (ES/EN), version 1.0.3 ([b922585](https://github.com/mikelgmh/giltza/commit/b92258514f9774b7a7347df0e2f9ab962944f972))
* version visible en log/status/footer (evita correr codigo viejo sin darse cuenta), regenerar libera vinculacion, version 1.0.8 ([aca1bc0](https://github.com/mikelgmh/giltza/commit/aca1bc07df30fa68f926b8c76d01930fcb1eb977))


### Features

* add Astro SSR frontend, PIN auth, shared services layer ([94900a7](https://github.com/mikelgmh/giltza/commit/94900a74b8e111616795628255e7fa61fe40d2b0))
* asistente de bienvenida (config en DB), Telegram opcional, bypass admin solo-dev, version 1.1.0 ([2b9ddf4](https://github.com/mikelgmh/giltza/commit/2b9ddf46b67ada75621867b5bfe641569d8ab096))
* consola llave con integracion HA real (invitados, devices, i18n ES/EN) ([f8bb1ed](https://github.com/mikelgmh/giltza/commit/f8bb1ed1d1f45e910ff282d3a2c4a2f5299e91cb))
* deslizar para abrir en pagina de invitado (boton -> slider -> Abierta 3s), version 1.0.6 ([f725126](https://github.com/mikelgmh/giltza/commit/f725126e1251c983c676c506c4c48d9c61b361ba))
* editar invitados, eliminar dispositivos, hardening anti-forgery de ingress, external_url para enlaces publicos, version 1.0.3 ([523a863](https://github.com/mikelgmh/giltza/commit/523a863a8172973be010cb85a9fdda4d0c900343))
* **guest:** hide entities until linked, add link cooldown countdown, clean up labels ([5b2f5c4](https://github.com/mikelgmh/giltza/commit/5b2f5c47825360e6a8e906e3a0793d65e07e1127))
* landing publica en raiz (redirige a enlace guardado, consola solo tras ingress), version 1.0.4 ([4012290](https://github.com/mikelgmh/giltza/commit/4012290deeed7dc639cbadc93fa34feb64bb19ed))
* landing solo propone y redirige a accesos vigentes, version 1.0.9 ([9c9ffba](https://github.com/mikelgmh/giltza/commit/9c9ffba6f1ee454169cc7413bfb70ee3e4b206c4))
* marca giltza, idioma del navegador, renombrar dispositivos, QR y regenerar enlaces, sin puntitos en drawer, version 1.0.7 ([af327f1](https://github.com/mikelgmh/giltza/commit/af327f1b23330ee7a8b5079370fa3306b8a37290))
* multi-device con contrasena, geofencing con mapa y validacion inline ([695c799](https://github.com/mikelgmh/giltza/commit/695c7998b71158c9bd7a56a9ca3e121f7748bc4d))
* pagina de Ajustes con asistente reabrible y vista de configuracion actual ([1cb9c78](https://github.com/mikelgmh/giltza/commit/1cb9c785d2924424efd1b81b328284f48718bb4d))
* vinculacion unica por invitado (admin ve estado y puede desvincular), gap entre guest-cards, version 1.0.3 ([c2d0167](https://github.com/mikelgmh/giltza/commit/c2d016774d83b513b5abf315d965fa6406c68258))
