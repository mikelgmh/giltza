import { createRootRoute, HeadContent, Outlet, Scripts } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { DemoProvider } from '../components/state'
import styles from '../styles.css?url'

export const Route = createRootRoute({
  head: () => ({ meta: [{ charSet: 'utf-8' }, { name: 'viewport', content: 'width=device-width, initial-scale=1' }, { title: 'Giltza · Acceso compartido' }, { name: 'description', content: 'Diseño de demostración de Giltza para invitaciones, accesos y dispositivos.' }], links: [{ rel: 'stylesheet', href: styles }, { rel: 'preconnect', href: 'https://fonts.googleapis.com' }, { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossOrigin: 'anonymous' }, { rel: 'stylesheet', href: 'https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=Manrope:wght@500;600;700;800&display=swap' }] }),
  shellComponent: RootDocument,
  component: () => <DemoProvider><Outlet/></DemoProvider>,
})
function RootDocument({ children }: { children: ReactNode }) { return <html lang="es" className="bg-background"><head><HeadContent/></head><body>{children}<Scripts/></body></html> }
