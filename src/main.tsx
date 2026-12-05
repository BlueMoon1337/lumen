import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { installDesktopBridge } from './desktop';
import './styles.css';
// Bundled open-licensed fonts (SIL OFL); Cinzel stands in for Copperplate where it isn't installed.
import '@fontsource/cinzel/latin-400.css';
import '@fontsource/cinzel/latin-ext-400.css';
import '@fontsource/cinzel/latin-700.css';
import '@fontsource/cinzel/latin-ext-700.css';

// In the desktop app, connect to it before anything reads window.lumenDesktop.
installDesktopBridge();

// One bundle, two kinds of window: the operator view, and output windows that
// show one or more audience or stage outputs.
const route = location.hash.replace(/^#\/?/, '').split('?')[0];
const isOutput = ['screen', 'output', 'stage'].includes(route);
// An output window's page is black right to its edges, so a row the picture doesn't quite reach
// (rounding on a TV's scaled resolution) shows black rather than the operator window's gray.
if (isOutput) document.documentElement.classList.add('output-page');
const App = isOutput ? lazy(() => import('./components/ScreenHostApp')) : lazy(() => import('./components/ControlApp'));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Suspense fallback={null}>
      <App />
    </Suspense>
  </StrictMode>,
);
