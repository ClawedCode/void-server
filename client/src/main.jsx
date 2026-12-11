// First: report uncaught browser errors (Logs → Browser) from the very start.
import './utils/report-errors.js';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { ThemeProvider } from './contexts/ThemeContext.jsx';
import App from './App.jsx';
import { ConfirmDialog, ErrorBoundary } from './components/ui';
import { installFetchAuth } from './utils/fetch-auth.js';
import './index.css';

// Every API route is owner-only: attach the stored owner credential to same-origin API requests.
installFetchAuth();

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ThemeProvider>
      <BrowserRouter>
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
        <ConfirmDialog />
      </BrowserRouter>
    </ThemeProvider>
  </React.StrictMode>
);
