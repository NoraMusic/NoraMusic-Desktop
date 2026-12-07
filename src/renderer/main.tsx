import React from 'react';
import ReactDOM from 'react-dom/client';
import './styles/prototype.css';
import './styles/app-overrides.css';
import { App } from './App';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
