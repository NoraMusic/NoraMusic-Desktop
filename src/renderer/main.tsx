import React from 'react';
import ReactDOM from 'react-dom/client';
import './styles/prototype.css';
import './styles/app-overrides.css';
import './styles/together.css';
import './styles/frosted-redesign.css';
import './styles/mini-player.css';
import './styles/desktop-lyric.css';
import { App } from './App';

const requestedRole = new URLSearchParams(window.location.search).get('role');
const role = requestedRole === 'mini' || requestedRole === 'lyric' ? requestedRole : 'main';
document.documentElement.dataset.windowRole = role;

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App role={role} />
  </React.StrictMode>
);
