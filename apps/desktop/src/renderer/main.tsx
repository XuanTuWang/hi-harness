/// <reference types="vite/client" />
import { OnboardingStyleNotice } from './pages/settings/assistant-style.js';
import './vendor/heroui-3.2.8.min.css';
import { startAnalytics } from './host/analytics.js';
import { reportRendererError } from './host/monitoring.js';
import { initializeDesktopColorMode, isWorkbenchPagePreview } from './app/desktop-color-mode.js';
import { applyWorkbenchMode, readWorkbenchMode } from '../workbench/style-workbench-mode.js';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App.js';
import { DeveloperToolsWindow } from './pages/diagnostics/developer-tools.js';
import { InstalledSetupView } from './pages/onboarding/installed-setup.js';
import { desktopLanguage } from './i18n/locale.js';
import { PetProvider } from './pages/pets/pet-avatar.js';
import { DesktopToastLayer } from './ui/result-toast.js';
import { UiTooltipLayer } from './ui/ui-tooltip-layer.js';
import 'katex/dist/katex.min.css';
import './app/styles.css';
import './app/themes/themes.css';
import './pages/pets/pets.css';
import './app/ui-refinement.css';
import './ui/native-controls.css';
import './ui/overlay-motion.css';
import './ui/date-controls.css';
import './ui/field-variants.css';
import './ui/responsive-controls.css';
import './ui/dialog-layout.css';
import './ui/ui-switch.css';
import './pages/chat/cards/card-tabs.css';
import './pages/ideas/ideas.css';
import './pages/chat/composer-refinement.css';
import './app/app-canvas.css';
import './app/assistant-presentation.css';
import './ui/hover-states.css';
import './pages/settings/settings-surfaces.css';
import './ui/selection-typography.css';
import './ui/menu-spacing.css';
import './host/native-titlebar.js';
import './app/nonchat-layout.css';
import './pages/onboarding/setup-layout.css';
import './pages/onboarding/setup-forms.css';
import './pages/onboarding/setup-harness-cards.css';

if (import.meta.env.DEV && (location.hash === '#ui-workbench' || isWorkbenchPagePreview())) {
  applyWorkbenchMode(readWorkbenchMode());
} else {
  initializeDesktopColorMode();
}

const root = document.getElementById('root');
if (!root) throw new Error('Desktop root element is missing');
desktopLanguage();
const desktopRoot = createRoot(root, { onUncaughtError: (error) => reportRendererError(error) });
if (import.meta.env.DEV && location.hash === '#ui-workbench') {
  void import('../workbench/style-workbench.js').then(({ StyleWorkbench }) => {
    desktopRoot.render(
      <StrictMode>
        <StyleWorkbench />
        <DesktopToastLayer />
        <UiTooltipLayer />
      </StrictMode>,
    );
  });
} else if (location.hash === '#developer-tools' && window.webkit?.messageHandlers?.hh) {
  desktopRoot.render(
    <StrictMode>
      <DeveloperToolsWindow />
      <DesktopToastLayer />
      <UiTooltipLayer />
    </StrictMode>,
  );
} else if (import.meta.env.DEV && import.meta.env.VITE_HH_QUESTION_PREVIEW === '1') {
  void import('./pages/chat/user-question-preview.js').then(({ UserQuestionPreview }) => {
    desktopRoot.render(
      <StrictMode>
        <UserQuestionPreview />
        <DesktopToastLayer />
        <UiTooltipLayer />
      </StrictMode>,
    );
  });
} else {
  if (import.meta.env.PROD && window.top === window) startAnalytics();
  desktopRoot.render(
    <StrictMode>
      <PetProvider>
        <OnboardingStyleNotice />
        {['#setup', '#setup-settings'].includes(location.hash) ? <InstalledSetupView /> : <App />}
      </PetProvider>
      <DesktopToastLayer />
      <UiTooltipLayer />
    </StrictMode>,
  );
}
