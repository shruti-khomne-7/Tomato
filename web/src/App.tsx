import { Layout } from './layout/Layout.js';
import { SystemPage } from './system/SystemPage.js';
import { TrackPage } from './track/TrackPage.js';

export function App() {
  const isSystem = window.location.pathname === '/system';
  return (
    <Layout page={isSystem ? 'system' : 'track'}>
      {isSystem ? <SystemPage /> : <TrackPage />}
    </Layout>
  );
}
