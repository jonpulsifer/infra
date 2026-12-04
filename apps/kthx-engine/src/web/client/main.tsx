import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '../app.tsx';
import { restoreTheme } from '../theme.ts';

const root = document.getElementById('root');
if (!root) throw new Error('no #root element to mount on');

restoreTheme();

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
