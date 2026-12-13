import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import SigningView from './components/SigningView';
import './index.css';

/**
 * The public signing view lives at /sign/:sessionId — it renders the
 * recipient-facing half of the outbound flow: no app shell, no app UI, no
 * localStorage/session storage. Everything else is the app.
 */
function resolveRoute(): { view: 'signing'; sessionId: string } | { view: 'app' } {
  const match = /^\/sign\/([0-9a-f-]{8}-[0-9a-f-]{4}-[0-9a-f-]{4}-[0-9a-f-]{4}-[0-9a-f-]{12})(?:[/?#]|$)/i.exec(
    window.location.pathname
  );
  if (match) return { view: 'signing', sessionId: match[1] };
  return { view: 'app' };
}

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Root element #root not found');

const route = resolveRoute();

createRoot(rootEl).render(
  <StrictMode>
    {route.view === 'signing' ? <SigningView sessionId={route.sessionId} /> : <App />}
  </StrictMode>
);
