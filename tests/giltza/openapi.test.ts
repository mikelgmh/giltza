import { describe, it, expect } from "bun:test";
import { openapiSpec } from "@/shared/openapi";

describe("OpenAPI spec (/api/v1/openapi.json, Scalar at /docs)", () => {
  it("documents every v1 operation with the bearer scheme", () => {
    const spec = openapiSpec as any;
    expect(spec.openapi).toBe("3.1.0");
    expect(spec.info.title).toBe("Giltza API");
    expect(spec.info.version).toBeString();
    expect(spec.servers[0].url).toBe("/api/v1");
    expect(spec.components.securitySchemes.bearerAuth.scheme).toBe("bearer");

    expect(Object.keys(spec.paths).sort()).toEqual([
      "/activity",
      "/devices",
      "/devices/discover",
      "/devices/{id}",
      "/guests",
      "/guests/{slug}",
      "/guests/{slug}/credentials/{credentialId}",
      "/guests/{slug}/custom-link",
      "/guests/{slug}/devices",
      "/guests/{slug}/entities/{entityId}/reset-uses",
      "/guests/{slug}/regenerate",
      "/open-requests",
      "/open-requests/{id}/approve",
      "/open-requests/{id}/deny",
      "/status",
    ]);

    // Write operations exist only where the handlers implement them.
    expect(spec.paths["/guests"].post).toBeTruthy();
    expect(spec.paths["/guests/{slug}"].patch).toBeTruthy();
    expect(spec.paths["/guests/{slug}"].put).toBeTruthy();
    expect(spec.paths["/guests/{slug}/regenerate"].post).toBeTruthy();
    expect(spec.paths["/guests/{slug}"].delete).toBeTruthy();
  });

  it("serves the spec as JSON without auth", async () => {
    const { GET } = await import("@/web/pages/api/v1/openapi.json");
    const res = (await GET({} as any)) as Response;
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.openapi).toBe("3.1.0");
    expect(body.paths["/guests/{slug}"].patch).toBeTruthy();
  });
});
