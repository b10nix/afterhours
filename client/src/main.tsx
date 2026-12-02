import { StrictMode } from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { telegramService } from './services/telegram.service';
import { useThemeStore } from './stores/theme.store';
import './styles/tokens.css';
import './styles/globals.css';

// Initialize Telegram WebApp SDK if running within Telegram environment
telegramService.initialize();

// Initialize persisted theme immediately before first render (syncs document + TMA frame colors)
useThemeStore.getState().initializeTheme();

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Failed to find root element');
}

ReactDOM.createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
