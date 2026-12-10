import { lazy, Suspense } from 'react';

// Loaded only on /admin: the downloader never downloads the administrator portal's code.
const AdminApp = lazy(() => import('./AdminApp'));

export function AdminEntry() {
  return (
    <Suspense fallback={null}>
      <AdminApp />
    </Suspense>
  );
}
