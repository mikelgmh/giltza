import { createFileRoute } from '@tanstack/react-router'
import { ActivityPage } from '../components/admin-pages'
export const Route = createFileRoute('/actividad')({ component: ActivityPage })
