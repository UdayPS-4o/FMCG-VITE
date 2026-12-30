import React, { forwardRef } from 'react';
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  BoxIcon,
  DatabaseIcon,
  UserIcon,
  CashReceiptIcon,
  CashPaymentIcon,
  InvoiceIcon,
  WarehouseIcon,
  DashboardIcon
} from '../components/icons';
import { useSidebar } from "../context/SidebarContext";
import constants from '../constants';
import GlassSurface from '../components/glass/GlassSurface';
import { ThemeToggleButton } from '../components/common/ThemeToggleButton';
import MessagesBell from '../components/header/MessagesBell';

// Add missing icon components
const ChevronDownIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    className={className}
    fill="none"
    stroke="currentColor"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={2}
      d="M19 9l-7 7-7-7"
    />
  </svg>
);

const HorizontaLDots: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    className={className}
    fill="none"
    stroke="currentColor"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={2}
      d="M5 12h.01M12 12h.01M19 12h.01M6 12a1 1 0 11-2 0 1 1 0 012 0zm7 0a1 1 0 11-2 0 1 1 0 012 0zm7 0a1 1 0 11-2 0 1 1 0 012 0z"
    />
  </svg>
);

// Add LogoutIcon component
const LogoutIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    className={className}
    fill="none"
    stroke="currentColor"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={2}
      d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1"
    />
  </svg>
);

const BellIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    className={className}
    fill="none"
    stroke="currentColor"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={2}
      d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"
    />
  </svg>
);

const AppOrdersIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
      d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z" />
  </svg>
);

const AttendanceIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    className={className}
    fill="none"
    stroke="currentColor"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={2}
      d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"
    />
  </svg>
);

const HamburgerIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    className={className}
    fill="none"
    stroke="currentColor"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={2}
      d="M4 6h16M4 12h16M4 18h16"
    />
  </svg>
);

interface SubNavItem {
  name: string;
  path: string;
  pro?: boolean;
  new?: boolean;
  /** Label shown to non-admin users instead of `name` */
  staffName?: string;
}

interface NavItem {
  icon: React.ReactNode;
  name: string;
  path?: string;
  subItems?: SubNavItem[];
}

interface User {
  id: number;
  name: string;
  username: string;
  password: string;
  routeAccess: string[];
  powers: string[];
  token?: string;
  subgroup?: {
    title: string;
    subgroupCode?: string;
  } | null;
  reportsAccess?: string[];
}

// Create an admin attendance icon
const AdminAttendanceIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    className={className}
    fill="none"
    stroke="currentColor"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={2}
      d="M9 5H7a2 2 0 00-2 2v10a2 2 0 002 2h8a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-3 7h3m-3 4h3m-6-4h.01M9 16h.01"
    />
  </svg>
);

const fmcgItems: NavItem[] = [
  {
    icon: <DashboardIcon />,
    name: "Dashboard",
    path: "/dashboard",
  },
  {
    icon: <AttendanceIcon />,
    name: "Attendance",
    path: "/attendance",
  },
  {
    icon: <AdminAttendanceIcon />,
    name: "Admin Attendance",
    path: "/admin/attendance",
  },
  {
    icon: <UserIcon />,
    name: "Account Master",
    subItems: [
      { name: "New Account", path: "/account-master", pro: false },
      { name: "Update Account Master", path: "/account-master/update", pro: false },
      { name: "Account Update Log", staffName: "My Update Activity", path: "/account-master/log", pro: false },
    ],
  },
  {
    icon: <InvoiceIcon />,
    name: "Invoicing",
    path: "/invoicing",
  },
  {
    icon: <InvoiceIcon />,
    name: "Purchases",
    subItems: [
      { name: "New Purchase", path: "/purchases/new", pro: false },
      { name: "Godrej Purchase Import", path: "/purchases/godrej-import", pro: false },
    ],
  },
  {
    icon: <WarehouseIcon />,
    name: "Godown Transfer",
    path: "/godown-transfer",
  },
  {
    icon: <CashReceiptIcon />,
    name: "Cash Receipt",
    path: "/cash-receipt",
  },
  {
    icon: <CashPaymentIcon />,
    name: "Cash Payment",
    path: "/cash-payment",
  },
  {
    icon: <UserIcon />,
    name: "Add User",
    path: "/add-user",
  },
  {
    icon: <AppOrdersIcon />,
    name: "App Orders",
    path: "/app-orders",
  },
  {
    icon: <BoxIcon />, // using box icon as a fallback
    name: "App Schemes",
    path: "/app-schemes",
  },
  {
    icon: <BoxIcon />, // using box icon as a fallback
    name: "App Listings",
    path: "/app-listings",
  },
  {
    icon: <BellIcon />,
    name: "Push Notifications",
    path: "/push-notifications",
  },
  {
    icon: (
      <svg fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" style={{width:'1em',height:'1em'}}>
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z" />
      </svg>
    ),
    name: "WhatsApp Inbox",
    path: "/whatsapp-inbox",
  },
  {
    icon: <DatabaseIcon />,
    name: "Database",
    subItems: [
      { name: "Account Master", path: "/db/account-master", pro: false },
      { name: "Invoicing", path: "/db/invoicing", pro: false },
      { name: "Purchases", path: "/db/purchases", pro: false },
      { name: "Godown Transfer", path: "/db/godown-transfer", pro: false },
      { name: "Cash Receipts", path: "/db/cash-receipts", pro: false },
      { name: "Cash Payments", path: "/db/cash-payments", pro: false },
      { name: "DBF Print", path: "/db/dbf-print", pro: false },
    ],
  },
  {
    icon: <BoxIcon />,
    name: "Approved",
    subItems: [
      { name: "Account Master", path: "/approved/account-master", pro: false },
      { name: "Invoicing", path: "/approved/invoicing", pro: false },
      { name: "Purchases", path: "/approved/purchases", pro: false },
      { name: "Godown Transfer", path: "/approved/godown-transfer", pro: false },
      { name: "Cash Receipts", path: "/approved/cash-receipts", pro: false },
      { name: "Cash Payments", path: "/approved/cash-payments", pro: false },
    ],
  },
  {
    icon: <DatabaseIcon />,
    name: "Reports",
    subItems: [
      { name: "Item Wise Sales", path: "/reports/item-wise-sales", pro: false },
      { name: "Item Wise Purchase", path: "/reports/item-wise-purchase", pro: false },
      { name: "Godown Stock Register", path: "/reports/godown-stock-register", pro: false },
      { name: "Item Wise Stock Register", path: "/reports/item-wise-stock-register", pro: false },
      { name: "Bills Delivery Register", path: "/reports/bills-delivery-register", pro: false },
      { name: "Cash Book", path: "/reports/cash-book", pro: false },
      { name: "Party Ledger", path: "/reports/party-ledger", pro: false },
      { name: "Print Van Loading", path: "/reports/van-loading", pro: false },
      { name: "PNB Stock Statement", path: "/reports/pnb-stock-statement", pro: false },
      { name: "PNB Statement", path: "/reports/pnb-statement", pro: false },
      { name: "GSTR - Match Pur. B2B with GSTR2A", path: "/reports/gstr2a-matching", pro: false },
      { name: "Shikhar Scheme Update", path: "/reports/shikhar-scheme-update", pro: false, new: true },
      { name: "Godrej Scheme Update", path: "/reports/godrej-scheme-update", pro: false, new: true },
    ],
  }
];

// Squircle icon colours used by the Glass Obsidian theme (ignored by other themes)
const ICON_TINTS: Record<string, string> = {
  "Dashboard": "blue",
  "Attendance": "green",
  "Admin Attendance": "green",
  "Account Master": "indigo",
  "Invoicing": "orange",
  "Purchases": "purple",
  "Godown Transfer": "teal",
  "Cash Receipt": "mint",
  "Cash Payment": "red",
  "Add User": "gray",
  "App Orders": "pink",
  "App Schemes": "yellow",
  "App Listings": "orange",
  "Push Notifications": "red",
  "WhatsApp Inbox": "green",
  "Database": "gray",
  "Approved": "green",
  "Reports": "indigo",
  "Logout": "gray",
};

const navItems: NavItem[] = [];

const othersItems: NavItem[] = [];

const AppSidebar = React.forwardRef<HTMLElement>((_props, ref) => {
  const { isExpanded, isMobileOpen, isHovered, setIsHovered, toggleMobileSidebar, toggleSidebar } = useSidebar();
  const location = useLocation();
  const navigate = useNavigate();
  const [user, setUser] = useState<User | null>(null);
  const [filteredItems, setFilteredItems] = useState<NavItem[]>([]);
  const [pendingOrderCount, setPendingOrderCount] = useState(0);

  // On desktop the header is gone, so the dock carries its theme picker and bell.
  // On mobile the header still shows them, so the dock leaves them out.
  const [isDesktop, setIsDesktop] = useState(window.innerWidth >= 1024);
  useEffect(() => {
    const onResize = () => setIsDesktop(window.innerWidth >= 1024);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Fetch pending app-order count (Admin only)
  useEffect(() => {
    const fetchPending = async () => {
      try {
        const token = localStorage.getItem('token');
        if (!token) return;
        const res = await fetch(`${constants.baseURL}/api/app/admin/stats`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const data = await res.json();
          setPendingOrderCount(data.pending || 0);
        }
      } catch { /* silent */ }
    };
    fetchPending();
    const interval = setInterval(fetchPending, 60_000); // refresh every minute
    return () => clearInterval(interval);
  }, []);

  // Fetch WhatsApp unread message count (same endpoint the inbox uses for its "Unread" tab)
  const [whatsappUnreadCount, setWhatsappUnreadCount] = useState(0);
  const fetchWhatsappUnread = useCallback(async () => {
    try {
      const res = await fetch(`${import.meta.env.VITE_API_URL || ''}/api/whatsapp-ui/stats`, { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        if (data.ok) setWhatsappUnreadCount(data.totalUnread || 0);
      }
    } catch { /* silent */ }
  }, []);
  useEffect(() => {
    fetchWhatsappUnread();
    const interval = setInterval(fetchWhatsappUnread, 30_000);
    // The inbox fires this after marking a chat read, so the badge updates immediately
    window.addEventListener('whatsapp-unread-changed', fetchWhatsappUnread);
    return () => {
      clearInterval(interval);
      window.removeEventListener('whatsapp-unread-changed', fetchWhatsappUnread);
    };
  }, [fetchWhatsappUnread]);

  const [openSubmenu, setOpenSubmenu] = useState<{
    type: "main" | "others" | "fmcg";
    index: number;
  } | null>(null);
  const [subMenuHeight, setSubMenuHeight] = useState<Record<string, number>>(
    {}
  );
  const subMenuRefs = useRef<Record<string, HTMLDivElement | null>>({});

  // Fetch user data when component mounts
  useEffect(() => {
    const fetchUserData = async () => {
      try {
        const token = localStorage.getItem('token');
        if (!token) {
          navigate('/login');
          return;
        }

        const response = await fetch(`${constants.baseURL}/api/checkIsAuth`, {
          headers: {
            'Authorization': `Bearer ${token}`
          }
        });
        
        if (response.ok) {
          const data = await response.json();
          if (data.authenticated && data.user) {
            setUser(data.user);
          } else {
            // Redirect to login if not authenticated
            localStorage.removeItem('token');
            navigate('/login');
          }
        } else if (response.status === 401 || response.status === 403) {
          localStorage.removeItem('token');
          navigate('/login');
        }
      } catch (error) {
        // Network not ready (e.g. app just resumed) - keep the session
        console.error('Error fetching user data:', error);
        try {
          const cached = localStorage.getItem('user');
          if (cached) setUser(JSON.parse(cached));
        } catch { /* ignore */ }
      }
    };

    fetchUserData();
  }, [navigate]);

  // Filter menu items based on user access rights
  useEffect(() => {
    if (!user) {
      setFilteredItems([]);
      return;
    }

    // Debug: Print user access rights to console
    console.log("User routeAccess:", user.routeAccess);
    console.log("User powers:", user.powers);

    // If user has Admin access, show all items except regular attendance
    if (user.routeAccess.includes('Admin')) {
      console.log("User has Admin access, showing all menu items (excluding regular attendance)");
      setFilteredItems(fmcgItems.filter(item =>
        item.name !== 'Attendance'
      ));
      return;
    }

    // Filter items based on user's routeAccess
    const filtered = fmcgItems.filter(item => {
      // Special case for "Add User" - only show for Admin
      if (item.name === "Add User") {
        return false;
      }

      // Only show push notifications for admin
      if (item.name === "Push Notifications") {
        return false;
      }

      // Special case for "Bills Delivery Register" - only show for Admin
      if (item.name === "Bills Delivery Register") {
        return false;
      }

      // Removed the hardcoded admin blocks for App Listings and App Schemes

      // Filter main menu items with direct paths
      if (item.path) {
        // Show different attendance options based on user role
        if (item.name === "Attendance") {
          // Show attendance marking page only for non-admin users
          return !user.routeAccess.includes('Admin');
        }
        if (item.name === "Admin Attendance") {
          // Show admin attendance portal only for admin users
          return user.routeAccess.includes('Admin');
        }
        if (item.name === "Dashboard" && !user.routeAccess.includes('Dashboard')) return false;
        if (item.name === "Account Master" && !user.routeAccess.includes('Account Master')) return false;
        if (item.name === "Invoicing" && !user.routeAccess.includes('Invoicing')) return false;
        if (item.name === "Purchases" && !user.routeAccess.includes('Purchases')) return false;
        if (item.name === "Godown Transfer" && !user.routeAccess.includes('Godown Transfer')) return false;
        if (item.name === "Cash Receipt" && !user.routeAccess.includes('Cash Receipts')) return false;
        if (item.name === "Cash Payment" && !user.routeAccess.includes('Cash Payments')) return false;
        if (item.name === "WhatsApp Inbox" && !user.routeAccess.includes('WhatsApp Inbox')) return false;
        if (item.name === "App Orders" && !user.routeAccess.includes('App Orders')) return false;
        if (item.name === "App Schemes" && !user.routeAccess.includes('App Schemes')) return false;
        if (item.name === "App Listings" && !user.routeAccess.includes('App Listings')) return false;
        return true;
      }

      // For items with subitems, handle properly
      if (item.subItems) {
        // Special case for "Approved" section - only show to Admin
        if (item.name === "Approved") {
          return user.routeAccess.includes('Admin');
        }
        // Special case for "Reports" section
        if (item.name === "Reports") {
          if (!user.routeAccess.includes('Reports')) return false;
          
          if (user.reportsAccess && user.reportsAccess.length > 0) {
            item.subItems = item.subItems.filter(r => user.reportsAccess?.includes(r.name));
          } else if (!user.routeAccess.includes('Admin')) {
            // Filter reports for non-admins if no explicit reportsAccess is set
            item.subItems = item.subItems.filter(r => r.name !== "PNB Statement" && r.name !== "Shikhar Scheme Update" && r.name !== "Godrej Scheme Update");
          }
          
          return item.subItems.length > 0;
        }

        // Account Master section (New Account / Update Account Master)
        if (item.name === "Account Master") {
          return user.routeAccess.includes('Account Master');
        }

        // Purchases section (New Purchase / Godrej Purchase Import)
        if (item.name === "Purchases") {
          return user.routeAccess.includes('Purchases');
        }

        // For Database section, filter subitems based on user access
        if (item.name === "Database") {
          const accessibleSubItems = item.subItems.filter(subItem => {
            if (subItem.name === "Account Master") return user.routeAccess.includes('Account Master');
            if (subItem.name === "Invoicing") return user.routeAccess.includes('Invoicing');
            if (subItem.name === "Purchases") return user.routeAccess.includes('Purchases');
            if (subItem.name === "Godown Transfer") return user.routeAccess.includes('Godown Transfer');
            if (subItem.name === "Cash Receipts") return user.routeAccess.includes('Cash Receipts');
            if (subItem.name === "Cash Payments") return user.routeAccess.includes('Cash Payments');
            if (subItem.name === "DBF Print") return user.routeAccess.includes('Admin');
            return false;
          });
          
          // Only show Database section if it has accessible subitems
          if (accessibleSubItems.length === 0) {
            return false;
          }
          
          // Create a new item with only the accessible subitems
          item.subItems = accessibleSubItems;
          return true;
        }
        
        // Filter subitems for other sections
        const filteredSubItems = item.subItems.filter(subItem => {
          if (subItem.name === "Account Master") return user.routeAccess.includes('Account Master');
          if (subItem.name === "Invoicing") return user.routeAccess.includes('Invoicing');
          if (subItem.name === "Purchases") return user.routeAccess.includes('Purchases');
          if (subItem.name === "Godown Transfer") return user.routeAccess.includes('Godown Transfer');
          if (subItem.name === "Cash Receipts") return user.routeAccess.includes('Cash Receipts');
          if (subItem.name === "Cash Payments") return user.routeAccess.includes('Cash Payments');
          return false;
        });
        
        // If all subitems are filtered out, don't show the parent item
        if (filteredSubItems.length === 0) {
          return false;
        }
        
        // Update the item with filtered subitems
        item.subItems = filteredSubItems;
        return true;
      }

      return false;
    });

    console.log("Filtered menu items:", filtered.map(item => item.name));
    setFilteredItems(filtered);
  }, [user]);

  const isActive = useCallback(
    (path: string) => location.pathname === path,
    [location.pathname]
  );

  useEffect(() => {
    let submenuMatched = false;
    ["main", "others", "fmcg"].forEach((menuType) => {
      const items = menuType === "main" 
        ? navItems 
        : menuType === "others" 
          ? othersItems 
          : filteredItems;
      items.forEach((nav, index) => {
        if (nav.subItems) {
          nav.subItems.forEach((subItem) => {
            if (isActive(subItem.path)) {
              setOpenSubmenu({
                type: menuType as "main" | "others" | "fmcg",
                index,
              });
              submenuMatched = true;
            }
          });
        }
      });
    });

    if (!submenuMatched) {
      setOpenSubmenu(null);
    }
  }, [location, isActive, filteredItems]);

  useEffect(() => {
    if (openSubmenu !== null) {
      const key = `${openSubmenu.type}-${openSubmenu.index}`;
      if (subMenuRefs.current[key]) {
        setSubMenuHeight((prevHeights) => ({
          ...prevHeights,
          [key]: subMenuRefs.current[key]?.scrollHeight || 0,
        }));
      }
    }
  }, [openSubmenu]);

  const handleSubmenuToggle = (index: number, menuType: "main" | "others" | "fmcg") => {
    setOpenSubmenu((prevOpenSubmenu) => {
      if (
        prevOpenSubmenu &&
        prevOpenSubmenu.type === menuType &&
        prevOpenSubmenu.index === index
      ) {
        return null;
      }
      return { type: menuType, index };
    });
  };

  // Fix the handleLogout function
  const handleLogout = async () => {
    try {
      const token = localStorage.getItem('token');
      const response = await fetch(`${constants.baseURL}/api/logout`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });
      
      if (response.ok) {
        // Clear any locally stored data
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        // Redirect to login page
        navigate('/login');
      }
    } catch (error) {
      console.error('Logout error:', error);
      // Still try to clear data and redirect even if API call fails
      localStorage.removeItem('token');
      localStorage.removeItem('user');
      navigate('/login');
    }
  };

  // Close mobile sidebar on item click
  const handleItemClick = () => {
    if (isMobileOpen) {
      toggleMobileSidebar();
    }
  };

  const renderMenuItems = (items: NavItem[], menuType: "main" | "others" | "fmcg") => (
    <ul className="flex flex-col gap-4">
      {items.map((nav, index) => (
        <li key={nav.name}>
          {nav.subItems ? (
            <button
              onClick={() => handleSubmenuToggle(index, menuType)}
              className={`menu-item group ${
                openSubmenu?.type === menuType && openSubmenu?.index === index
                  ? "menu-item-active"
                  : "menu-item-inactive"
              } cursor-pointer ${
                !isExpanded && !isHovered
                  ? "lg:justify-center"
                  : "justify-start"
              }`}
            >
              <span
                data-tint={ICON_TINTS[nav.name]}
                className={`menu-item-icon-size  ${
                  openSubmenu?.type === menuType && openSubmenu?.index === index
                    ? "menu-item-icon-active"
                    : "menu-item-icon-inactive"
                }`}
              >
                {nav.icon}
              </span>
              {(isExpanded || isHovered || isMobileOpen) && (
                <span className="menu-item-text">{nav.name}</span>
              )}
              {(isExpanded || isHovered || isMobileOpen) && (
                <ChevronDownIcon
                  className={`ml-auto w-5 h-5 transition-transform duration-200 ${
                    openSubmenu?.type === menuType &&
                    openSubmenu?.index === index
                      ? "rotate-180 text-brand-500"
                      : ""
                  }`}
                />
              )}
            </button>
          ) : (
            nav.path && (
              <Link
                to={nav.path}
                onClick={handleItemClick}
                className={`menu-item group ${
                  isActive(nav.path) ? "menu-item-active" : "menu-item-inactive"
                }`}
              >
                <span
                  data-tint={ICON_TINTS[nav.name]}
                  className={`menu-item-icon-size ${
                    isActive(nav.path)
                      ? "menu-item-icon-active"
                      : "menu-item-icon-inactive"
                  }`}
                >
                  {nav.icon}
                </span>
                {(isExpanded || isHovered || isMobileOpen) && (
                  <span className="menu-item-text">{nav.name}</span>
                )}
                {/* Pending badge for App Orders */}
                {nav.name === "App Orders" && pendingOrderCount > 0 && (isExpanded || isHovered || isMobileOpen) && (
                  <span className="ml-auto bg-red-500 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full min-w-[18px] text-center leading-tight">
                    {pendingOrderCount > 99 ? '99+' : pendingOrderCount}
                  </span>
                )}
                {/* Unread badge for WhatsApp Inbox */}
                {nav.name === "WhatsApp Inbox" && whatsappUnreadCount > 0 && (isExpanded || isHovered || isMobileOpen) && (
                  <span className="ml-auto bg-red-500 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full min-w-[18px] text-center leading-tight">
                    {whatsappUnreadCount > 99 ? '99+' : whatsappUnreadCount}
                  </span>
                )}
              </Link>
            )
          )}
          {nav.subItems && (isExpanded || isHovered || isMobileOpen) && (
            <div
              ref={(el) => {
                subMenuRefs.current[`${menuType}-${index}`] = el;
              }}
              className="overflow-hidden transition-all duration-300"
              style={{
                height:
                  openSubmenu?.type === menuType && openSubmenu?.index === index
                    ? `${subMenuHeight[`${menuType}-${index}`]}px`
                    : "0px",
              }}
            >
              <ul className="mt-2 space-y-1 ml-9">
                {nav.subItems.map((subItem) => (
                  <li key={subItem.name}>
                    <Link
                      to={subItem.path}
                      className={`menu-dropdown-item ${
                        isActive(subItem.path)
                          ? "menu-dropdown-item-active"
                          : "menu-dropdown-item-inactive"
                      }`}
                    >
                      {subItem.staffName && !user?.routeAccess?.includes('Admin') ? subItem.staffName : subItem.name}
                      <span className="flex items-center gap-1 ml-auto">
                        {subItem.new && (
                          <span
                            className={`ml-auto ${
                              isActive(subItem.path)
                                ? "menu-dropdown-badge-active"
                                : "menu-dropdown-badge-inactive"
                            } menu-dropdown-badge`}
                          >
                            new
                          </span>
                        )}
                        {subItem.pro && (
                          <span
                            className={`ml-auto ${
                              isActive(subItem.path)
                                ? "menu-dropdown-badge-active"
                                : "menu-dropdown-badge-inactive"
                            } menu-dropdown-badge`}
                          >
                            pro
                          </span>
                        )}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </li>
      ))}
    </ul>
  );

  return (
    <aside
      ref={ref}
      className={`app-sidebar has-glisse fixed flex flex-col lg:mt-0 top-0 px-5 left-0 bg-white dark:bg-gray-900 dark:border-gray-800 text-gray-900 h-screen max-lg:transition-transform max-lg:duration-200 max-lg:ease-out z-[999] max-lg:z-[100001] max-lg:h-dvh max-lg:pt-[env(safe-area-inset-top)] max-lg:pb-[env(safe-area-inset-bottom)] border-r border-gray-200 
        ${
          isExpanded || isMobileOpen
            ? "w-[290px]"
            : isHovered
            ? "w-[290px]"
            : "w-[90px]"
        }
        ${isMobileOpen ? "translate-x-0" : "-translate-x-full"}
        lg:translate-x-0`}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      <GlassSurface />
      <div
        className={`py-4 lg:py-8 flex ${
          !isExpanded && !isHovered ? "lg:justify-center" : "justify-start"
        }`}
      >
        {/* Hamburger icon button - only visible on desktop */}
        <button
          onClick={toggleSidebar}
          className="hidden lg:flex items-center justify-center p-2 text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-800 rounded-lg transition-colors duration-200"
          aria-label="Toggle sidebar"
        >
          <HamburgerIcon className="w-5 h-5" />
        </button>
      </div>
      <div className="flex flex-col overflow-y-auto duration-300 ease-linear no-scrollbar flex-grow">
        <nav className="mb-6">
          <div className="flex flex-col gap-4">
            <div>
              <h2
                className={`mb-4 text-xs uppercase flex leading-[20px] text-gray-400 ${
                  !isExpanded && !isHovered
                    ? "lg:justify-center"
                    : "justify-start"
                }`}
              >
                {isExpanded || isHovered || isMobileOpen ? (
                  "FMCG"
                ) : (
                  <HorizontaLDots className="size-6" />
                )}
              </h2>
              {/* Use filtered items instead of all fmcgItems */}
              {renderMenuItems(filteredItems, "fmcg")}
            </div>
          </div>
        </nav>
      </div>
      
      {/* Action dock: user, theme, notifications, logout. Stacks vertically when the sidebar is collapsed. */}
      <div
        className={`sidebar-dock relative z-10 mt-auto mb-4 pt-3 border-t border-gray-200 dark:border-gray-800 flex items-center gap-2 ${
          isExpanded || isHovered || isMobileOpen ? "flex-row justify-between" : "flex-col"
        }`}
      >
        <div
          title={
            user
              ? `${user.name}${!user.routeAccess.includes('Admin') ? ` · ${user.subgroup?.title || 'No subgroup'}` : ''}`
              : undefined
          }
          className={`w-10 h-10 shrink-0 rounded-full flex items-center justify-center font-medium ${
            user ? "bg-green-100 text-green-700" : "bg-gray-200 dark:bg-gray-700 animate-pulse"
          }`}
        >
          {user ? (user.name ? user.name.charAt(0).toUpperCase() : "U") : null}
        </div>
        {!isDesktop && user && (
          <span className="flex-1 min-w-0 truncate text-sm font-medium text-gray-700 dark:text-gray-200">
            {user.name}
          </span>
        )}
        {isDesktop && <ThemeToggleButton placement="top" />}
        {isDesktop && <MessagesBell />}
        <button
          onClick={handleLogout}
          title="Logout"
          aria-label="Logout"
          className="flex items-center justify-center w-10 h-10 shrink-0 rounded-full border border-gray-200 bg-white text-gray-600 hover:bg-gray-100 hover:text-red-600 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700"
        >
          <LogoutIcon className="w-5 h-5" />
        </button>
      </div>
    </aside>
  );
});

export default AppSidebar;