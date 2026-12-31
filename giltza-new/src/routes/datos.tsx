import { createFileRoute } from '@tanstack/react-router'
import { DataPage } from '../components/admin-pages'
export const Route = createFileRoute('/datos')({ component: DataPage })
