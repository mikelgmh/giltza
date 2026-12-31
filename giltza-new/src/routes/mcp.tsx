import { createFileRoute } from '@tanstack/react-router'
import { McpPage } from '../components/admin-pages'
export const Route = createFileRoute('/mcp')({ component: McpPage })
