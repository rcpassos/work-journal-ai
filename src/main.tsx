import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { desktop, openDatabase } from './desktop'
import './index.css'
import { createJournal } from './journal/journal'

const root = createRoot(document.getElementById('root')!)

openDatabase().then(
  (database) =>
    root.render(
      <StrictMode>
        <App journal={createJournal(database)} desktop={desktop} />
      </StrictMode>,
    ),
  (error: unknown) =>
    root.render(<p className="p-6">The journal could not be opened: {String(error)}</p>),
)
