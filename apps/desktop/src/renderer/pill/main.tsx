import { createRoot } from 'react-dom/client'
import '../shared/base.css'
import './pill.css'
import { Pill } from './Pill'

createRoot(document.getElementById('root') as HTMLElement).render(<Pill />)
