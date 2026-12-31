import { createFileRoute } from '@tanstack/react-router'
import { SecurityPage } from '../components/admin-pages'
export const Route = createFileRoute('/seguridad')({ component: SecurityPage })
