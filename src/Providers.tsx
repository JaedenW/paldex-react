import React from 'react';
import { BrowserRouter as Router } from 'react-router';
import { SearchProvider } from './Utils/SearchContext';

function Providers({ children }: { children: React.ReactNode }) {
  return (
    // search boxes show the address, so it has to update as fast as they're typed in
    <Router useTransitions={false}>
      <SearchProvider>{children}</SearchProvider>
    </Router>
  );
}

export default Providers;
