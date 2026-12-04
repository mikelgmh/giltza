/**
 * Whether the given request should receive the admin console (`/`).
 *
 * The console is admin-only. In add-on mode it is served exclusively through
 * the Home Assistant ingress proxy (authenticated by the Supervisor); direct
 * hits (port published for public guest links, reverse proxy, tunnel) get
 * the neutral public landing instead — which redirects to a stored guest
 * link when the browser holds one. Outside add-on mode (dev/standalone)
 * the console is always served.
 */
export function shouldServeConsole(opts: { isAddon: boolean; ingressPath: string }): boolean {
  if (!opts.isAddon) return true;
  return opts.ingressPath.length > 0;
}
