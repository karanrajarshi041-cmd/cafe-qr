import React, { lazy, Suspense, useEffect } from 'react';
import { HashRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from './store';
import { api } from './api';
import { Spinner } from './components/ui';
import AdminLayout from './components/AdminLayout';
import AmbientBackground from './components/Ambient';

// Keep the initial login/customer experience small. Each route downloads its
// own page (and charting code) only when that route is opened.
const Login = lazy(() => import('./pages/admin/Login'));
const Dashboard = lazy(() => import('./pages/admin/Dashboard'));
const Dishes = lazy(() => import('./pages/admin/Dishes'));
const Categories = lazy(() => import('./pages/admin/Categories'));
const TablesPage = lazy(() => import('./pages/admin/Tables'));
const Orders = lazy(() => import('./pages/admin/Orders'));
const Billing = lazy(() => import('./pages/admin/Billing'));
const Staff = lazy(() => import('./pages/admin/Staff'));
const Inventory = lazy(() => import('./pages/admin/Inventory'));
const Customers = lazy(() => import('./pages/admin/Customers'));
const Reports = lazy(() => import('./pages/admin/Reports'));
const Notifications = lazy(() => import('./pages/admin/Notifications'));
const Settings = lazy(() => import('./pages/admin/Settings'));
const CustomerMenu = lazy(() => import('./pages/customer/Menu'));

function PageLoader() {
  return <div className="min-h-[50vh] flex items-center justify-center"><Spinner label="Loading page…" /></div>;
}

function Page({ children }) {
  return <Suspense fallback={<PageLoader />}>{children}</Suspense>;
}

function Protected({ children }) {
  const { user, loading } = useAuth();
  const loc = useLocation();
  if (loading) return <div className="min-h-screen flex items-center justify-center"><Spinner label="Warming up the coffee…" /></div>;
  if (!user) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  return children;
}

function AdminOnly({ children, roles }) {
  const { user } = useAuth();
  if (roles && user && user.role !== 'super_admin' && !roles.includes(user.role)) {
    return (
      <div className="p-8 text-center">
        <p className="font-display text-title font-bold">🔒 Restricted area</p>
        <p className="text-body text-secondary mt-2">Your role ({user.role}) doesn't have permission to view this page.</p>
      </div>
    );
  }
  return children;
}

export default function App() {
  // The tab title follows the cafe name from settings (index.html is only the fallback).
  useEffect(() => {
    let alive = true;
    api.get('/public/branding')
      .then((b) => { if (alive && b.cafe_name) document.title = `${b.cafe_name} — QR Menu & Ordering`; })
      .catch(() => { /* keep the fallback title */ });
    return () => { alive = false; };
  }, []);

  return (
    <HashRouter>
      <AmbientBackground />
      <Routes>
        <Route path="/t/:token" element={<Page><CustomerMenu /></Page>} />
        <Route path="/login" element={<Page><Login /></Page>} />
        <Route path="/" element={<Protected><AdminLayout /></Protected>}>
          <Route index element={<Navigate to="/dashboard" replace />} />
          <Route path="dashboard" element={<Page><Dashboard /></Page>} />
          <Route path="orders" element={<Page><Orders /></Page>} />
          <Route path="dishes" element={<AdminOnly roles={['owner', 'manager', 'kitchen']}><Page><Dishes /></Page></AdminOnly>} />
          <Route path="categories" element={<AdminOnly roles={['owner', 'manager']}><Page><Categories /></Page></AdminOnly>} />
          <Route path="tables" element={<Page><TablesPage /></Page>} />
          <Route path="billing" element={<Page><Billing /></Page>} />
          <Route path="staff" element={<AdminOnly roles={['owner', 'manager']}><Page><Staff /></Page></AdminOnly>} />
          <Route path="inventory" element={<Page><Inventory /></Page>} />
          <Route path="customers" element={<AdminOnly roles={['owner', 'manager', 'cashier']}><Page><Customers /></Page></AdminOnly>} />
          <Route path="reports" element={<AdminOnly roles={['owner', 'manager', 'cashier']}><Page><Reports /></Page></AdminOnly>} />
          <Route path="notifications" element={<Page><Notifications /></Page>} />
          <Route path="settings" element={<AdminOnly roles={['owner']}><Page><Settings /></Page></AdminOnly>} />
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </HashRouter>
  );
}
