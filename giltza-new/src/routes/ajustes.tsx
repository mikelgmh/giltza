import { createFileRoute } from '@tanstack/react-router'
import { SettingsPage } from '../components/admin-pages'
export const Route = createFileRoute('/ajustes')({ component: SettingsPage })
