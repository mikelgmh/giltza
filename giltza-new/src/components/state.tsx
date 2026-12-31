import { createContext, useContext, useState, type ReactNode } from 'react'

export type Invitation = { id: string; name: string; email: string; state: 'Activa' | 'Caducada' | 'Revocada'; until: string; doors: string[]; max: number; uses: number; approval: boolean }
export type Device = { id: string; name: string; entity: string; room: string; connected: boolean; locked: boolean }
export type EventEntry = { id: string; guest: string; door: string; time: string; result: 'Permitido' | 'Denegado' }
type RequestEntry = { id: string; guest: string; door: string; time: string; state: 'Pendiente' | 'Aprobada' | 'Rechazada' }
type AppState = { invitations: Invitation[]; setInvitations: React.Dispatch<React.SetStateAction<Invitation[]>>; devices: Device[]; setDevices: React.Dispatch<React.SetStateAction<Device[]>>; events: EventEntry[]; setEvents: React.Dispatch<React.SetStateAction<EventEntry[]>>; requests: RequestEntry[]; setRequests: React.Dispatch<React.SetStateAction<RequestEntry[]>>; openInvite: boolean; setOpenInvite: (value: boolean) => void; editing: Invitation | null; setEditing: (value: Invitation | null) => void; notice: string; notify: (value: string) => void; dark: boolean; setDark: (value: boolean) => void }

const initialInvitations: Invitation[] = [
  { id: 'ana', name: 'Ana García', email: 'ana.garcia@example.com', state: 'Activa', until: 'Hoy, 22:00', doors: ['Puerta principal', 'Garaje'], max: 0, uses: 0, approval: false },
  { id: 'mikel', name: 'Mikel Etxeberria', email: 'mikel.etxeberria@example.com', state: 'Activa', until: 'Sin caducidad', doors: ['Puerta principal'], max: 0, uses: 0, approval: false },
  { id: 'laura', name: 'Laura Martínez', email: 'laura.martinez@example.com', state: 'Activa', until: '7 ene. 2027', doors: ['Puerta principal', 'Puerta del jardín'], max: 10, uses: 2, approval: false },
  { id: 'carlos', name: 'Carlos Ruiz', email: 'carlos.ruiz@example.com', state: 'Activa', until: '2 ene. 2027', doors: ['Garaje'], max: 5, uses: 1, approval: true },
  { id: 'irene', name: 'Irene López', email: 'irene.lopez@example.com', state: 'Caducada', until: '29 dic. 2026', doors: ['Puerta principal'], max: 0, uses: 0, approval: false },
  { id: 'pablo', name: 'Pablo Fernández', email: 'pablo.fernandez@example.com', state: 'Revocada', until: 'Sin caducidad', doors: ['Puerta principal'], max: 0, uses: 0, approval: false },
]
const initialDevices: Device[] = [
  { id: 'main', name: 'Puerta principal', entity: 'lock.puerta_principal', room: 'Entrada', connected: true, locked: true },
  { id: 'garage', name: 'Garaje', entity: 'cover.garaje', room: 'Garaje', connected: true, locked: true },
  { id: 'garden', name: 'Puerta del jardín', entity: 'lock.puerta_jardin', room: 'Exterior', connected: true, locked: true },
]
const initialEvents: EventEntry[] = [
  { id: '1', guest: 'Ana García', door: 'Puerta principal', time: 'Hace 5 min', result: 'Permitido' },
  { id: '2', guest: 'Mikel Etxeberria', door: 'Puerta principal', time: 'Hace 18 min', result: 'Permitido' },
  { id: '3', guest: 'Laura Martínez', door: 'Puerta del jardín', time: 'Hace 42 min', result: 'Permitido' },
  { id: '4', guest: 'Carlos Ruiz', door: 'Garaje', time: 'Hace 1 h', result: 'Permitido' },
  { id: '5', guest: 'Irene López', door: 'Puerta principal', time: 'Hace 2 h', result: 'Denegado' },
]
const initialRequests: RequestEntry[] = [
  { id: 'r1', guest: 'Carlos Ruiz', door: 'Garaje', time: 'Hace 3 min', state: 'Pendiente' },
  { id: 'r2', guest: 'Ana García', door: 'Puerta principal', time: 'Hace 12 min', state: 'Pendiente' },
]
const Context = createContext<AppState | null>(null)
export function DemoProvider({ children }: { children: ReactNode }) {
  const [invitations, setInvitations] = useState(initialInvitations)
  const [devices, setDevices] = useState(initialDevices)
  const [events, setEvents] = useState(initialEvents)
  const [requests, setRequests] = useState(initialRequests)
  const [openInvite, setOpenInvite] = useState(false)
  const [editing, setEditing] = useState<Invitation | null>(null)
  const [notice, setNotice] = useState('')
  const [dark, setDark] = useState(false)
  function notify(value: string) { setNotice(value); window.setTimeout(() => setNotice(''), 3600) }
  return <Context.Provider value={{ invitations, setInvitations, devices, setDevices, events, setEvents, requests, setRequests, openInvite, setOpenInvite, editing, setEditing, notice, notify, dark, setDark }}>{children}</Context.Provider>
}
export function useDemo() { const state = useContext(Context); if (!state) throw new Error('DemoProvider is missing'); return state }
