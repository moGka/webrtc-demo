import { useEffect, useState } from 'react';
import { HomePage } from './pages/HomePage';
import { HostPage } from './pages/HostPage';
import { PadPage } from './pages/PadPage';

type Route = 'home' | 'host' | 'pad';

function detectRoute(): Route {
  const path = window.location.pathname.toLowerCase();
  const hash = window.location.hash.toLowerCase();
  if (path.startsWith('/pad') || hash.startsWith('#/pad')) return 'pad';
  if (path.startsWith('/host') || hash.startsWith('#/host')) return 'host';
  return 'home';
}

export default function App() {
  const [route, setRoute] = useState<Route>(detectRoute);

  useEffect(() => {
    const onChange = () => setRoute(detectRoute());
    window.addEventListener('popstate', onChange);
    window.addEventListener('hashchange', onChange);
    return () => {
      window.removeEventListener('popstate', onChange);
      window.removeEventListener('hashchange', onChange);
    };
  }, []);

  const navigate = (next: Route) => {
    const targetPath = next === 'home' ? '/' : `/${next}`;
    window.history.pushState({}, '', targetPath);
    setRoute(next);
  };

  if (route === 'host') return <HostPage onBack={() => navigate('home')} />;
  if (route === 'pad') return <PadPage onBack={() => navigate('home')} />;
  return <HomePage onNavigate={navigate} />;
}
