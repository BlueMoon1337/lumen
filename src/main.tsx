import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { installDesktopBridge } from './desktop';
import { isComposing } from './util';
import './styles.css';
// Bundled open-licensed fonts (SIL OFL); Cinzel stands in for Copperplate where it isn't installed.
import '@fontsource/cinzel/latin-400.css';
import '@fontsource/cinzel/latin-ext-400.css';
import '@fontsource/cinzel/latin-700.css';
import '@fontsource/cinzel/latin-ext-700.css';

// In the desktop app, connect to it before anything reads window.lumenDesktop.
installDesktopBridge();

// The keys an input method uses to choose a word aren't Lumen's: Return accepting one mustn't also
// start a new line, look the passage up or close the box. First in line, before every other handler.
window.addEventListener('keydown', (e) => isComposing(e) && e.stopImmediatePropagation(), true);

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
