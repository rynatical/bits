import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './App';
import { AppGuard } from './components/Guard';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppGuard>
      <App />
    </AppGuard>
  </StrictMode>
);
