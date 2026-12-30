import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './Utils/theme'; // applies the saved or device theme straight away
import Providers from './Providers';

// After a deploy, a tab that was already open asks for files that are gone:
// reload to get the new ones, once for each place in the history
window.addEventListener('vite:preloadError', () => {
  if (!navigator.onLine || window.history.state?.reloaded) return;
  window.history.replaceState({ ...window.history.state, reloaded: true }, '');
  window.location.reload();
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Providers>
      <App />
    </Providers>
  </React.StrictMode>
);
