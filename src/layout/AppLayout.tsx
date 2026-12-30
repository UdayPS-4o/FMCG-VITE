import { SidebarProvider, useSidebar } from "../context/SidebarContext";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import React, { useState, useEffect, useRef } from "react";
import AppHeader from "./AppHeader";
import AppSidebar from "./AppSidebar";
import Backdrop from "./Backdrop";
import BottomNav from "../components/navigation/BottomNav";
import useAttendanceCheck from "../hooks/useAttendanceCheck";
import usePushSubscription from "../hooks/usePushSubscription";
import useLiveLocationTracking from "../hooks/useLiveLocationTracking";
import useSmoothScroll from "../hooks/useSmoothScroll";
import ErrorBoundary from "../components/common/ErrorBoundary";
import GlobalMessageNotification from "../components/common/GlobalMessageNotification";
import { PulseLoadAnimation } from "../components/ui/loading";

const LayoutContent: React.FC = () => {
  const { isExpanded, isHovered, isMobileOpen, toggleMobileSidebar } = useSidebar();
  const [isDesktop, setIsDesktop] = useState(window.innerWidth >= 1024);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const prevPathnameRef = useRef(location.pathname);
  const { hasMarkedToday, isLoading, shouldHideNavigation, isNavigating } = useAttendanceCheck();
  usePushSubscription();
  useSmoothScroll();
  useLiveLocationTracking(hasMarkedToday, isLoading);

  useEffect(() => {
    const handleResize = () => {
      setIsDesktop(window.innerWidth >= 1024);
    };

    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        isMobileOpen &&
        sidebarRef.current &&
        !sidebarRef.current.contains(event.target as Node)
      ) {
        toggleMobileSidebar();
      }
    };

    if (isMobileOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    } else {
      document.removeEventListener("mousedown", handleClickOutside);
    }

    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [isMobileOpen, toggleMobileSidebar]);

  useEffect(() => {
    if (prevPathnameRef.current !== location.pathname) {
      if (isMobileOpen) {
        toggleMobileSidebar();
      }
    }
    prevPathnameRef.current = location.pathname;
  }, [location.pathname, isMobileOpen, toggleMobileSidebar]);

  // Redirect to attendance page if not marked and trying to access other pages
  // But only redirect if we're not already in the process of navigating
  useEffect(() => {
    if (shouldHideNavigation && location.pathname !== '/attendance' && !isLoading && !isNavigating) {
      // Add a small delay to prevent interference with navigation after attendance marking
      const timer = setTimeout(() => {
        if (shouldHideNavigation && location.pathname !== '/attendance' && !isNavigating) {
          navigate('/attendance');
        }
      }, 50);
      
      return () => clearTimeout(timer);
    }
  }, [shouldHideNavigation, location.pathname, navigate, isLoading, isNavigating]);

  // Show loading state while checking attendance
  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-gray-900">
        <div className="text-center">
          <PulseLoadAnimation size="md" />
          <p className="text-gray-600 dark:text-gray-400 mt-4">Checking attendance status...</p>
        </div>
      </div>
    );
  }

  const showHeader = !isDesktop || shouldHideNavigation;

  return (
    <div className="min-h-screen xl:flex bg-gray-50 dark:bg-gray-900">
      {/* Global Message Notification - appears on all pages */}
      <ErrorBoundary silent><GlobalMessageNotification /></ErrorBoundary>
      
      {/* Mobile backdrop for sidebar */}
      {!shouldHideNavigation && <Backdrop />}
      
      {/* Only show sidebar if attendance is marked or on attendance/login pages */}
      {!shouldHideNavigation && (
        <div>
          <AppSidebar ref={sidebarRef} />
        </div>
      )}
      {/* No transition on the margin: animating it re-lays out the whole page every frame,
          which makes the sidebar crawl on heavy pages like the dashboard. */}
      <div
        className={`flex-1 flex flex-col ${
          !shouldHideNavigation && (isExpanded || isHovered) ? "lg:ml-[290px]" : 
          !shouldHideNavigation ? "lg:ml-[90px]" : "ml-0"
        } ${isMobileOpen ? "ml-0" : ""}`}
      >
        {/* Desktop: the sidebar dock replaces the header. Keep the header on mobile,
            and whenever the sidebar is hidden (attendance not marked) so logout stays reachable. */}
        {showHeader && <AppHeader />}
        <div className={`mx-auto w-full max-w-(--breakpoint-2xl) flex-1
          ${isDesktop ? "p-4 md:p-6 pb-16 lg:pb-4" : "p-2 pb-20"}
          ${!shouldHideNavigation && (isExpanded || isHovered) ? "lg:pt-6" : "lg:pt-4"}`}
          // Room for the header only on desktop, where it is fixed over the content.
          // On mobile it is sticky and already takes its own space.
          style={showHeader && isDesktop ? { paddingTop: '4rem' } : undefined}
        >
          <ErrorBoundary resetKey={location.pathname}><Outlet /></ErrorBoundary>
        </div>
        {/* Only show bottom navigation if attendance is marked or on attendance/login pages */}
        {!shouldHideNavigation && <BottomNav />}
      </div>
    </div>
  );
};

const AppLayout: React.FC = () => {
  return (
    <SidebarProvider>
      <LayoutContent />
    </SidebarProvider>
  );
};

export default AppLayout;
