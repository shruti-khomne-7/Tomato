import { type ReactNode, useEffect } from 'react';
import { CustomerPage } from './customer/CustomerPage.js';
import { HomePage } from './home/HomePage.js';
import { Layout } from './layout/Layout.js';
import { RiderPage } from './rider/RiderPage.js';
import { RestaurantPage } from './restaurant/RestaurantPage.js';
import { navigate, usePath } from './router.js';
import { SystemPage } from './system/SystemPage.js';
import { useVisit, VisitProvider } from './visit/VisitProvider.js';

/** Sends people without a visit to the logins. */
function NeedsVisit({ children }: { children: ReactNode }) {
  const { visit } = useVisit();
  useEffect(() => {
    if (!visit) navigate('/');
  }, [visit]);
  return visit && children;
}

function pageFor(path: string): ReactNode {
  switch (path) {
    case '/customer':
      return (
        <NeedsVisit>
          <CustomerPage />
        </NeedsVisit>
      );
    case '/restaurant':
      return (
        <NeedsVisit>
          <RestaurantPage />
        </NeedsVisit>
      );
    case '/rider/1':
    case '/rider/2':
    case '/rider/3':
      return (
        <NeedsVisit>
          <RiderPage key={path} index={Number(path.slice(-1)) - 1} />
        </NeedsVisit>
      );
    case '/system':
      return <SystemPage />;
    default:
      return <HomePage />;
  }
}

export function App() {
  const path = usePath();
  return (
    <VisitProvider>
      <Layout path={path}>{pageFor(path)}</Layout>
    </VisitProvider>
  );
}
