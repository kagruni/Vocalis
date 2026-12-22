import { createRoot } from 'react-dom/client'
import '../shared/base.css'
import './links.css'
import { LinkPicker } from './LinkPicker'

createRoot(document.getElementById('root') as HTMLElement).render(<LinkPicker />)
