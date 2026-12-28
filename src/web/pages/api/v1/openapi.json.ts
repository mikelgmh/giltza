import type { APIRoute } from "astro";
import { json } from "@/shared/giltza";
import { openapiSpec } from "@/shared/openapi";

/**
 * Public OpenAPI document for the v1 API (no secrets in it), rendered by
 * Scalar at `/docs`.
 */
export const GET: APIRoute = () => json(openapiSpec);
