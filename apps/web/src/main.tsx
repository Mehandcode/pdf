import React from 'react';
import ReactDOM from 'react-dom/client';
import { configureWorker } from '@pdfsuite/pdf-engine';
// Vite `?url` asset import — no CDN (foundation §2). Must be called once before any
// DocSourceRegistry.load() (pdf-engine docSource.ts).
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { App } from './App';
import './styles/global.css';

configureWorker(pdfWorkerUrl);

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root element #root not found.');
}

ReactDOM.createRoot(rootEl).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
