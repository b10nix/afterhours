import { RouterProvider } from 'react-router-dom';
import { router } from './router';

/**
 * Root Application Component
 * Coordinator Owned (Pre-Delegation Foundation)
 */
export function App() {
  return <RouterProvider router={router} />;
}

export default App;
