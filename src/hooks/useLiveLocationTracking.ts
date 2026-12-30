import { useEffect } from 'react';
import useAuth from './useAuth';
import liveLocationTracker from '../services/liveLocationTracker';

/**
 * Keeps live location tracking running app-wide for staff who have checked in
 * today. Admins are never tracked. Tracking stops on logout and at the end of the day;
 * the next check-in starts it again, even if the app was left open overnight.
 */
const useLiveLocationTracking = (hasMarkedToday: boolean, isLoading: boolean) => {
  const { user, isAuthenticated } = useAuth();
  const isAdmin = !!user?.routeAccess?.includes('Admin');
  const shouldTrack = isAuthenticated && !!user && !isAdmin && !isLoading && hasMarkedToday;

  const userId = user ? String(user.id) : '';

  useEffect(() => {
    if (shouldTrack) {
      void liveLocationTracker.start(userId);
    } else if (!isAuthenticated) {
      void liveLocationTracker.stop();
    }
  }, [shouldTrack, isAuthenticated, userId]);

  useEffect(() => {
    if (!shouldTrack) return;
    const onCheckIn = () => void liveLocationTracker.start(userId);
    window.addEventListener('attendanceMarked', onCheckIn);
    return () => window.removeEventListener('attendanceMarked', onCheckIn);
  }, [shouldTrack, userId]);
};

export default useLiveLocationTracking;
