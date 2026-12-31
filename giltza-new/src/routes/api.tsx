import { createFileRoute } from '@tanstack/react-router'
import { ApiPage } from '../components/admin-pages'
export const Route = createFileRoute('/api')({ component: ApiPage })
