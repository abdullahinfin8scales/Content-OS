import { House } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import { TopBar } from '../components/TopBar';
import { Dashboard } from '../metrics/dash/Dashboard';
import { useDashboard } from '../metrics/dash/prefs';

/**
 * The Content OS overview: the team's dashboard (`src/metrics/dash/`). What used
 * to be here (quick-create cards, stat tiles, pinned, continue writing, up next)
 * was removed as clutter and stays out (removed feature 009).
 */
export function HomeView() {
  const scroller = useRef<HTMLDivElement>(null);

  // Back from a post: the page is where it was left.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTop = useDashboard.getState().scroll;
    return () => useDashboard.setState({ scroll: el.scrollTop });
  }, []);

  return (
    <>
      <TopBar crumbs={[{ label: 'Content OS', icon: <House size={14} /> }]} />
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto canvas-glow">
        <div className="mx-auto w-full max-w-[1180px] px-4 pt-8 pb-24 sm:px-8 sm:pt-10">
          <div className="@container">
            <Dashboard />
          </div>
        </div>
      </div>
    </>
  );
}
