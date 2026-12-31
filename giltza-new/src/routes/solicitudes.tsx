import { createFileRoute } from '@tanstack/react-router'
import { RequestsPage } from '../components/admin-pages'
export const Route = createFileRoute('/solicitudes')({ component: RequestsPage })
