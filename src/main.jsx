import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import '@fontsource-variable/plus-jakarta-sans';
import './index.css';
import App from './App';
import { ConfigError } from './components/ConfigError';
import { configError } from './lib/supabase';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    {configError ? <ConfigError code={configError} /> : <App />}
  </StrictMode>,
);
