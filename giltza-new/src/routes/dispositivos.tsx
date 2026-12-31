import { createFileRoute } from '@tanstack/react-router'
import { DevicesPage } from '../components/admin-pages'
export const Route = createFileRoute('/dispositivos')({ component: DevicesPage })
