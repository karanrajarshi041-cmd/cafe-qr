import React from 'react';
import { HashRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from './store';
import { Spinner } from './components/ui';
import AdminLayout from './components/AdminLayout';
import Login from './pages/admin/Login';
import Dashboard from './pages/admin/Dashboard';
import Dishes from './pages/admin/Dishes';
import Categories from './pages/admin/Categories';
import TablesPage from './pages/admin/Tables';
import Orders from './pages/admin/Orders';
import Billing from './pages/admin/Billing';
import Staff from './pages/admin/Staff';
import Inventory from './pages/admin/Inventory';
import Customers from './pages/admin/Customers';
import Reports from './pages/admin/Reports';
import Notifications from './pages/admin/Notifications';
import Settings from './pages/admin/Settings';
import CustomerMenu from './pages/customer/Menu';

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
        <p className="font-display text-xl font-bold">🔒 Restricted area</p>
        <p className="text-sm text-cafe-500 mt-2">Your role ({user.role}) doesn't have permission to view this page.</p>
      </div>
    );
  }
  return children;
}

export default function App() {
  return (
    <HashRouter>
      <Routes>
        <Route path="/t/:token" element={<CustomerMenu />} />
        <Route path="/login" element={<Login />} />
        <Route path="/" element={<Protected><AdminLayout /></Protected>}>
          <Route index element={<Navigate to="/dashboard" replace />} />
          <Route path="dashboard" element={<Dashboard />} />
          <Route path="orders" element={<Orders />} />
          <Route path="dishes" element={<AdminOnly roles={['owner', 'manager', 'kitchen']}><Dishes /></AdminOnly>} />
          <Route path="categories" element={<AdminOnly roles={['owner', 'manager']}><Categories /></AdminOnly>} />
          <Route path="tables" element={<TablesPage />} />
          <Route path="billing" element={<Billing />} />
          <Route path="staff" element={<AdminOnly roles={['owner', 'manager']}><Staff /></AdminOnly>} />
          <Route path="inventory" element={<Inventory />} />
          <Route path="customers" element={<AdminOnly roles={['owner', 'manager', 'cashier']}><Customers /></AdminOnly>} />
          <Route path="reports" element={<AdminOnly roles={['owner', 'manager', 'cashier']}><Reports /></AdminOnly>} />
          <Route path="notifications" element={<Notifications />} />
          <Route path="settings" element={<AdminOnly roles={['owner']}><Settings /></AdminOnly>} />
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </HashRouter>
  );
}
