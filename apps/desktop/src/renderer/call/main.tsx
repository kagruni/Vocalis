import { createRoot } from 'react-dom/client'
import '../shared/base.css'
import './call.css'
import { CallCard } from './CallCard'

createRoot(document.getElementById('root') as HTMLElement).render(<CallCard />)
