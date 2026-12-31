import { createFileRoute } from '@tanstack/react-router'
import { ApprovalPage } from '../components/guest-pages'
export const Route = createFileRoute('/approval/$id')({ component: ApprovalPage })
