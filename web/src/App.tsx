import { type ReactNode, useEffect } from 'react';
import { CustomerPage } from './customer/CustomerPage.js';
import { DemosPage } from './demos/DemosPage.js';
import { HomePage } from './home/HomePage.js';
import { Layout } from './layout/Layout.js';
import { RiderPage } from './rider/RiderPage.js';
import { OperationsPage } from './operations/OperationsPage.js';
import { ProofPage } from './proof/ProofPage.js';
import { RestaurantPage } from './restaurant/RestaurantPage.js';
import { navigate, usePath } from './router.js';
import { SystemPage } from './system/SystemPage.js';
import { useVisit, VisitProvider } from './visit/VisitProvider.js';

/** Opens a visit for people who come here directly, and sends them home when that fails. */
function NeedsVisit({ children }: { children: ReactNode }) {
  const { visit, hasEnded, enter } = useVisit();
  useEffect(() => {
    if (visit) return;
    if (hasEnded) navigate('/');
    else
      void enter().then((problem) => {
        if (problem !== null) navigate('/');
      });
  }, [visit, hasEnded, enter]);
  if (visit) return children;
  return (
    <p className="page" role="status">
      Opening your sample accounts
    </p>
  );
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
    case '/demos':
      return (
        <NeedsVisit>
          <DemosPage />
        </NeedsVisit>
      );
    case '/operations':
      return (
        <NeedsVisit>
          <OperationsPage />
        </NeedsVisit>
      );
    case '/proof':
      return (
        <NeedsVisit>
          <ProofPage />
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
