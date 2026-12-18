import { createRoot } from 'react-dom/client';
// Tokens and relief, then shared styles, go first: area CSS (src/ui/*.css) comes after them in the bundle and may override them.
import './light/light.css';
import './styles.css';
import { App } from './App.tsx';

createRoot(document.getElementById('root')!).render(<App />);
