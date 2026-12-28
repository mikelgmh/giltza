import type { APIRoute } from "astro";
import { handleMcpRequest } from "@/shared/mcp";

/**
 * MCP endpoint (Streamable HTTP, stateless) at `/mcp`. Bearer API token
 * required — the same tokens/scopes as `/api/v1` (managed in the API view).
 */
export const POST: APIRoute = ({ request, clientAddress }) => handleMcpRequest(request, clientAddress);
export const GET: APIRoute = ({ request, clientAddress }) => handleMcpRequest(request, clientAddress);
export const DELETE: APIRoute = ({ request, clientAddress }) => handleMcpRequest(request, clientAddress);
