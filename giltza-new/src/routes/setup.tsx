import { createFileRoute } from '@tanstack/react-router'
import { SetupPage } from '../components/guest-pages'
export const Route = createFileRoute('/setup')({ component: SetupPage })
