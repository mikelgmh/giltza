import { createFileRoute } from '@tanstack/react-router'
import { GuestPage } from '../components/guest-pages'
export const Route = createFileRoute('/guest/$slug')({ component: GuestPage })
