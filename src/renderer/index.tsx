import { createRoot } from 'react-dom/client'
import { App } from './app'
import './style.css'

document.documentElement.dataset.platform = window.workbench.platform
createRoot(document.getElementById('root')!).render(<App />)
