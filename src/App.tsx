import React, { useEffect } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { getLastRoute, saveLastRoute } from "./utils/lastRoute";
import { ToastContainer } from 'react-toastify';
import 'react-toastify/dist/ReactToastify.css';
import SignIn from "./pages/AuthPages/SignIn";
import SignUp from "./pages/AuthPages/SignUp";
import Login from "./pages/AuthPages/Login";
import NotFound from "./pages/OtherPage/NotFound";
import AppLayout from "./layout/AppLayout";
import { ScrollToTop } from "./components/common/ScrollToTop";
import MetaController from "./components/common/MetaController";
import { PulseLoadAnimation } from "./components/ui/loading";
import AccountMaster from "./pages/account-master/AccountMaster";
import Invoicing from "./pages/invoicing/Invoicing";
import DatabaseAccountMaster from "./pages/database/AccountMaster";
import DatabaseInvoicing from "./pages/database/Invoicing";
import PrintInvoicing from "./pages/print/PrintInvoicing";
import PrintAccount from "./pages/print/PrintAccount";
import EditAccountMaster from "./pages/account-master/EditAccountMaster";
import AccountUpdateLog from "./pages/account-master/AccountUpdateLog";
import EditInvoicing from "./pages/invoicing/EditInvoicing";
import AccountMasterApproved from "./pages/approved/AccountMasterApproved";
import InvoicingApproved from "./pages/approved/InvoicingApproved";
import GodownTransfer from "./pages/godown-transfer/GodownTransfer";
import EditGodownTransfer from "./pages/godown-transfer/EditGodownTransfer";
import DatabaseGodownTransfer from "./pages/database/GodownTransfer";
import GodownTransferApproved from "./pages/approved/GodownTransferApproved";
import PrintGodown from "./pages/print/PrintGodown";
import CashReceipt from "./pages/cash-receipt/CashReceipt";
import CashPayment from "./pages/cash-payment/CashPayment";
import DatabaseCashReceipt from "./pages/database/CashReceipt";
import DatabaseCashPayment from "./pages/database/CashPayment";
import CashReceiptApproved from "./pages/approved/CashReceiptApproved";
import CashPaymentApproved from "./pages/approved/CashPaymentApproved";
import PrintCashReceipt from "./pages/print/PrintCashReceipt";
import AddUser from "./pages/add-user/AddUser";
import { AuthProvider, useAuth } from "./contexts/AuthContext";
import AppUpdatePrompt from "./components/common/AppUpdatePrompt";
import PdfInvoicePrintPage from './pages/print/PdfInvoicePrintPage';
import PrintBulkCashReceipts from "./pages/print/PrintBulkCashReceipts";
import DbfPrint from "./pages/database/DbfPrint";
import ItemWiseSales from "./pages/reports/ItemWiseSales";
import ItemWisePurchase from './pages/reports/ItemWisePurchase';
import BillsDeliveryRegister from './pages/BillsDeliveryRegister';
import GodownStockRegister from './pages/reports/GodownStockRegister';
import ItemWiseStockRegister from './pages/reports/ItemWiseStockRegister';
import CashBook from './pages/reports/CashBook';
import PartyLedger from './pages/reports/PartyLedger';
import VanLoading from './pages/reports/VanLoading';
import PNBStockStatement from './pages/reports/PNBStockStatement';
import PNBStatement from './pages/reports/PNBStatement';
import PrintGodownStock from './pages/print/PrintGodownStock';
import PushNotifications from './pages/push-notifications/PushNotifications';
import Attendance from './pages/attendance/Attendance';
import AttendanceHistory from './pages/attendance/AttendanceHistory';
import AdminAttendance from './pages/attendance/AdminAttendance';
import GSTR2AMatching from './pages/reports/GSTR2AMatching';
import ShikharSchemeUpdate from './pages/reports/ShikharSchemeUpdate';
import GodrejSchemeUpdate from './pages/reports/GodrejSchemeUpdate';
import Home from './pages/Dashboard/Home';
import NewPurchase from './pages/purchases/NewPurchase';
import GodrejPurchaseImport from './pages/purchases/GodrejPurchaseImport';
import DatabasePurchases from "./pages/database/Purchases";
import PurchasesApproved from "./pages/approved/PurchasesApproved";
import MandatoryDocs from './pages/mandatory-docs/MandatoryDocs';
import AppOrders from './pages/app-orders/AppOrders';
import AppSchemes from './pages/app-schemes/AppSchemes';
import AppListings from './pages/app-listings/AppListings';
import ProductPage from './pages/product/ProductPage';
import WhatsAppInbox from './pages/whatsapp-inbox/WhatsAppInbox';
// import AnimatedLogo from '../components/AnimatedLogo';

// Root redirect component
const RootRedirect = () => {
  const { getFirstAccessibleRoute, isAuthenticated, loading, user } = useAuth();

  // Wait for the saved token to be checked before deciding - otherwise a
  // relaunch of the home-screen app always bounces to /login.
  if (loading) {
    return (
      <div className="flex items-center justify-center h-screen">
        <PulseLoadAnimation size="lg" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  // Resume the page the user was on before the app was suspended
  return <Navigate to={getLastRoute(user?.id) || getFirstAccessibleRoute()} replace />;
};

// Records the current page so it can be resumed after an app relaunch
const LastRouteTracker = () => {
  const location = useLocation();
  const { user } = useAuth();
  useEffect(() => {
    if (user) saveLastRoute(user.id, location.pathname + location.search);
  }, [location.pathname, location.search, user]);
  return null;
};

// Protected Route Component
const ProtectedRoute = ({ children, requiredAccess }: { children: React.ReactNode, requiredAccess?: string }) => {
  const { isAuthenticated, hasAccess, loading, getFirstAccessibleRoute } = useAuth();

  if (loading) {
    return (
      <div className="flex items-center justify-center h-screen">
        <PulseLoadAnimation size="lg" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  if (requiredAccess && !hasAccess(requiredAccess)) {
    // If no access to required route, redirect to the first accessible route
    return <Navigate to={getFirstAccessibleRoute()} replace />;
  }

  return <>{children}</>;
};

const AppRoutes = () => {
  useActivityTracker();

  return (
    <>
    <LastRouteTracker />
    <Routes>
      {/* Root route - redirects to first accessible route */}
      <Route path="/" element={<RootRedirect />} />

      {/* Auth Layout */}
      <Route path="/signin" element={<SignIn />} />
      <Route path="/signup" element={<SignUp />} />
      <Route path="/login" element={<Login />} />

      {/* Dashboard Layout */}
      <Route
        element={
          <ProtectedRoute>
            <AppLayout />
          </ProtectedRoute>
        }
      >
        {/* Dashboard route */}
        <Route path="/dashboard" element={
          <ProtectedRoute requiredAccess="Dashboard">
            <Home />
          </ProtectedRoute>
        } />

        {/* Main routes */}
        <Route path="/account-master" element={
          <ProtectedRoute requiredAccess="Account Master">
            <AccountMaster />
          </ProtectedRoute>
        } />
        <Route path="/account-master/update" element={
          <ProtectedRoute requiredAccess="Account Master">
            <AccountMaster key="update" mode="update" />
          </ProtectedRoute>
        } />
        <Route path="/account-master/log" element={
          <ProtectedRoute requiredAccess="Account Master">
            <AccountUpdateLog />
          </ProtectedRoute>
        } />
        <Route path="/invoicing" element={
          <ProtectedRoute requiredAccess="Invoicing">
            <Invoicing />
          </ProtectedRoute>
        } />
        <Route path="/godown-transfer" element={
          <ProtectedRoute requiredAccess="Godown Transfer">
            <GodownTransfer />
          </ProtectedRoute>
        } />
        <Route path="/cash-receipt" element={
          <ProtectedRoute requiredAccess="Cash Receipts">
            <CashReceipt />
          </ProtectedRoute>
        } />
        <Route path="/cash-payment" element={
          <ProtectedRoute requiredAccess="Cash Payments">
            <CashPayment />
          </ProtectedRoute>
        } />
        <Route path="/purchases" element={<Navigate to="/purchases/new" replace />} />
        <Route path="/purchases/new" element={
          <ProtectedRoute>
            <NewPurchase />
          </ProtectedRoute>
        } />
        <Route path="/purchases/godrej-import" element={
          <ProtectedRoute requiredAccess="Purchases">
            <GodrejPurchaseImport />
          </ProtectedRoute>
        } />
        <Route path="/purchases/edit/:id" element={
          <ProtectedRoute>
            <NewPurchase />
          </ProtectedRoute>
        } />
        <Route path="/add-user" element={
          <ProtectedRoute requiredAccess="Admin">
            <AddUser />
          </ProtectedRoute>
        } />

        {/* Database Section */}
        <Route path="/db/account-master" element={
          <ProtectedRoute requiredAccess="Account Master">
            <DatabaseAccountMaster />
          </ProtectedRoute>
        } />
        <Route path="/db/invoicing" element={
          <ProtectedRoute requiredAccess="Invoicing">
            <DatabaseInvoicing />
          </ProtectedRoute>
        } />
        <Route path="/db/purchases" element={
          <ProtectedRoute>
            <DatabasePurchases />
          </ProtectedRoute>
        } />
        <Route path="/db/godown-transfer" element={
          <ProtectedRoute requiredAccess="Godown Transfer">
            <DatabaseGodownTransfer />
          </ProtectedRoute>
        } />
        <Route path="/db/cash-receipts" element={
          <ProtectedRoute requiredAccess="Cash Receipts">
            <DatabaseCashReceipt />
          </ProtectedRoute>
        } />
        <Route path="/db/cash-payments" element={
          <ProtectedRoute requiredAccess="Cash Payments">
            <DatabaseCashPayment />
          </ProtectedRoute>
        } />
        <Route path="/db/users" element={
          <ProtectedRoute requiredAccess="Admin">
            <AddUser />
          </ProtectedRoute>
        } />
        <Route path="/db/dbf-print" element={
          <ProtectedRoute requiredAccess="Admin">
            <DbfPrint />
          </ProtectedRoute>
        } />

        {/* Reports Section */}
        <Route path="/reports/item-wise-sales" element={
          <ProtectedRoute requiredAccess="Reports">
            <ItemWiseSales />
          </ProtectedRoute>
        } />

        <Route path="/reports/item-wise-purchase" element={
          <ProtectedRoute requiredAccess="Reports">
            <ItemWisePurchase />
          </ProtectedRoute>
        } />

        <Route path="/reports/godown-stock-register" element={
          <ProtectedRoute requiredAccess="Reports">
            <GodownStockRegister />
          </ProtectedRoute>
        } />

        <Route path="/reports/item-wise-stock-register" element={
          <ProtectedRoute requiredAccess="Reports">
            <ItemWiseStockRegister />
          </ProtectedRoute>
        } />

        <Route path="/reports/bills-delivery-register" element={
          <ProtectedRoute requiredAccess="Reports">
            <BillsDeliveryRegister />
          </ProtectedRoute>
        } />

        <Route path="/reports/cash-book" element={
          <ProtectedRoute requiredAccess="Reports">
            <CashBook />
          </ProtectedRoute>
        } />

        <Route path="/reports/party-ledger" element={
          <ProtectedRoute requiredAccess="Reports">
            <PartyLedger />
          </ProtectedRoute>
        } />

        <Route path="/reports/van-loading" element={
          <ProtectedRoute requiredAccess="Reports">
            <VanLoading />
          </ProtectedRoute>
        } />

        <Route path="/reports/pnb-stock-statement" element={
          <ProtectedRoute requiredAccess="Reports">
            <PNBStockStatement />
          </ProtectedRoute>
        } />

        <Route path="/reports/pnb-statement" element={
          <ProtectedRoute requiredAccess="Admin">
            <PNBStatement />
          </ProtectedRoute>
        } />

        <Route path="/reports/gstr2a-matching" element={
          <ProtectedRoute requiredAccess="Reports">
            <GSTR2AMatching />
          </ProtectedRoute>
        } />

        <Route path="/reports/shikhar-scheme-update" element={
          <ProtectedRoute requiredAccess="Admin">
            <ShikharSchemeUpdate />
          </ProtectedRoute>
        } />
        <Route path="/reports/godrej-scheme-update" element={
          <ProtectedRoute requiredAccess="Admin">
            <GodrejSchemeUpdate />
          </ProtectedRoute>
        } />

        {/* Edit Pages */}
        <Route path="/account-master/edit/:id" element={
          <ProtectedRoute requiredAccess="Account Master">
            <EditAccountMaster />
          </ProtectedRoute>
        } />
        <Route path="/invoicing/edit/:id" element={
          <ProtectedRoute requiredAccess="Invoicing">
            <EditInvoicing />
          </ProtectedRoute>
        } />
        <Route path="/godown-transfer/edit/:id" element={
          <ProtectedRoute requiredAccess="Godown Transfer">
            <EditGodownTransfer />
          </ProtectedRoute>
        } />
        <Route path="/db/account-master/edit/:id" element={
          <ProtectedRoute requiredAccess="Account Master">
            <EditAccountMaster />
          </ProtectedRoute>
        } />
        <Route path="/db/invoicing/edit/:id" element={
          <ProtectedRoute requiredAccess="Invoicing">
            <EditInvoicing />
          </ProtectedRoute>
        } />
        <Route path="/db/godown-transfer/edit/:id" element={
          <ProtectedRoute requiredAccess="Godown Transfer">
            <EditGodownTransfer />
          </ProtectedRoute>
        } />

        {/* Add missing edit routes for Cash Receipt and Payment */}
        <Route path="/cash-receipts/edit/:id" element={
          <ProtectedRoute requiredAccess="Cash Receipts">
            <CashReceipt />
          </ProtectedRoute>
        } />
        <Route path="/cash-payments/edit/:id" element={
          <ProtectedRoute requiredAccess="Cash Payments">
            <CashPayment />
          </ProtectedRoute>
        } />
        <Route path="/db/cash-receipts/edit/:id" element={
          <ProtectedRoute requiredAccess="Cash Receipts">
            <CashReceipt />
          </ProtectedRoute>
        } />
        <Route path="/db/cash-payments/edit/:id" element={
          <ProtectedRoute requiredAccess="Cash Payments">
            <CashPayment />
          </ProtectedRoute>
        } />

        {/* Approved Section */}
        <Route path="/approved/account-master" element={
          <ProtectedRoute requiredAccess="Admin">
            <AccountMasterApproved />
          </ProtectedRoute>
        } />
        <Route path="/approved/invoicing" element={
          <ProtectedRoute requiredAccess="Admin">
            <InvoicingApproved />
          </ProtectedRoute>
        } />
        <Route path="/approved/purchases" element={
          <ProtectedRoute requiredAccess="Admin">
            <PurchasesApproved />
          </ProtectedRoute>
        } />
        <Route path="/approved/godown-transfer" element={
          <ProtectedRoute requiredAccess="Admin">
            <GodownTransferApproved />
          </ProtectedRoute>
        } />
        <Route path="/approved/cash-receipts" element={
          <ProtectedRoute requiredAccess="Admin">
            <CashReceiptApproved />
          </ProtectedRoute>
        } />
        <Route path="/approved/cash-payments" element={
          <ProtectedRoute requiredAccess="Admin">
            <CashPaymentApproved />
          </ProtectedRoute>
        } />

        <Route path="/push-notifications" element={
          <ProtectedRoute requiredAccess="Admin">
            <PushNotifications />
          </ProtectedRoute>
        } />

        <Route path="/app-orders" element={
          <ProtectedRoute requiredAccess="App Orders">
            <AppOrders />
          </ProtectedRoute>
        } />

        <Route path="/app-schemes" element={
          <ProtectedRoute requiredAccess="App Schemes">
            <AppSchemes />
          </ProtectedRoute>
        } />

        <Route path="/app-listings" element={
          <ProtectedRoute requiredAccess="App Listings">
            <AppListings />
          </ProtectedRoute>
        } />

        {/* Attendance Routes */}
        <Route path="/attendance" element={
          <ProtectedRoute>
            <Attendance />
          </ProtectedRoute>
        } />
        <Route path="/attendance/history" element={
          <ProtectedRoute>
            <AttendanceHistory />
          </ProtectedRoute>
        } />
        <Route path="/admin/attendance" element={
          <ProtectedRoute requiredAccess="Admin">
            <AdminAttendance />
          </ProtectedRoute>
        } />
      </Route>

      {/* WhatsApp Inbox — full-screen, no app sidebar/header */}
      <Route path="/whatsapp-inbox" element={
        <ProtectedRoute requiredAccess="WhatsApp Inbox">
          <WhatsAppInbox />
        </ProtectedRoute>
      } />

      {/* Print Layout - No sidebar/header needed */}
      <Route path="/printInvoicing" element={<PrintInvoicing />} />
      <Route path="/printAccount" element={<PrintAccount />} />
      <Route path="/printGodown" element={<PrintGodown />} />
      <Route path="/print" element={<PrintCashReceipt />} />
      <Route path="/printInvoice" element={<PrintInvoicing />} />
      {/* Mandatory Docs - No sidebar/header */}
      <Route path="/mandatory-docs" element={
        <ProtectedRoute>
          <MandatoryDocs />
        </ProtectedRoute>
      } />

      {/* Internal route for PDF generation - NO LOGIN REQUIRED */}
      <Route path="/internal/print/invoice/:id" element={<PdfInvoicePrintPage />} />
      <Route path="/print/bulk-cash-receipts" element={<PrintBulkCashReceipts />} />
      <Route path="/print/godown-stock/:godownCode" element={<PrintGodownStock />} />

      {/* Public product page — accessible without login (used by Meta catalogue links) */}
      <Route path="/product/:code" element={<ProductPage />} />

      {/* Fallback Route */}
      <Route path="*" element={<NotFound />} />
    </Routes>
    </>
  );
};

import useActivityTracker from './hooks/useActivityTracker';

export default function App() {
  return (
    <>
      <ToastContainer position="bottom-right" autoClose={3000} />
      <AppUpdatePrompt />
      <Router>
        <AuthProvider>
          <ScrollToTop />
          <MetaController />
          <AppRoutes />
        </AuthProvider>
      </Router>
    </>
  );
}
