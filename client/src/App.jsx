import { useEffect, useState } from 'react';
import { Navigate, NavLink, Route, Routes } from 'react-router-dom';
import { api, setUnauthorizedHandler } from './api.js';
import Home from './pages/Home.jsx';
import Login from './pages/Login.jsx';
import Test from './pages/Test.jsx';
import History from './pages/History.jsx';
import Result from './pages/Result.jsx';
import Stats from './pages/Stats.jsx';
import { useTheme } from './theme.js';

const SUN = 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM12 1v3M12 20v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M1 12h3M20 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1';
const MOON = 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z';

/** Switches between light and dark; shows what it switches to. */
function ThemeToggle() {
  const [theme, toggle] = useTheme();
  const next = theme === 'dark' ? 'light' : 'dark';
  return (
    <button className="quiet theme" onClick={toggle} aria-label={`Switch to ${next} mode`} title={`Switch to ${next} mode`}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={next === 'dark' ? MOON : SUN} />
      </svg>
    </button>
  );
}

export default function App() {
  const [user, setUser] = useState(undefined); // undefined: not known yet
  const [error, setError] = useState(null);

  useEffect(() => {
    setUnauthorizedHandler(() => setUser(null));
    api.get('/auth/me').then(setUser, (err) => {
      if (err.status === 401) setUser(null);
      else setError(err.message);
    });
  }, []);

  async function logout() {
    try {
      await api.post('/auth/logout');
      setError(null);
      setUser(null);
    } catch (err) {
      setError(err.message);
    }
  }

  if (user === undefined) return <main><p className={error ? 'error' : 'muted'} role="status">{error ?? 'Loading…'}</p></main>;
  if (!user) return <Login onLogin={(u) => { setError(null); setUser(u); }} />;

  return (
    <>
      <header className="top">
        <nav>
          <NavLink to="/" end>Exams</NavLink>
          <NavLink to="/history">History</NavLink>
          <NavLink to="/stats">Stats</NavLink>
        </nav>
        <div className="account">
          <ThemeToggle />
          <span className="muted">{user.username}</span>
          <button className="quiet" onClick={logout}>Log out</button>
        </div>
      </header>
      <main>
        {error && <p className="error" role="alert">{error}</p>}
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/test/:id" element={<Test />} />
          <Route path="/history" element={<History />} />
          <Route path="/history/:id" element={<Result />} />
          <Route path="/stats" element={<Stats />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </>
  );
}
