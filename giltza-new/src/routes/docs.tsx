import { createFileRoute } from '@tanstack/react-router'
import { DocsPage } from '../components/admin-pages'
export const Route = createFileRoute('/docs')({ component: DocsPage })
