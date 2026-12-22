import { createRoot } from 'react-dom/client'
import '../shared/base.css'
import '../shared/markdown.css'
import './answer.css'
import { AnswerCard } from './AnswerCard'

createRoot(document.getElementById('root') as HTMLElement).render(<AnswerCard />)
