import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import '@fontsource-variable/manrope'
import '@fontsource/dm-mono/400.css'
import '@fontsource/dm-mono/500.css'
import './kit.css'
import App from './App.jsx'
import { BASE_PATH } from './base.js'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter basename={BASE_PATH || '/'}>
      <App />
    </BrowserRouter>
  </StrictMode>,
)
