## [2.46.1](https://github.com/mikelgmh/giltza/compare/v2.46.0...v2.46.1) (2027-01-01)


### Bug Fixes

* **web:** contain horizontal overflow on iOS Safari ([f21be6a](https://github.com/mikelgmh/giltza/commit/f21be6a23ccc6703c0b3c8ae02bce17eb1d398b5))
* **web:** stop access modal wrapping, device clipping and footer overlap ([101ea1f](https://github.com/mikelgmh/giltza/commit/101ea1fa0ded639445523a78ee07d8064c878dd1))

# [2.46.0](https://github.com/mikelgmh/giltza/compare/v2.45.1...v2.46.0) (2026-12-31)


### Features

* **email:** localize access emails to the sender's active UI locale ([a6918e2](https://github.com/mikelgmh/giltza/commit/a6918e22410345284465ced27f3d4f9971ed16f0))

## [2.45.1](https://github.com/mikelgmh/giltza/compare/v2.45.0...v2.45.1) (2026-12-31)


### Bug Fixes

* **guests:** reactivate cron-expired access when an edit extends its duration ([d5d336b](https://github.com/mikelgmh/giltza/commit/d5d336b3b27689825b31286415182d1256f6c108))

# [2.45.0](https://github.com/mikelgmh/giltza/compare/v2.44.1...v2.45.0) (2026-12-31)


### Bug Fixes

* **audit:** bump js-yaml to 4.3.3 via bun audit fix ([507b70d](https://github.com/mikelgmh/giltza/commit/507b70dd4c7e4656c5e2f79dfa00954bc287d0d0))
* **test:** freeze clock in guests-update-parity valid assertion ([accb487](https://github.com/mikelgmh/giltza/commit/accb487da593a5b2ac05453ae533fbdea247fc6d))


### Features

* **email:** automatic access emails via SMTP with themed templates ([4972aae](https://github.com/mikelgmh/giltza/commit/4972aae25d1ecae28f9230336da616504c31d4e1))
* **web:** automatic access email field + SMTP settings tab with test send ([385e306](https://github.com/mikelgmh/giltza/commit/385e30609ddea78a0e1225328bfbd3b49e06e0ad))

## [2.44.1](https://github.com/mikelgmh/giltza/compare/v2.44.0...v2.44.1) (2026-12-31)


### Bug Fixes

* **web:** animate mobile drawer slide with synced scrim, scroll lock and deferred focus return ([3d9dcf3](https://github.com/mikelgmh/giltza/commit/3d9dcf34af383fe700bfb73fa22a6c729cdb3ea4))
* **web:** in-flow mobile search bar from logo to nav edge, panel anchored to bar ([5c7a335](https://github.com/mikelgmh/giltza/commit/5c7a335ec19ef35a1557e38cca8caa802ecd5a18))
* **web:** smooth transform close for mobile search and close on focus loss ([f1a1d90](https://github.com/mikelgmh/giltza/commit/f1a1d903a0977a6dbadcbf8ab512307658996855))

# [2.44.0](https://github.com/mikelgmh/giltza/compare/v2.43.0...v2.44.0) (2026-12-31)


### Bug Fixes

* **web:** remove home selector/status badge/welcome label, fix mobile overflow ([3de0a93](https://github.com/mikelgmh/giltza/commit/3de0a9326527c8bf110cf6c8678598db0f39c5a1))
* **web:** restore measured air below the home chart legend ([e99ef03](https://github.com/mikelgmh/giltza/commit/e99ef0350ca5fe7e8fd78c7184fca39f49f12dd6))
* **web:** unclip mobile search bar, single focus ring, expanded state replaces topbar row ([783265d](https://github.com/mikelgmh/giltza/commit/783265d5025ef526b626fdd605fdb7b259061874))


### Features

* **web:** add Apariencia settings with Material You colour themes ([b7bd43b](https://github.com/mikelgmh/giltza/commit/b7bd43b948e11b137b5922ed32d5ae1f34e633cd))
* **web:** add pending requests card to the home metrics ([35af790](https://github.com/mikelgmh/giltza/commit/35af790df277b48c68597dfb3f8d1905d996d58e))
* **web:** add scroll fade gradients to the drawer nav ([d7be9db](https://github.com/mikelgmh/giltza/commit/d7be9dbc4ed6afbeb4d58aa173b2c655700a68c9))
* **web:** guest slider timeout-only disarm + M3 state-colour fixes ([c2cf726](https://github.com/mikelgmh/giltza/commit/c2cf726dddb999588be08d954dba44894785773c)), closes [#fcfcf5](https://github.com/mikelgmh/giltza/issues/fcfcf5) [#19200d](https://github.com/mikelgmh/giltza/issues/19200d)
* **web:** Material You audit fixes for guest unlock slider ([edf5843](https://github.com/mikelgmh/giltza/commit/edf58437b13ca8f71ccd68db0d741d34aad5bb38))
* **web:** migrate request sonner to official shadcn-vue Sonner (vue-sonner) ([74a0319](https://github.com/mikelgmh/giltza/commit/74a0319295b1db3a6e306c2d3152e9b36df9a6dd))
* **web:** move HA connection status to the topbar avatar ([bce3c03](https://github.com/mikelgmh/giltza/commit/bce3c03b2a57c18ac52766f723708871f861f4cd))
* **web:** move mobile search to topbar with M3 search bar/view redesign ([300f8ae](https://github.com/mikelgmh/giltza/commit/300f8ae1f08a207788eb10e953df81623fc35987))
* **web:** open-request sonner toasts from existing 5s polling ([00f123d](https://github.com/mikelgmh/giltza/commit/00f123dd013345fbde25014707a4157a88182b1d))
* **web:** rebuild home chart to match Lovable (axis, paired bars, legend) ([1c4ae1d](https://github.com/mikelgmh/giltza/commit/1c4ae1dc3663739312fd7850e86a440d887d6c4c))
* **web:** redesign frontend in Material You per Lovable design ([51dda5b](https://github.com/mikelgmh/giltza/commit/51dda5b20bf7cab1598c4c252f9f4c4e8b3427ec))
* **web:** use wifi/wifi-off glyphs for topbar HA state ([d603361](https://github.com/mikelgmh/giltza/commit/d603361e8bef4a18431b938991bcaa5150ce34f2))
* **web:** welcome card i18n audit complete + persisted dismiss button ([75d7808](https://github.com/mikelgmh/giltza/commit/75d78080b82cbd0b79aa48734fa43d3c0ec08482))

# [2.43.0](https://github.com/mikelgmh/giltza/compare/v2.42.2...v2.43.0) (2026-12-31)


### Bug Fixes

* **db:** make Postgres now stamps and bindDeadlineAt UTC walls ([7c86e9b](https://github.com/mikelgmh/giltza/commit/7c86e9ba382003b314da50cca4e1dfccc611c022))
* **demo:** stamp DB-convention timestamps as UTC walls ([8587f0a](https://github.com/mikelgmh/giltza/commit/8587f0a179bf091aabc0c2caf7c201b04e164e06))
* **web:** correct public-health README anchor ([d6e5f8c](https://github.com/mikelgmh/giltza/commit/d6e5f8c3784352beda5d2980e37e5458eab5e030))
* **web:** honest saved-not-verified state for non-public URLs ([b6e9214](https://github.com/mikelgmh/giltza/commit/b6e9214df99f6b99f571189e8450da72e49678ff))


### Features

* **demo:** prominent console and guest buttons on landing banner ([be4a982](https://github.com/mikelgmh/giltza/commit/be4a982fbc2072efd32b59e401642aa6c9462850))

## [2.42.2](https://github.com/mikelgmh/giltza/compare/v2.42.1...v2.42.2) (2026-12-30)


### Bug Fixes

* **open-requests:** stack the Resolved table on mobile ([e2642b4](https://github.com/mikelgmh/giltza/commit/e2642b4c945c8e1278c0c92f92a6b0c3f7ab7f60))

## [2.42.1](https://github.com/mikelgmh/giltza/compare/v2.42.0...v2.42.1) (2026-12-30)


### Bug Fixes

* **open-requests:** keep guest polling while approved execution is in flight ([214e4a5](https://github.com/mikelgmh/giltza/commit/214e4a504af0e6aeec5d422571a54f521c3176c9))

# [2.42.0](https://github.com/mikelgmh/giltza/compare/v2.41.1...v2.42.0) (2026-12-30)


### Features

* **api:** paginate the resolved open-requests history ([b0d2599](https://github.com/mikelgmh/giltza/commit/b0d2599449a3174c1b6c8a586f4b654dfb248dab))
* **audit:** admin audit-log foundation with actor threading (Phase 1A) ([cb4e636](https://github.com/mikelgmh/giltza/commit/cb4e636c1ac7628b4465833b7d114f57d557670f))
* **devices:** door cores + v1/MCP discover/create/rename with audit (Phase 2B) ([21cbd53](https://github.com/mikelgmh/giltza/commit/21cbd5312952ea8720c388f273c7bc92c122fedd))
* **guests:** binding recovery unlink-all + revoke passkey in v1/MCP (Phase 2C) ([5e06ce8](https://github.com/mikelgmh/giltza/commit/5e06ce8910ac3f3379f222069e12160063043eb8))
* **guests:** delete_guest v1+MCP with confirm and audit; lifecycle cores (Phase 2A) ([a64183d](https://github.com/mikelgmh/giltza/commit/a64183de81820291ad23d2a91126c46f60ada42c))
* **guests:** reset_guest_uses v1+MCP with dedicated DB reset (Phase 2D) ([0e3d608](https://github.com/mikelgmh/giltza/commit/0e3d6083cd403b4023119519373f6a47ed08ff28))
* **guests:** update_guest end-to-end (PUT v1 + MCP) over extracted core (Phase 1B) ([de7c467](https://github.com/mikelgmh/giltza/commit/de7c467587f8ed6344aea2a7fb7fe83edb7e90f9))
* **lists:** pagination/filtering for v1+MCP guests and devices (Phase 4A) ([0086366](https://github.com/mikelgmh/giltza/commit/008636672b13c3c0d9f673c1a876343eeac2ba4b))
* **mcp:** giltza:// status/guests/devices resources scoped by token (Phase 4D) ([48c915b](https://github.com/mikelgmh/giltza/commit/48c915b88dd2d1d829f97c2c9987f91cfaa50a8e))
* **notify:** localize approval notification and show door name ([ea1a1a2](https://github.com/mikelgmh/giltza/commit/ea1a1a29f80c632474bf8be693fd35571ff36c8a))
* **notify:** localize open-result, first-bind and expiry notifications ([413b561](https://github.com/mikelgmh/giltza/commit/413b5613eddf3cb331df819490bb916fa839e820))
* **open-requests:** approve/deny endpoints + MCP tools for approve scope, audited (Phase 3 slice 2) ([3cdd7d2](https://github.com/mikelgmh/giltza/commit/3cdd7d233bd2b9535dabcc8bb0292525546a6c02))
* **open-requests:** guest cancel own request via polling token (Phase 4B) ([ae390c3](https://github.com/mikelgmh/giltza/commit/ae390c3c5a8a4fe9520502d000d5eef74ee07b36))
* **open-requests:** read-only list_open_requests in v1 + MCP (Phase 1C) ([f8b9372](https://github.com/mikelgmh/giltza/commit/f8b9372fb297e9c9c56a7ae4a6941564b0bef8b0))
* **status:** redacted setup completeness in v1 status + MCP get_setup_status (Phase 4C) ([48c489d](https://github.com/mikelgmh/giltza/commit/48c489df4bd962f5ba702d294597140458f76342))
* **tokens:** approve scope model, capability checks, step-up minting and UI (Phase 3 slice 1) ([0c07e00](https://github.com/mikelgmh/giltza/commit/0c07e003781fe6b3ec7a434ff6ee545eb67d5aec))
* **web:** show resolved requests in the accesses-style paginated table ([6fb8e08](https://github.com/mikelgmh/giltza/commit/6fb8e0835c1c64ab5f00c3cf42b281376046e064))

## [2.41.1](https://github.com/mikelgmh/giltza/compare/v2.41.0...v2.41.1) (2026-12-30)


### Bug Fixes

* **guest:** unify linked-here gate for doors, footer and passkey link card ([1d638d5](https://github.com/mikelgmh/giltza/commit/1d638d566af7990db27eb117e06af3c4b1bb4712))

# [2.41.0](https://github.com/mikelgmh/giltza/compare/v2.40.2...v2.41.0) (2026-12-30)


### Features

* **solicitudes:** prototype interior, DecisionSlider and request context ([1191cd2](https://github.com/mikelgmh/giltza/commit/1191cd25914682a3080fef3849f113ec7d59f608))

## [2.40.2](https://github.com/mikelgmh/giltza/compare/v2.40.1...v2.40.2) (2026-12-30)


### Bug Fixes

* **guest:** bind passkey-linked state to enrolled credential ids ([66b789f](https://github.com/mikelgmh/giltza/commit/66b789fab5ec567ce64c8b5058902547eadbb2c9))
* **guest:** expose enrolled passkey credential ids in access payload ([cad664c](https://github.com/mikelgmh/giltza/commit/cad664cc527ed39f557523e0ec9b3bd71c367b72))

## [2.40.1](https://github.com/mikelgmh/giltza/compare/v2.40.0...v2.40.1) (2026-12-29)


### Bug Fixes

* **demo:** include body-tap URLs and OPEN semantics in demo notification captures ([eb60027](https://github.com/mikelgmh/giltza/commit/eb600271408af6100648d736d9753375ae5cc6a0))
* **guest:** reconcile passkey-linked flag against access payload ([c23e55c](https://github.com/mikelgmh/giltza/commit/c23e55cbc191609df4318cb5bec2b13bd2fc58d0))
* **notify:** open approval page on notification body tap (OPEN buttons on iOS-named targets) ([eb1ee95](https://github.com/mikelgmh/giltza/commit/eb1ee95c4168f80b8026bbdea9f0c2e3fdffab26))

# [2.40.0](https://github.com/mikelgmh/giltza/compare/v2.39.2...v2.40.0) (2026-12-29)


### Features

* **approval:** per-device approval tokens and public approval page ([bf7dcfa](https://github.com/mikelgmh/giltza/commit/bf7dcfa1e99798b0441413ccd4db92fb88bec1b3))

## [2.39.2](https://github.com/mikelgmh/giltza/compare/v2.39.1...v2.39.2) (2026-12-29)


### Bug Fixes

* **api:** replace invalid http_request action with rest_command callbacks ([a740ffa](https://github.com/mikelgmh/giltza/commit/a740ffa78d3141d4c324eb1bd67f9720825a8b86))
* **docs:** document separate automations-giltza.yaml include ([e35be68](https://github.com/mikelgmh/giltza/commit/e35be6825580c07f8741019dfaacac0db19af69e))
* **web:** save manual approval YAML as a separate included file ([a81d418](https://github.com/mikelgmh/giltza/commit/a81d4185bea270499f8bf6972e75ed70afc12197))

## [2.39.1](https://github.com/mikelgmh/giltza/compare/v2.39.0...v2.39.1) (2026-12-29)


### Bug Fixes

* **web:** keep access modal open when automation sync fails ([a0dbc1e](https://github.com/mikelgmh/giltza/commit/a0dbc1e296166969090260dab0af9799f6e9ea9c))

# [2.39.0](https://github.com/mikelgmh/giltza/compare/v2.38.0...v2.39.0) (2026-12-29)


### Bug Fixes

* **dev:** capture seeded Marta guest in seed script ([5d8a52b](https://github.com/mikelgmh/giltza/commit/5d8a52b0b033fc563efaf5b58eaf4b70da12aec2))
* **web:** keep approval switch row single-line in the access modal ([4549708](https://github.com/mikelgmh/giltza/commit/4549708601b60fed15914659243507ca27bc6720))


### Features

* **api:** approval request lifecycle, actionable notifications and managed HA automation ([5b708c2](https://github.com/mikelgmh/giltza/commit/5b708c2f19f1bb6f93d134658d45118ba625a390))
* **approvals:** add idempotent HA automation sync for guest saves ([9e73af3](https://github.com/mikelgmh/giltza/commit/9e73af349ea80a7cb8076095d0a06927d24abd5b))
* **console:** multi-select notify devices, Opening requests screen, guest pending states ([4376e6f](https://github.com/mikelgmh/giltza/commit/4376e6fff96c4999ba925ae6a457c35a181b0bf3))
* **db:** add requireApproval flag and open_requests table (sqlite+pg) ([fab0b09](https://github.com/mikelgmh/giltza/commit/fab0b09352ae8d4e1dec3e862b703cd412a2bd25))
* **demo:** approval lifecycle parity in the static demo mock ([cc29ed6](https://github.com/mikelgmh/giltza/commit/cc29ed65cace84d0604f0b00e7ad51f2d69f2a56))
* **guests:** allow multiple approval notification devices ([0338765](https://github.com/mikelgmh/giltza/commit/03387658cf7d5bfe7d4a99cebc1161e57ddf15e7))
* **web:** approval switch with notify-device picker, guest request flow and console pending list ([abe271e](https://github.com/mikelgmh/giltza/commit/abe271e1e52922cae0fd827f699cca4e19551746))

# [2.38.0](https://github.com/mikelgmh/giltza/compare/v2.37.0...v2.38.0) (2026-12-29)


### Bug Fixes

* **demo:** localize banner messages to the resolved UI language ([92287d6](https://github.com/mikelgmh/giltza/commit/92287d68b2187642f72112ab001dd11ff10b019c))


### Features

* **web:** add login link to guest header ([a173c02](https://github.com/mikelgmh/giltza/commit/a173c02faad414a802952fbf5db4349b659493a3))
* **web:** align root guest landing with guest page design ([74979ae](https://github.com/mikelgmh/giltza/commit/74979aec253e1283b9391ae1101a0f09b02ee5cb))

# [2.37.0](https://github.com/mikelgmh/giltza/compare/v2.36.0...v2.37.0) (2026-12-29)


### Features

* **demo:** prefill demo login credentials ([2672b42](https://github.com/mikelgmh/giltza/commit/2672b428bc135833656ae3570c22621dc87da5fb))

# [2.36.0](https://github.com/mikelgmh/giltza/compare/v2.35.1...v2.36.0) (2026-12-29)


### Bug Fixes

* **ci:** pin bun 1.5.0 and add github-pages environment (B1) ([5cfd5a3](https://github.com/mikelgmh/giltza/commit/5cfd5a34d281967a868b6636b637f02e55f0faa3))
* **demo:** block unparseable URLs and persist created demo credentials (B3, I1) ([5c3ed85](https://github.com/mikelgmh/giltza/commit/5c3ed859d226be994f825151d064269da58e21b1))
* **demo:** exclude the static demo from search indexing (M1) ([c0f614c](https://github.com/mikelgmh/giltza/commit/c0f614c3b8ddf7f85650b61edaf5a2311cdb5202))
* **demo:** give the demo its own PWA manifest and normalize BASE_URL (B2) ([038d332](https://github.com/mikelgmh/giltza/commit/038d3322eed9b08e47ba78cec202404c4f95df7b))
* **demo:** prefix prerendered logo URLs via BASE_URL fallback shim ([be77ef1](https://github.com/mikelgmh/giltza/commit/be77ef1eae519db8937f8524abca9279c6382c22))
* **demo:** set 404-shell slug on mount to keep hydration clean ([5765578](https://github.com/mikelgmh/giltza/commit/5765578f6c41509733e178edc87bd359020168ef))
* **demo:** skip-link first, passing badge contrast and banner lang (A1, A3, B1) ([73530dd](https://github.com/mikelgmh/giltza/commit/73530ddb7e509c01bbebae73a8a67ac6d8818a91)), closes [#main-content](https://github.com/mikelgmh/giltza/issues/main-content) [section#main-content](https://github.com/section/issues/main-content)


### Features

* **demo:** in-browser mock API interceptor with seeded fixtures ([2d6729c](https://github.com/mikelgmh/giltza/commit/2d6729cf003087528088de936442c3953a87586c))
* **demo:** static GitHub Pages config, layout and page wrappers ([4be3d94](https://github.com/mikelgmh/giltza/commit/4be3d94e200fb83f5386af6989f6c34cf1f21081))

## [2.35.1](https://github.com/mikelgmh/giltza/compare/v2.35.0...v2.35.1) (2026-12-29)


### Bug Fixes

* **web:** restore original border tokens ([65397e1](https://github.com/mikelgmh/giltza/commit/65397e14c49f4ef6dec091fcf686b72e5cd76a35))

# [2.35.0](https://github.com/mikelgmh/giltza/compare/v2.34.3...v2.35.0) (2026-12-28)


### Bug Fixes

* **api:** cap API request bodies at 64 KiB and bound open fields ([3baab93](https://github.com/mikelgmh/giltza/commit/3baab93dc7903bead657c61a2b5cf62f4a9ad072))
* **api:** make first device and passkey binds atomic per slug ([264be76](https://github.com/mikelgmh/giltza/commit/264be7651e4bf54c2614dc9bfab37e42aae6fa6d))
* **api:** require hard-to-guess custom guest slugs ([24ba428](https://github.com/mikelgmh/giltza/commit/24ba4283ee439ec2f16a9c5017b1a8acd446144d))
* **auth:** bind dev-admin bypass to effective loopback and drop add-on loopback-ingress trust ([05ad85a](https://github.com/mikelgmh/giltza/commit/05ad85a358bd275a695cd0e29e1dba9400f59531))
* **auth:** block public first-account claim and weak session secrets ([8ac05f8](https://github.com/mikelgmh/giltza/commit/8ac05f8b85f966023730f069f06d694f29d2fb65))
* **ci:** repair Dependabot config and add bun audit gate to tests ([1eac561](https://github.com/mikelgmh/giltza/commit/1eac5617d1e2202098326d20aa00e94b9fe6458d)), closes [hi#or-above](https://github.com/hi/issues/or-above)
* **db:** fail fast on init failure and bound SQLite busy waits ([26f703c](https://github.com/mikelgmh/giltza/commit/26f703cae3b09fe2d9427eef58c96d7cbb251c0d))
* **db:** order access logs deterministically to end same-second flakes ([7fb64de](https://github.com/mikelgmh/giltza/commit/7fb64de06a81b21f482b60b538c174b881e760bb))
* **db:** redact database credentials from logs and align schema defaults ([c1f06dc](https://github.com/mikelgmh/giltza/commit/c1f06dcb4f38a10789d36aa5f805fc98d2f84e8c))
* **deps:** bump astro to 7.5.4 and force patched transitive versions ([f3b0d27](https://github.com/mikelgmh/giltza/commit/f3b0d2736b17ed176117ff6eb86d50e26b2f345c))
* **docker:** publish 8099 in compose and clarify pg profile ([4825ea0](https://github.com/mikelgmh/giltza/commit/4825ea0c9a9df0b27afe5cd3eb98bf8012af71d2))
* **e2e:** foreground dev server and align change-password spec ([4027e0b](https://github.com/mikelgmh/giltza/commit/4027e0b3af23000048ff62e0b2834d2bf9f39335))
* **guests:** validate schedules on save and fail closed on invalid stored schedules ([b712757](https://github.com/mikelgmh/giltza/commit/b712757d332d26548a7b46449fb1d00fe784a3ba))
* **run:** supervise web and cron, forward TERM/INT with bounded drain ([25608ff](https://github.com/mikelgmh/giltza/commit/25608ff72daf60fdfe28f5ee5e0b00b2f64e5cfd))
* **web:** accessibility fixes for guest doors, modals and drawer (T24) ([db12813](https://github.com/mikelgmh/giltza/commit/db128133ec71207167f7aea0aec4e0bb352c093c))


### Features

* **api:** harden API tokens (T16) ([c0fd53f](https://github.com/mikelgmh/giltza/commit/c0fd53f5287d12a79792be78cc23482af867a4b7))
* **cron:** overlap guard and persisted heartbeat for expiry ticks ([7546fb1](https://github.com/mikelgmh/giltza/commit/7546fb159fa2b9d01e08d167c3bbd83068dfe61a))
* **db:** persist open idempotency records and add readiness ping ([032f158](https://github.com/mikelgmh/giltza/commit/032f158f48c380d7e8908264e57fb0c1d1e934db))
* **open:** Idempotency-Key replay with conflict detection inside the guest+entity lock ([f6ce291](https://github.com/mikelgmh/giltza/commit/f6ce291d1e527a80a07dfc970a93afdddf98ffb3))
* **status:** authenticated readiness from DB ping, cron heartbeat and HA probe ([b2d1a72](https://github.com/mikelgmh/giltza/commit/b2d1a7249e452b103474e13b36aee295ffb49a3b))
* **web:** add security headers and effective-URL HSTS (T12, T13) ([e43d189](https://github.com/mikelgmh/giltza/commit/e43d18910ce779ffc003e21b471390146cce241f))
* **web:** per-tap idempotency key, aligned open timeout and check-your-door state ([8dd2b20](https://github.com/mikelgmh/giltza/commit/8dd2b20dfd38feea65563bc3c13396f5c613d71b))
* **web:** warn single-instance deployment in setup wizard ([368f26c](https://github.com/mikelgmh/giltza/commit/368f26c0672b839a64af8604fdbad685515e45f5))

## [2.34.3](https://github.com/mikelgmh/giltza/compare/v2.34.2...v2.34.3) (2026-12-28)


### Bug Fixes

* **web:** apply activity filters automatically without refresh ([9283d05](https://github.com/mikelgmh/giltza/commit/9283d05f220c86104c5b4dc037bfcaac311dda12))

## [2.34.2](https://github.com/mikelgmh/giltza/compare/v2.34.1...v2.34.2) (2026-12-28)


### Bug Fixes

* **web:** animate sent and error guest opens in green and red ([9ada7a4](https://github.com/mikelgmh/giltza/commit/9ada7a4dfa1af8e514cb15469e54d4c0fb0b541e))

## [2.34.1](https://github.com/mikelgmh/giltza/compare/v2.34.0...v2.34.1) (2026-12-28)


### Bug Fixes

* **web:** require current password to enroll an admin passkey ([3948888](https://github.com/mikelgmh/giltza/commit/39488884ce122fe68ed6edb469b61fd3528d362e))

# [2.34.0](https://github.com/mikelgmh/giltza/compare/v2.33.1...v2.34.0) (2026-12-28)


### Features

* **web:** add admin passkey and Pocket ID sign-in ([b292691](https://github.com/mikelgmh/giltza/commit/b29269151301b7bf9967252bb8c5bb8f83bd6538))

## [2.33.1](https://github.com/mikelgmh/giltza/compare/v2.33.0...v2.33.1) (2026-12-28)


### Bug Fixes

* **security:** link additional devices by assertion only, no new passkey saved ([aa5a787](https://github.com/mikelgmh/giltza/commit/aa5a787f84d36b7f5451b273357288aac5c23f4c))

# [2.33.0](https://github.com/mikelgmh/giltza/compare/v2.32.4...v2.33.0) (2026-12-28)


### Features

* **security:** add opt-in WebAuthn passkeys for guest accesses ([60c30ea](https://github.com/mikelgmh/giltza/commit/60c30ea4e8aa69e79ab6e4106954f6ed39c54369))

## [2.32.4](https://github.com/mikelgmh/giltza/compare/v2.32.3...v2.32.4) (2026-12-28)


### Bug Fixes

* **web:** discovery categories as outline chips with filled selection ([bb288d7](https://github.com/mikelgmh/giltza/commit/bb288d7021789c0a7c5f4f4b0c12c556dac11835))

## [2.32.3](https://github.com/mikelgmh/giltza/compare/v2.32.2...v2.32.3) (2026-12-28)


### Bug Fixes

* **pwa:** per-guest manifest so home-screen installs open the invitation URL ([e0d9005](https://github.com/mikelgmh/giltza/commit/e0d9005254829f56a2b126863ca9ec3aef7e3dda))

## [2.32.2](https://github.com/mikelgmh/giltza/compare/v2.32.1...v2.32.2) (2026-12-28)


### Bug Fixes

* **guest:** restore guest-card hook and rise entrance for door cards ([11f35be](https://github.com/mikelgmh/giltza/commit/11f35bedf0d81552d5f556a3b5057dc337bc068d))

## [2.32.1](https://github.com/mikelgmh/giltza/compare/v2.32.0...v2.32.1) (2026-12-28)


### Bug Fixes

* **pwa:** root-absolute app icon for iOS home screen and geo notice inside the invitation card ([d32bd68](https://github.com/mikelgmh/giltza/commit/d32bd682ec09cfe0b996c8a0a783fce4bccafa66))

# [2.32.0](https://github.com/mikelgmh/giltza/compare/v2.31.2...v2.32.0) (2026-12-28)


### Features

* **guest:** full guest screen redesign, UTC timestamp parsing fix and opaque PWA icons ([e9a6237](https://github.com/mikelgmh/giltza/commit/e9a623798521b6f2b3d9b374cc6cfca870cf065e))

## [2.31.2](https://github.com/mikelgmh/giltza/compare/v2.31.1...v2.31.2) (2026-12-28)


### Bug Fixes

* **test:** tolerate subpixel Y delta between activity date inputs in CI ([baef405](https://github.com/mikelgmh/giltza/commit/baef405c466f353e35a06dc615a2f24a491c9463))

## [2.31.1](https://github.com/mikelgmh/giltza/compare/v2.31.0...v2.31.1) (2026-12-28)


### Bug Fixes

* **web:** seamless slug focus and single bind-state chip in the access table ([350e3ac](https://github.com/mikelgmh/giltza/commit/350e3ac8283dfa41b2516f1be4c78f0d91e2f1d7)), closes [#guest-custom-slug](https://github.com/mikelgmh/giltza/issues/guest-custom-slug)

# [2.31.0](https://github.com/mikelgmh/giltza/compare/v2.30.0...v2.31.0) (2026-12-28)


### Features

* **guests:** unified editable link URL, waiting dialog on reissue, live bind countdowns ([db80db5](https://github.com/mikelgmh/giltza/commit/db80db5c64306a7fe8378f0f874fede57aab4b1b))

# [2.30.0](https://github.com/mikelgmh/giltza/compare/v2.29.0...v2.30.0) (2026-12-28)


### Features

* **security:** single-card grouped buckets table with sticky limiter headers ([7b28dd2](https://github.com/mikelgmh/giltza/commit/7b28dd239cc2363c8de441e63fa7bb22e3125e9e))

# [2.29.0](https://github.com/mikelgmh/giltza/compare/v2.28.0...v2.29.0) (2026-12-28)


### Features

* **security:** live rate-limit panel with bucket snapshots and unblock ([834e9d2](https://github.com/mikelgmh/giltza/commit/834e9d2b3aeac623930e1ff6b64a60993f320224))

# [2.28.0](https://github.com/mikelgmh/giltza/compare/v2.27.0...v2.28.0) (2026-12-28)


### Bug Fixes

* **ci:** include custom-link route in OpenAPI spec test and open mobile drawer in activity pagination e2e ([ac1eec2](https://github.com/mikelgmh/giltza/commit/ac1eec2d37604ad65e7d9e88bcf5f8d3c9c09a23))


### Features

* **guests:** personalised links, 5-minute first-bind window and global rate-limit budgets ([337beb3](https://github.com/mikelgmh/giltza/commit/337beb3a9724bbc6974f2fcccb4a6e24e2845648))

# [2.27.0](https://github.com/mikelgmh/giltza/compare/v2.26.0...v2.27.0) (2026-12-28)


### Features

* **web:** mobile drawer navigation, integrated search and condensed responsive tables ([e2eb35a](https://github.com/mikelgmh/giltza/commit/e2eb35a528cd5facba6e0e2500b64016b911623d))

# [2.26.0](https://github.com/mikelgmh/giltza/compare/v2.25.0...v2.26.0) (2026-12-28)


### Features

* **api:** programmatic API v1 with tokens, Scalar docs, MCP server and dev seed ([ac8fef1](https://github.com/mikelgmh/giltza/commit/ac8fef1c2c5d6070b225ba60496f71c25fcfd5c1))

# [2.25.0](https://github.com/mikelgmh/giltza/compare/v2.24.1...v2.25.0) (2026-12-28)


### Features

* **auth:** POST /auth/change-password with session rotation and shared login rate-limit ([8bba71d](https://github.com/mikelgmh/giltza/commit/8bba71d885194b52f04da9a52ad9a4aa4a35b739))
* **web:** admin account section in Ajustes and sign-out in sidebar/topbar (standalone only) ([3aef14f](https://github.com/mikelgmh/giltza/commit/3aef14fa5d240b021f5a8844123f036e3a170a1c))
* **web:** complete vue-shadcn redesign with Home and Data pages, command palette and 9 languages ([93d6961](https://github.com/mikelgmh/giltza/commit/93d6961db454fe35bd28c2a365c480076eee3e1f)), closes [#1565c0](https://github.com/mikelgmh/giltza/issues/1565c0)

## [2.24.1](https://github.com/mikelgmh/giltza/compare/v2.24.0...v2.24.1) (2026-12-25)


### Bug Fixes

* **form:** add scroll-padding-block to the nested limits list so revealed fields keep the full focus ring ([6943f6c](https://github.com/mikelgmh/giltza/commit/6943f6c707a9e76cb4f954d369e537c55e0abe3d))
* **form:** drop base-select for classic selects with background chevron in create modal ([db49fb3](https://github.com/mikelgmh/giltza/commit/db49fb3863397a720870e7679c3c2f48cacd4b3b))
* **form:** give the focus ring room inside scroll panels so it is not clipped ([7a58545](https://github.com/mikelgmh/giltza/commit/7a585455803cd5b864ba297d302270577ccd72e0))

# [2.24.0](https://github.com/mikelgmh/giltza/compare/v2.23.0...v2.24.0) (2026-12-25)


### Bug Fixes

* **a11y:** clear a door's limit error when it is deselected (D) ([97bc950](https://github.com/mikelgmh/giltza/commit/97bc950e0269816bce7d2638a24df9f6c08b1531))
* **a11y:** Escape with an open select picker only closes the picker (A) ([528e156](https://github.com/mikelgmh/giltza/commit/528e1562329437532e1b08fea6a15507bb2c7890))
* **a11y:** focused picker option gets an inset primary ring instead of a near-white tint (C) ([5b3ed18](https://github.com/mikelgmh/giltza/commit/5b3ed18d37c4a27ba21ce224fcfad138ce3ee884))
* **a11y:** geo search Escape closes only its results, without bubbling to the dialog trap ([eff1c32](https://github.com/mikelgmh/giltza/commit/eff1c323fa0d4cf46e574e2aa7f8dc3291abd02c))
* **a11y:** Tab reveals focus and continues in DOM order from tabindex=-1 targets (B) ([35b7018](https://github.com/mikelgmh/giltza/commit/35b7018efcf634c819f0e7bdec32114708eddaf6))
* **form:** align modal field labels and normalize field heights ([6dd0006](https://github.com/mikelgmh/giltza/commit/6dd00060e0c906ed0ee91252c4fa3ffce5cab4ec))
* **form:** preselect a door only when there is exactly one device (T7) ([df08846](https://github.com/mikelgmh/giltza/commit/df088469181aed0a2e8221dc56655c68b2600406))
* **form:** scroll the panel to the invalid field and its error on validation (T2) ([96436bb](https://github.com/mikelgmh/giltza/commit/96436bbc079f7c934f292d2a2dcca98d270d3b51))
* **form:** snapshot and return-focus on duplicate open (T3) ([cdfeb44](https://github.com/mikelgmh/giltza/commit/cdfeb443251ed723fad1b2773eafa72dea561b26))
* **geo:** reject empty coordinates instead of creating the access at 0,0 (T1) and tolerate number values (T4) ([59c4363](https://github.com/mikelgmh/giltza/commit/59c4363e88db19b010c9e4a3df1bc0f89c772b88))


### Features

* **form:** 44px mobile toggles, short schedule summary, selected chips and bounded limits (T8) ([2e26b30](https://github.com/mikelgmh/giltza/commit/2e26b30816cbf0ccd644229685977be6b349c2f5))
* **form:** accumulate all field errors with a linked error summary header (T9) ([e7028db](https://github.com/mikelgmh/giltza/commit/e7028db9cbb22c9fc26e2f90155234cad3dcce8a))
* **form:** animate advanced subpanels and field errors on entry ([c6632cf](https://github.com/mikelgmh/giltza/commit/c6632cf11d7f663175ed777b208871b1123fd1c8))
* **form:** bound the device list with its own scroll and a search filter ([3546d5a](https://github.com/mikelgmh/giltza/commit/3546d5ab4f6d781c5af77a347f6103ac798b6ef2))
* **form:** expose full select values via title and verify unclipped picker (selects verdict) ([cd5371b](https://github.com/mikelgmh/giltza/commit/cd5371b6414faaebb9b324a9d7ae653ba35f9278))
* **form:** fixed footer with Cancel button and honest advanced summaries (T6) ([9dd15c3](https://github.com/mikelgmh/giltza/commit/9dd15c311a8fda37d60641385d2675ac6953fd2f))
* **form:** style modal selects with customizable-select progressive enhancement ([8b03d81](https://github.com/mikelgmh/giltza/commit/8b03d81f9636c2b835fe78cadccc9b2d952c38ad))

# [2.23.0](https://github.com/mikelgmh/giltza/compare/v2.22.0...v2.23.0) (2026-12-25)


### Features

* **home:** standalone root is the guest landing, admin login moves to /login ([360d076](https://github.com/mikelgmh/giltza/commit/360d076287a25110c30e17168ef766e33b9716aa))

# [2.22.0](https://github.com/mikelgmh/giltza/compare/v2.21.1...v2.22.0) (2026-12-25)


### Bug Fixes

* **auth:** b1 fail-closed session secret (never empty or placeholder) ([56a8c39](https://github.com/mikelgmh/giltza/commit/56a8c3978b03f3cacd173c6ea03cbdc39b15f20d))
* **auth:** B1 legacy migration only against stored HA URL with proven admin ([1245497](https://github.com/mikelgmh/giltza/commit/1245497c5fbb9f7462e476080517ad0d80cfeb41))
* **auth:** b2 real logout revocation via durable session denylist ([f29e845](https://github.com/mikelgmh/giltza/commit/f29e84550dd13d0a3a61c00c3f11ad319c6e8536))
* **auth:** M1 migration-scoped session (create-account only, short TTL) ([befa903](https://github.com/mikelgmh/giltza/commit/befa90383c1b34615c471cc9e536e98178860941))
* **auth:** M3 login rate-limit uses trusted-proxy client IP and resets on success ([045f433](https://github.com/mikelgmh/giltza/commit/045f43339404c92200a02aeaf50ae9b909794af4))
* **db:** B2 atomic singleton for the local administrator account ([dadb021](https://github.com/mikelgmh/giltza/commit/dadb021aca0f0b6df6ac8486e0c9a388298e7ffd))
* **db:** b3 pre-warm local-account dummy hash at startup ([495c42a](https://github.com/mikelgmh/giltza/commit/495c42a9bcabb1d856617464a2a6a75ae61856e7))
* **setup:** M4 redact anonymous setup values to the wizard minimum ([eeae690](https://github.com/mikelgmh/giltza/commit/eeae690308a7f2856b3771cf3790b361d9391625))


### Features

* **auth:** local admin account store (scrypt) for standalone mode ([6c1402e](https://github.com/mikelgmh/giltza/commit/6c1402e0426660a0ba99a91cdbebd6c69b623fff))
* **auth:** local login + legacy HA migration and wizard-side account creation (server) ([36ee639](https://github.com/mikelgmh/giltza/commit/36ee639c819f7b48c527ea7df5e639f3ec1f9504))
* **auth:** wizard step 1 persists local account, step 2 HA under local session ([e69966e](https://github.com/mikelgmh/giltza/commit/e69966ef5065ba976c5e9f0c58f10bf8d01cea1e))
* **web:** local login, create-account gate and wizard account fields ([5b1a809](https://github.com/mikelgmh/giltza/commit/5b1a809a25821448f7429bad4f70002e288c78b5))

## [2.21.1](https://github.com/mikelgmh/giltza/compare/v2.21.0...v2.21.1) (2026-12-25)


### Bug Fixes

* **web:** 16px text fields on mobile to stop iOS focus zoom ([26f1f87](https://github.com/mikelgmh/giltza/commit/26f1f87fbcaea95869332f00f0b9bcba12172bd5))

# [2.21.0](https://github.com/mikelgmh/giltza/compare/v2.20.4...v2.21.0) (2026-12-25)


### Features

* **web:** add skill-guided entrance and press animations ([404ee71](https://github.com/mikelgmh/giltza/commit/404ee7132ee77e32a6b3cf382e0dfc12e8b399f5))

## [2.20.4](https://github.com/mikelgmh/giltza/compare/v2.20.3...v2.20.4) (2026-12-25)


### Bug Fixes

* **guest:** end fill 4px past knob right edge for symmetric gap ([782915d](https://github.com/mikelgmh/giltza/commit/782915d84031d917e11cffcf0d493b5a73a86ccd))

## [2.20.3](https://github.com/mikelgmh/giltza/compare/v2.20.2...v2.20.3) (2026-12-25)


### Bug Fixes

* **guest:** stop desktop knob focus ring clipping at track bottom ([911bb83](https://github.com/mikelgmh/giltza/commit/911bb831eb68665647f5c47d1061d92ea1d9f1f0))

## [2.20.2](https://github.com/mikelgmh/giltza/compare/v2.20.1...v2.20.2) (2026-12-25)


### Bug Fixes

* **guest:** two-layer knob focus ring clears 3:1 in light ([46333a8](https://github.com/mikelgmh/giltza/commit/46333a86d3bec2c782ada1dcc49278c821244b82))

## [2.20.1](https://github.com/mikelgmh/giltza/compare/v2.20.0...v2.20.1) (2026-12-25)


### Bug Fixes

* **guest:** single-surface knob, no halo target ring ([e3dfe3e](https://github.com/mikelgmh/giltza/commit/e3dfe3eacddf8718a5feb4f8fb36bdcae2139b53))

# [2.20.0](https://github.com/mikelgmh/giltza/compare/v2.19.0...v2.20.0) (2026-12-25)


### Bug Fixes

* **guest:** color heredado --foreground en dark para h1 y tarjetas ([06cba8a](https://github.com/mikelgmh/giltza/commit/06cba8a061f5459b04d5e5c2a5e93963fe378078)), closes [#10161F](https://github.com/mikelgmh/giltza/issues/10161F) [#1A2431](https://github.com/mikelgmh/giltza/issues/1A2431)
* **guest:** glare en pausa con el slider enfocado o en arrastre ([4a45a18](https://github.com/mikelgmh/giltza/commit/4a45a184f16e14790615f1a02b39222d8539b971))
* **guest:** knob distinguible del relleno en claro y oscuro ([f2ce0f6](https://github.com/mikelgmh/giltza/commit/f2ce0f630538baf832ed0d04a64c541ffa205515))


### Features

* **guest:** glare clasico sobre Desliza para abrir ([ee178ac](https://github.com/mikelgmh/giltza/commit/ee178ac988ce50b1968a1abd1dbe7ed9c2b04d2c))

# [2.19.0](https://github.com/mikelgmh/giltza/compare/v2.18.1...v2.19.0) (2026-12-25)


### Features

* **activity:** expose filtered total count header for pagination ([73f8553](https://github.com/mikelgmh/giltza/commit/73f8553a3f7f75e4e49d06ea57f5ed50949636ba))
* **web:** numbered pagination for activity log ([59c94ef](https://github.com/mikelgmh/giltza/commit/59c94ef4344feadbeb960a86a27c5f6f09393684))
* **web:** wire activity pagination to X-Total-Count header ([35bf86e](https://github.com/mikelgmh/giltza/commit/35bf86e14e8575d611c1d1c94008eb22cc81859d))

## [2.18.1](https://github.com/mikelgmh/giltza/compare/v2.18.0...v2.18.1) (2026-12-25)


### Bug Fixes

* **web:** keep long mobile names clear of the status pill (T-D) ([2c96697](https://github.com/mikelgmh/giltza/commit/2c966974cec06e77cd08bc9b11a0ae67811c4b1a))
* **web:** keep people-table cells in table layout at every width ([e42935a](https://github.com/mikelgmh/giltza/commit/e42935a60bd942d527dafed0b8bc5a3da2faae3c))
* **web:** keep table headers available at <=700px (1.3.1 pattern A) ([795b756](https://github.com/mikelgmh/giltza/commit/795b75617a4897a270b04ad32b74e452b1878c14))
* **web:** show long guest names fully on mobile (wrap + title) ([48d2036](https://github.com/mikelgmh/giltza/commit/48d20362122f0b5b726b49acfa9ebb38d648b814))
* **web:** stop activity header/filters squeezing and gluing ([6d6298b](https://github.com/mikelgmh/giltza/commit/6d6298b027a05a987a6bab831ec9c2e70f7444e3))
* **web:** wrap header toolbars/banners and fit mobile nav+metrics at 320px ([51e204b](https://github.com/mikelgmh/giltza/commit/51e204bdfbef5ae9e38330c9448711048294b09b))

# [2.18.0](https://github.com/mikelgmh/giltza/compare/v2.17.3...v2.18.0) (2026-12-25)


### Bug Fixes

* **a11y:** contraste AA en textos informativos y bordes de input (A01) ([6f4d567](https://github.com/mikelgmh/giltza/commit/6f4d5675e37ff7d258d0e0ab0282859d6ac43b68))
* **a11y:** escala tipografica minima 11px en texto informativo (A02) ([f8aac53](https://github.com/mikelgmh/giltza/commit/f8aac53c344f0e3f455d1e8f214a54ef394b9d50))
* **a11y:** prefers-reduced-motion en CSS y guardas JS (Y02) ([bda4c36](https://github.com/mikelgmh/giltza/commit/bda4c36e8b09e8fbfe787e7bd4adcfd0c40473de))
* **guest:** aria-busy/disabled on slider knob while opening (R2) ([8421424](https://github.com/mikelgmh/giltza/commit/8421424e37ddfacfb5de1c10057cf1ca77bc868e))
* **guest:** conformant slider fill and two-layer label (R1) ([fba7d21](https://github.com/mikelgmh/giltza/commit/fba7d21154ddff9460d8ba762e651f7af748cfc3))
* **guest:** distinguish load failures from invalid link with retry (G01) ([c96e73a](https://github.com/mikelgmh/giltza/commit/c96e73a9d94fb06926e6718329a594c5253f914e))
* **guest:** neutral tone for slider cancel/timeout messages (R4) ([807614a](https://github.com/mikelgmh/giltza/commit/807614a00ede1d0de11466f66a1fa2b9b3f82384))
* **guest:** page-level expiry label, {m} literal and today22 rollover (G09) ([5f64d6b](https://github.com/mikelgmh/giltza/commit/5f64d6b3062bfc411afe55b4c156332d90ee38d4))
* **guest:** slider cancel button minimum height (R5) ([cfc83f7](https://github.com/mikelgmh/giltza/commit/cfc83f74e36bd2210ee6aeff1b518201293e04db))
* **guest:** vibrate only on verified success or failure (R3) ([2a3b7ff](https://github.com/mikelgmh/giltza/commit/2a3b7ffc5975d95a8190fb148979ef23a9cc0975))
* **mobile:** viewport dvh con fallback y zonas seguras (Y01) ([186a6cd](https://github.com/mikelgmh/giltza/commit/186a6cd21785b5c6763e3a98361848ec4f748666))
* **web:** localize region/map names, title, lang button and login h1 ([da8ea49](https://github.com/mikelgmh/giltza/commit/da8ea492a99231bf843367ff7a9e234847c30660))
* **web:** visible focus on search boxes, 24px targets, drop ⌘K hint ([434959e](https://github.com/mikelgmh/giltza/commit/434959eb150969176a0cfcd74c3462cfe1a7507d))


### Features

* **activity:** diagnosable activity endpoint with filters, pagination, CSV export (B03) ([a1195a3](https://github.com/mikelgmh/giltza/commit/a1195a3a39d6bc733729b726af30ec5ebb7bd355))
* **admin:** A11-B advanced collapsed sections with live summaries; save errors auto-open their section and focus the field; zero payload change ([3f3d1da](https://github.com/mikelgmh/giltza/commit/3f3d1daa13b55f580b3e5e221d3d760aa6981e2a))
* **admin:** advanced per-device service payload field (B10 client) ([9218d71](https://github.com/mikelgmh/giltza/commit/9218d7137d7dc2341d05d7279d27a63fa31048a1))
* **admin:** diagnosable activity view — filters, search, CSV export (B03 client) ([d9df51e](https://github.com/mikelgmh/giltza/commit/d9df51e1f132da4775b833083924b103dc9ffc3d))
* **admin:** discovery domain filters with server counts (B09 client) ([333dab7](https://github.com/mikelgmh/giltza/commit/333dab744bc796a7021cb8629f1160963a8b6f81))
* **admin:** download QR SVG and scoped QR print (S02) ([c1e95bb](https://github.com/mikelgmh/giltza/commit/c1e95bbfcb805505fad92fa3f449ae20ef2218fb))
* **admin:** duplicate guest into a fresh create form (A10) ([e8a7f79](https://github.com/mikelgmh/giltza/commit/e8a7f7910a06988ee308d7f85b845b4fee42e06c))
* **admin:** first-use paths to device discovery (A07) ([2c53d5a](https://github.com/mikelgmh/giltza/commit/2c53d5a47252d708945d307a4a5e556e9f4b56fc))
* **admin:** open share QR right after creating a guest (S01) ([ba62c17](https://github.com/mikelgmh/giltza/commit/ba62c171527d2f0472af31aeb1bf1c918bf9b2aa))
* **admin:** paint guest accessStatus with localized pills and filters (A06 client) ([04f298d](https://github.com/mikelgmh/giltza/commit/04f298d653485a5153a69e90f25d675c12869f85))
* **admin:** pill Caducada separada de Revocado en filas y filtros (A05) ([b60888d](https://github.com/mikelgmh/giltza/commit/b60888d8d0795918d8372bdefb49da3693f2f3ff))
* **admin:** trust sweep — generic profile, localized relation, double-token note (A08) ([b5c201d](https://github.com/mikelgmh/giltza/commit/b5c201dc76e535edce36ef77cca2210917388950))
* **admin:** typed toast with success auto-dismiss (S04) ([278a9ac](https://github.com/mikelgmh/giltza/commit/278a9ac46000fc970c0af0b9c55b70af6ef21084))
* **audit:** persist motive code + device label with strict migration (B01/B02) ([0549778](https://github.com/mikelgmh/giltza/commit/0549778c7ce087f8bfb85f97b6f97d105e81b52f))
* **devices:** optional per-device service payload + script/valve/input_button (B10) ([c1a70ee](https://github.com/mikelgmh/giltza/commit/c1a70eebf691d5b873196647c2f65ce597b5e4d0))
* **discover:** additive total + per-domain counts for console filters (B09) ([c6d712e](https://github.com/mikelgmh/giltza/commit/c6d712e6238691cb95eb2c2160175901f2617882))
* **geo:** separate GPS imprecision as gps_inaccurate from outside_area (A09) ([2212262](https://github.com/mikelgmh/giltza/commit/22122625cb09abfc3cbb55a7bb5c179b403fb92b))
* **guest:** APG keyboard-operable slide-to-open slider (G04) ([0cb38d4](https://github.com/mikelgmh/giltza/commit/0cb38d4112424ec3ae0802538c4765f7574adbec))
* **guest:** brand link accessible name (G13) ([12413f0](https://github.com/mikelgmh/giltza/commit/12413f039f0b0aa72f0d2286949457662037168b))
* **guest:** consume server accessStatus for status screens (A06) ([64ccf9a](https://github.com/mikelgmh/giltza/commit/64ccf9a0370e7c6e4740652f03a973de30270049))
* **guest:** copy message for admin on taken screen (G10) ([f95ea52](https://github.com/mikelgmh/giltza/commit/f95ea52d8971ee7f76aa672fafb7e78c0e8fe22e))
* **guest:** expose domain/service per entity in access contract (G07) ([ba2c4a8](https://github.com/mikelgmh/giltza/commit/ba2c4a845c7d436f8fdfc8b2a398398feac78f27))
* **guest:** focus trap for geo alertdialog (G12) ([a1e6d1e](https://github.com/mikelgmh/giltza/commit/a1e6d1ef31084f3f14d740f6bed21f0ea836bd08))
* **guest:** honest per-door open result messages (G03) ([bb21389](https://github.com/mikelgmh/giltza/commit/bb21389566fe1c93191de43471d0db98b9e425e3))
* **guest:** imprecise GPS dialog with fresh retry (A09) ([3439466](https://github.com/mikelgmh/giltza/commit/343946604d6f1162d99a87cff548dc1f17a45690))
* **guest:** install prompt after first bind (P02) ([07e2858](https://github.com/mikelgmh/giltza/commit/07e28586d1c35b3f5bdd62b4dfa176d45813f18b))
* **guest:** live regions and password field error association (G06) ([19907bb](https://github.com/mikelgmh/giltza/commit/19907bb94afabaeaa5ec72b0d03470a16c2e4f8f))
* **guest:** refresh access state on focus/visibility/online (G02) ([625b945](https://github.com/mikelgmh/giltza/commit/625b945ef3e4d5e5d9ecc5df84fbc10462dcad32))
* **guest:** show/hide toggle for multi-device password (G11) ([07fa871](https://github.com/mikelgmh/giltza/commit/07fa871a50622204d3cf013c72b747a790915a95))
* **guest:** slider lifecycle focus cancel timeout haptics fill (G05) ([af78608](https://github.com/mikelgmh/giltza/commit/af7860896f5dcc2e99b7ef27d12dda0c98b78996))
* **guests:** server-derived accessStatus with declared precedence (A06) ([0b14a28](https://github.com/mikelgmh/giltza/commit/0b14a282b7b39f091dee6cdadcb2aff6f1b279d9))
* **guest:** trust server verified/verification for open outcome (G03-B05) ([a94c503](https://github.com/mikelgmh/giltza/commit/a94c5031ff60bfc11dc0e34737bfa00137682564))
* **ha:** fine-grained HA error codes in audit log, generic guest error (B06) ([e95b577](https://github.com/mikelgmh/giltza/commit/e95b577852dfbc0bfa3c65959a6ac43de0dbec95))
* **ha:** verified opening by domain with safe degradation (B05) ([7f26fb9](https://github.com/mikelgmh/giltza/commit/7f26fb95db43e2e73374276c8f16b82f8cd745d1))
* **notify:** admin notifications via HA with anti-spam dedupe (B08) ([6b267fd](https://github.com/mikelgmh/giltza/commit/6b267fd1151632a96d8c807d634aa1d56091bd7e))
* **open:** serialize per guest+entity to close the limit race (B11) ([58611ca](https://github.com/mikelgmh/giltza/commit/58611cab77a11a8454838faa3188ecf87e7ea030))
* **ui:** dark primera pasada solo invitada con logo variante (C04) ([b338a00](https://github.com/mikelgmh/giltza/commit/b338a001e7fc4de6a6835dc4daec69ee4a30c2fc))
* **ui:** G08 consume domain G07 sin derivar del entity_id (cierra TEMP-G07) ([e06c7bf](https://github.com/mikelgmh/giltza/commit/e06c7bf63e4db377e0aecd75aca85fe549794d9d))
* **ui:** mapeo dominio/estado a etiqueta ES, icono y tono (G08) ([e3179be](https://github.com/mikelgmh/giltza/commit/e3179be9ca3ddda230d2c3728c996e8bc4197e8c))
* **web:** accessible geo map with position announcements ([711e247](https://github.com/mikelgmh/giltza/commit/711e247338ae72adef8cf7c6b5bf41df1762779b))
* **web:** add shared modal focus trap for admin dialogs ([c47ca4a](https://github.com/mikelgmh/giltza/commit/c47ca4a8daa9a9c56111f91576efbd8403664bdc))
* **web:** APG selection semantics and row-menu keyboard support ([650219c](https://github.com/mikelgmh/giltza/commit/650219c6c2d50053c97bf06a0242dba8005aa8e4))
* **web:** associate admin form errors with their fields ([7959b8d](https://github.com/mikelgmh/giltza/commit/7959b8ddafc640977d13fd0b7a7ff616ce6db872))
* **web:** dedicated G08 presentation for script/valve/input_button (B10 domains) ([89ca0e8](https://github.com/mikelgmh/giltza/commit/89ca0e88b35765125f7138ee1ad368c871626ff5))
* **web:** PWA manifest icons and passthrough service worker (P01) ([ac8ee9e](https://github.com/mikelgmh/giltza/commit/ac8ee9e832bba416d2b00425a1c136bc715694ce))
* **web:** real semantic people table with 320px reflow ([13a3309](https://github.com/mikelgmh/giltza/commit/13a33092caacce0d6b58287ee19e6e75f2fd013a))
* **web:** reusable native share primitive with clipboard fallback (S03) ([8bcf2ae](https://github.com/mikelgmh/giltza/commit/8bcf2ae4c4466c8118a803fea7ae8f2e245186a1))

## [2.17.3](https://github.com/mikelgmh/giltza/compare/v2.17.2...v2.17.3) (2026-12-05)


### Bug Fixes

* **guest:** show spinner in slider knob while opening ([74920d9](https://github.com/mikelgmh/giltza/commit/74920d97e33d256433129466b85b6cb300ee73c2))

## [2.17.2](https://github.com/mikelgmh/giltza/compare/v2.17.1...v2.17.2) (2026-12-05)


### Bug Fixes

* **guest:** disable open button with countdown after rate limit ([199eba0](https://github.com/mikelgmh/giltza/commit/199eba04a1a1020a56224b8030d9ee77067ca701))

## [2.17.1](https://github.com/mikelgmh/giltza/compare/v2.17.0...v2.17.1) (2026-12-05)


### Bug Fixes

* **db:** repair readonly database and surface failed migrations ([bf9b58e](https://github.com/mikelgmh/giltza/commit/bf9b58e87fb49c8042409d9eba39182a3c92ac9a))

# [2.17.0](https://github.com/mikelgmh/giltza/compare/v2.16.0...v2.17.0) (2026-12-05)


### Features

* **web:** add place search to geo picker and center map on pick ([022baf7](https://github.com/mikelgmh/giltza/commit/022baf7a271d79ff813f6fb52435bcc38528286d))

# [2.16.0](https://github.com/mikelgmh/giltza/compare/v2.15.0...v2.16.0) (2026-12-05)


### Features

* **admin:** clarify per-device use limit and reset in access dialog ([d97bc53](https://github.com/mikelgmh/giltza/commit/d97bc536aef3eed84967b062db41368f4fab97c9))

# [2.15.0](https://github.com/mikelgmh/giltza/compare/v2.14.1...v2.15.0) (2026-12-05)


### Features

* **access:** per-entity usage windows with daily and weekly reset ([721b7b7](https://github.com/mikelgmh/giltza/commit/721b7b7f252ed8739b9e6500084b29eca5cd34b7))

## [2.14.1](https://github.com/mikelgmh/giltza/compare/v2.14.0...v2.14.1) (2026-12-05)


### Bug Fixes

* **health:** allow cross-origin reads of public health endpoint ([20a6637](https://github.com/mikelgmh/giltza/commit/20a66373d9c6c8e57fe9ecf067c0b84b16768908))

# [2.14.0](https://github.com/mikelgmh/giltza/compare/v2.13.0...v2.14.0) (2026-12-05)


### Features

* **health:** public reachability check with banner in home and settings ([5e8a916](https://github.com/mikelgmh/giltza/commit/5e8a916bf0d43ec5c6b6851d9e5a3ae33c4f058b))
* **settings:** suggest observed reverse proxy for trusted proxies ([c35b9a1](https://github.com/mikelgmh/giltza/commit/c35b9a16a3a3efafbf394303d57b02d6873025e6))

# [2.13.0](https://github.com/mikelgmh/giltza/compare/v2.12.4...v2.13.0) (2026-12-05)


### Features

* **settings:** manage trusted proxies from app settings and wizard, no restart needed ([97a4666](https://github.com/mikelgmh/giltza/commit/97a4666b9e997887f9a4aa79784744599d79640a))

## [2.12.4](https://github.com/mikelgmh/giltza/compare/v2.12.3...v2.12.4) (2026-12-05)


### Bug Fixes

* **security:** read trusted proxies from add-on options too ([448489c](https://github.com/mikelgmh/giltza/commit/448489ce53feed418a75eb52798c2fb11e590101))

## [2.12.3](https://github.com/mikelgmh/giltza/compare/v2.12.2...v2.12.3) (2026-12-05)


### Bug Fixes

* **security:** close auth gaps, harden sessions, cookies, limits and container ([ea0d406](https://github.com/mikelgmh/giltza/commit/ea0d40608450f7af880c518dd9d0e2c523d36980))

## [2.12.2](https://github.com/mikelgmh/giltza/compare/v2.12.1...v2.12.2) (2026-12-05)


### Bug Fixes

* **admin:** coerce usage limit to string before trim, surface validator errors ([86bab0b](https://github.com/mikelgmh/giltza/commit/86bab0bbf3d4f92ff4b2fb74af305e395abe76b3))

## [2.12.1](https://github.com/mikelgmh/giltza/compare/v2.12.0...v2.12.1) (2026-12-05)


### Bug Fixes

* **admin:** align per-device usage limit inline with device checkbox ([7ff4ecf](https://github.com/mikelgmh/giltza/commit/7ff4ecfe39690b90f54c3f81240b9fc67135e66d))

# [2.12.0](https://github.com/mikelgmh/giltza/compare/v2.11.0...v2.12.0) (2026-12-05)


### Features

* **access:** per-entity usage limits with backend enforcement ([ddb6712](https://github.com/mikelgmh/giltza/commit/ddb67126e4e6af2e7becefef41459222e52ea14e))

# [2.11.0](https://github.com/mikelgmh/giltza/compare/v2.10.0...v2.11.0) (2026-12-05)


### Features

* **i18n:** default to English with Spanish only for es browser locales ([556466c](https://github.com/mikelgmh/giltza/commit/556466ca43e12b33542f90ee3ad7fd7f2d1e5372))

# [2.10.0](https://github.com/mikelgmh/giltza/compare/v2.9.2...v2.10.0) (2026-12-05)


### Features

* **admin:** sticky dialog header and footer, lock body scroll, drop Casa Granero branding ([ea9a3af](https://github.com/mikelgmh/giltza/commit/ea9a3afcb67130ff77f5a071caf64085a3fc2dc4))

## [2.9.2](https://github.com/mikelgmh/giltza/compare/v2.9.1...v2.9.2) (2026-12-05)


### Bug Fixes

* **admin:** prevent horizontal overflow of form inputs on small screens ([b0f26aa](https://github.com/mikelgmh/giltza/commit/b0f26aa70114ff40631e419415483aa6c6007b9f))

## [2.9.1](https://github.com/mikelgmh/giltza/compare/v2.9.0...v2.9.1) (2026-12-05)


### Bug Fixes

* **admin:** give access form dialog its wide layout ([a0deaaa](https://github.com/mikelgmh/giltza/commit/a0deaaadbec2300943bfc7b16306ef714c4ae96a))

# [2.9.0](https://github.com/mikelgmh/giltza/compare/v2.8.1...v2.9.0) (2026-12-05)


### Features

* **admin:** move access form to dialog, list linked devices with browser ip os ([f258cc6](https://github.com/mikelgmh/giltza/commit/f258cc6726aaacbb6a5822a6703e68108a4e5c4c))

## [2.8.1](https://github.com/mikelgmh/giltza/compare/v2.8.0...v2.8.1) (2026-12-05)


### Bug Fixes

* **guest:** keep space between geo notice sentences ([a8ce4b9](https://github.com/mikelgmh/giltza/commit/a8ce4b9a526650f1a2fd3af24068f1550f61f8be))

# [2.8.0](https://github.com/mikelgmh/giltza/compare/v2.7.1...v2.8.0) (2026-12-05)


### Features

* **guest:** guide ios users to enable location services ([f4a1321](https://github.com/mikelgmh/giltza/commit/f4a1321d371c986ec3ac46cb85f28950c5b85a27))

## [2.7.1](https://github.com/mikelgmh/giltza/compare/v2.7.0...v2.7.1) (2026-12-05)


### Bug Fixes

* **guest:** longer gps timeout and distinct timeout message on ios ([5cf3a1a](https://github.com/mikelgmh/giltza/commit/5cf3a1a73da24a4a3cc354442ce66f295cffb0f9))

# [2.7.0](https://github.com/mikelgmh/giltza/compare/v2.6.0...v2.7.0) (2026-12-05)


### Features

* **guest:** simplify footer, link giltza to repo ([abf0b59](https://github.com/mikelgmh/giltza/commit/abf0b59bd5fe6507724e9d4ed8a6dca982e8f09f))

# [2.6.0](https://github.com/mikelgmh/giltza/compare/v2.5.0...v2.6.0) (2026-12-05)


### Features

* **guest:** explain why location prompt never appears on ios ([9b35127](https://github.com/mikelgmh/giltza/commit/9b3512768e4668a02798dd6ef22d759d0ef6f09a))

# [2.5.0](https://github.com/mikelgmh/giltza/compare/v2.4.0...v2.5.0) (2026-12-05)


### Features

* **guest:** show outside-area dialog after slide when server rejects location ([b5a0161](https://github.com/mikelgmh/giltza/commit/b5a016117f30a20fa4513ad2d91b892af915c108))

# [2.4.0](https://github.com/mikelgmh/giltza/compare/v2.3.4...v2.4.0) (2026-12-05)


### Features

* **guest:** request geolocation on load with status banner and gated open button ([1c2e79c](https://github.com/mikelgmh/giltza/commit/1c2e79cea396715df0f36c8379bc4f631c13e162))

## [2.3.4](https://github.com/mikelgmh/giltza/compare/v2.3.3...v2.3.4) (2026-12-05)


### Bug Fixes

* **guest:** import missing onBeforeUnmount for cooldown timer cleanup ([e6c150e](https://github.com/mikelgmh/giltza/commit/e6c150ea916b3c0378a28726662a17b97248cf9a))

## [2.3.3](https://github.com/mikelgmh/giltza/compare/v2.3.2...v2.3.3) (2026-12-05)


### Bug Fixes

* **guest:** reload table after toggle and regenerate so row state updates ([3030d97](https://github.com/mikelgmh/giltza/commit/3030d97fdcd49bbac187560a31ceb8228cb66758))

## [2.3.2](https://github.com/mikelgmh/giltza/compare/v2.3.1...v2.3.2) (2026-12-05)


### Bug Fixes

* use shield-key panel icon in home assistant sidebar ([fb4329d](https://github.com/mikelgmh/giltza/commit/fb4329d30b0ec3509c645741312d698dd6799a96))

## [2.3.1](https://github.com/mikelgmh/giltza/compare/v2.3.0...v2.3.1) (2026-12-05)


### Bug Fixes

* **guest:** keep revoked row actions fully opaque and clickable ([c91a536](https://github.com/mikelgmh/giltza/commit/c91a53638d9e06a08efadc8c630150fd136337f8))

# [2.3.0](https://github.com/mikelgmh/giltza/compare/v2.2.1...v2.3.0) (2026-12-05)


### Features

* **guest:** hide entities until linked, add link cooldown countdown, clean up labels ([5b2f5c4](https://github.com/mikelgmh/giltza/commit/5b2f5c47825360e6a8e906e3a0793d65e07e1127))
