// Minimal valid OpenAPI document for the demo v1 surface (the production
// document in src/shared/openapi.ts pulls server-only modules, so the
// static demo carries this small equivalent for the implemented paths).
export const demoOpenapiSpec = {
  openapi: "3.1.0",
  info: {
    title: "Giltza API (DEMO)",
    version: "2.35.1",
    description:
      "Static demo of the Giltza programmatic API. All responses are simulated in the browser; data is fictional. Authenticate with a demo Bearer token (`Authorization: Bearer gz_…`). Read tokens receive the read projection of guest payloads: no guest slug and no exact geoLat/geoLng.",
  },
  servers: [{ url: "/api/v1", description: "This Giltza demo instance" }],
  security: [{ bearerAuth: [] }],
  paths: {
    "/guests": {
      get: { summary: "List guests (scope read)", responses: { "200": { description: "All guests" }, "401": { description: "Missing, invalid or revoked token" } } },
      post: { summary: "Create a guest pass (scope write)", responses: { "201": { description: "Created guest" }, "400": { description: "Invalid body" }, "401": { description: "Missing, invalid or revoked token" }, "403": { description: "Token scope is read-only" } } },
    },
    "/guests/{slug}": {
      get: { summary: "Get one guest pass (scope read)", parameters: [{ name: "slug", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Guest" }, "404": { description: "Guest not found" } } },
      patch: { summary: "Toggle guest active flag (scope write)", parameters: [{ name: "slug", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Updated guest" }, "404": { description: "Guest not found" } } },
    },
    "/guests/{slug}/regenerate": {
      post: { summary: "Rotate a guest link (scope write)", parameters: [{ name: "slug", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Guest with new slug" }, "404": { description: "Guest not found" } } },
    },
    "/guests/{slug}/custom-link": {
      post: { summary: "Set a personalised link slug (scope write)", parameters: [{ name: "slug", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Guest with custom slug" }, "400": { description: "Invalid slug" }, "409": { description: "Slug taken" } } },
    },
    "/devices": {
      get: { summary: "List linked doors/devices (scope read)", responses: { "200": { description: "Devices with live state" } } },
    },
    "/activity": {
      get: { summary: "Access log (scope read)", responses: { "200": { description: "Activity rows (X-Total-Count header)" } } },
    },
    "/status": {
      get: { summary: "Status/health counters (scope read)", responses: { "200": { description: "Status payload" } } },
    },
    "/openapi.json": {
      get: { summary: "This document", security: [], responses: { "200": { description: "OpenAPI document" } } },
    },
  },
  components: {
    securitySchemes: {
      bearerAuth: { type: "http", scheme: "bearer", description: "Giltza API token (gz_…)" },
    },
  },
};
