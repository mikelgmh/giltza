import { createFileRoute } from '@tanstack/react-router'
import { InvitationsPage } from '../components/admin-pages'
export const Route = createFileRoute('/invitaciones')({ component: InvitationsPage })
