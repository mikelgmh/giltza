// Demo fetch interceptor entry point. The full mock router lives here;
// installed from the demo layout <head> script before any island mounts.
export function installDemoMock(): void {
  const w = window as unknown as { __giltzaDemoInstalled?: boolean };
  if (w.__giltzaDemoInstalled) return;
  w.__giltzaDemoInstalled = true;
  console.info("[giltza-demo] mock interceptor installed (stub)");
}
