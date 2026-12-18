import { createRoot } from 'react-dom/client';
// Токены и рельеф, затем общие стили — первыми: CSS областей (src/ui/*.css) идёт в бандле после них и может их переопределять.
import './light/light.css';
import './styles.css';
import { App } from './App.tsx';

createRoot(document.getElementById('root')!).render(<App />);
