import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import PageBreadcrumb from "../../components/common/PageBreadCrumb";
import PageMeta from "../../components/common/PageMeta";
import useAuth from "../../hooks/useAuth";
import constants from '../../constants';
import Toast from '../../components/ui/toast/Toast';
import { PulseLoadAnimation } from '../../components/ui/loading';
import UserRouteModal from '../../components/attendance/UserRouteModal';
import AttendanceSettingsModal from '../../components/attendance/AttendanceSettingsModal';
import BackfillModal from '../../components/attendance/BackfillModal';
import DaySummaryPanel from '../../components/attendance/DaySummaryPanel';
import LeaveRequestsPanel from '../../components/attendance/LeaveRequestsPanel';
import AdminSalaryPanel from '../../components/attendance/AdminSalaryPanel';
import {
  AttendanceSettings,
  LeaveRequest,
  attendanceApi,
  formatLate,
  minutesLate,
  userSetting,
} from '../../utils/attendance';

interface AttendanceRecord {
  id: string;
  userId: number;
  userName: string;
  date: string;
  time: string;
  location: {
    latitude: number;
    longitude: number;
    accuracy: number;
    timestamp: number;
  } | null;
  selfieData: string;
  status: 'present' | 'absent' | 'half_day';
  source?: 'app' | 'web' | 'backfill';
  backfilledByName?: string;
  note?: string;
}

interface UserLocation {
  userId: number;
  userName: string;
  currentLocation: {
    latitude: number;
    longitude: number;
    accuracy: number;
    timestamp: number;
  } | null;
  lastUpdated: string;
  source?: string;
  isBackgroundTracking?: boolean;
}

interface SalaryAddition {
  id: string;
  description: string;
  amount: number;
}

interface SalaryDeduction {
  id: string;
  description: string;
  amount: number;
}

interface StoredSalaryCalculation {
  id: string;
  userId: number;
  userName: string;
  month: string;
  monthlySalary: number;
  totalDaysInMonth?: number;
  totalWorkingDays: number;
  weeklyOffDays: number[];
  weeklyOffDaysCount: number;
  dailySalary: number;
  attendance: {
    presentDays: number;
    halfDays: number;
    absentDays: number;
    totalRecorded: number;
  };
  weeklyOff?: {
    totalWeeklyOffDays: number;
    paidDays: number;
    unpaidDays: number;
    paidAmount: number;
  };
  salary: {
    presentDaysSalary: number;
    halfDaysSalary: number;
    weeklyOffPaidAmount?: number;
    totalEarnedSalary: number;
    absentDaysDeduction: number;
    halfDaysDeduction: number;
    totalAdditions?: number;
    totalDeductions?: number;
    finalSalary?: number;
  };
  additions: SalaryAddition[];
  deductions: SalaryDeduction[];
  calculatedAt: string;
  calculatedBy: number;
}

interface UserActivityLog {
  id: string;
  userId: number;
  userName: string;
  page: string;
  action: string;
  timestamp: string;
  ipAddress?: string;
  userAgent?: string;
  duration?: number;
  nextPage?: string;
}

interface MessageData {
  id: string;
  recipientId: number;
  recipientName: string;
  message: string;
  photoAttachment?: string;
  sentAt: string;
  sentBy: number;
  isRead: boolean;
}

interface MandatoryDocsData {
  stockRegister: string | null;
  cashBook: string | null;
  bankSlips: string[];
}

const PresentDaysTooltip: React.FC<{ userId: number; month: string; targetValue: React.ReactNode; weeklyOffDays?: number[] }> = ({ userId, month, targetValue, weeklyOffDays = [] }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasFetched, setHasFetched] = useState(false);
  const tooltipRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (tooltipRef.current && !tooltipRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen]);

  const fetchRecords = async () => {
    if (hasFetched || loading) return;
    setLoading(true);
    try {
      const yearStr = month.split('-')[0];
      const monthStr = month.split('-')[1];
      const token = localStorage.getItem('token');
      const response = await fetch(`${constants.baseURL}/api/attendance/admin/user-history`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ userId, month: monthStr, year: yearStr })
      });
      if (response.ok) {
        const data = await response.json();
        setRecords(data.records || []);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
      setHasFetched(true);
    }
  };

  const toggleTooltip = () => {
    if (!isOpen) fetchRecords();
    setIsOpen(!isOpen);
  };

  // Build calendar data for the month
  const buildCalendar = () => {
    const [year, mon] = month.split('-').map(Number);
    const firstDay = new Date(year, mon - 1, 1);
    const daysInMonth = new Date(year, mon, 0).getDate();
    const startDow = firstDay.getDay(); // 0=Sun

    // Map attendance records by date string YYYY-MM-DD
    const recordMap: Record<string, AttendanceRecord> = {};
    records.forEach(r => {
      const d = r.date.substring(0, 10);
      // prefer 'present' over 'half_day' if multiple records on same day
      if (!recordMap[d] || r.status === 'present') {
        recordMap[d] = r;
      }
    });

    const today = new Date();
    const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

    // cells: null = padding, number = day
    const cells: (number | null)[] = [];
    for (let i = 0; i < startDow; i++) cells.push(null);
    for (let d = 1; d <= daysInMonth; d++) cells.push(d);

    return { cells, recordMap, year, mon, daysInMonth, todayStr };
  };

  const getDayStyle = (day: number, recordMap: Record<string, AttendanceRecord>, year: number, mon: number, todayStr: string) => {
    const dateStr = `${year}-${String(mon).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const dow = new Date(year, mon - 1, day).getDay();
    const record = recordMap[dateStr];

    if (weeklyOffDays.includes(dow)) {
      return { bg: 'bg-orange-400', text: 'text-white', label: 'Weekly Off' };
    }
    if (record) {
      if (record.status === 'present') return { bg: 'bg-green-500', text: 'text-white', label: 'Present' };
      if (record.status === 'half_day') return { bg: 'bg-pink-400', text: 'text-white', label: 'Half Day' };
      if (record.status === 'absent') return { bg: 'bg-red-400', text: 'text-white', label: 'Absent' };
    }
    // No record (marked or unmarked) — grey
    return { bg: 'bg-gray-200 dark:bg-gray-600', text: 'text-gray-500 dark:text-gray-300', label: 'Not Marked' };
  };

  const { cells, recordMap, year, mon, todayStr } = buildCalendar();

  const dayNames = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
  const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  return (
    <div className="relative flex items-center" ref={tooltipRef}>
      <div
        className="cursor-pointer border-b border-dashed border-gray-400 dark:border-gray-500 font-medium text-gray-900 dark:text-white"
        onClick={toggleTooltip}
      >
        {targetValue}
      </div>

      {isOpen && (
        <div
          className="absolute z-50 left-1/2 bottom-full -translate-x-1/2 mb-2 bg-white dark:bg-gray-800 rounded-xl shadow-2xl border border-gray-200 dark:border-gray-700 p-4 text-sm"
          style={{ width: '300px' }}
        >
          {/* Header */}
          <div className="flex justify-between items-center mb-3 pb-2 border-b border-gray-200 dark:border-gray-700">
            <span className="font-semibold text-gray-900 dark:text-white text-sm">
              {monthNames[mon - 1]} {year}
            </span>
            <button
              onClick={(e) => { e.stopPropagation(); setIsOpen(false); }}
              className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 text-base leading-none"
            >
              ✕
            </button>
          </div>

          {loading ? (
            <div className="text-center py-6 text-gray-500 text-xs">Loading...</div>
          ) : (
            <>
              {/* Day headers */}
              <div className="grid grid-cols-7 mb-1">
                {dayNames.map(d => (
                  <div key={d} className="text-center text-[10px] font-semibold text-gray-500 dark:text-gray-400 py-0.5">
                    {d}
                  </div>
                ))}
              </div>

              {/* Calendar cells */}
              <div className="grid grid-cols-7 gap-[3px]">
                {cells.map((day, idx) => {
                  if (day === null) {
                    return <div key={`pad-${idx}`} />;
                  }
                  const style = getDayStyle(day, recordMap, year, mon, todayStr);
                  const dateStr = `${year}-${String(mon).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
                  const isToday = dateStr === todayStr;
                  return (
                    <div
                      key={day}
                      title={style.label}
                      className={`
                        relative flex items-center justify-center rounded-md
                        text-[11px] font-medium h-7
                        ${style.bg} ${style.text}
                        ${isToday ? 'ring-2 ring-offset-1 ring-blue-500 dark:ring-offset-gray-800' : ''}
                        transition-transform hover:scale-110 cursor-default
                      `}
                    >
                      {day}
                    </div>
                  );
                })}
              </div>

              {/* Legend */}
              <div className="flex flex-wrap gap-x-3 gap-y-1 mt-3 pt-2 border-t border-gray-100 dark:border-gray-700">
                {[
                  { color: 'bg-green-500', label: 'Present' },
                  { color: 'bg-red-400', label: 'Absent' },
                  { color: 'bg-orange-400', label: 'Weekly Off' },
                  { color: 'bg-pink-400', label: 'Half Day' },
                  { color: 'bg-gray-300 dark:bg-gray-600', label: 'Not Marked' },
                ].map(item => (
                  <div key={item.label} className="flex items-center gap-1">
                    <span className={`w-2.5 h-2.5 rounded-sm inline-block ${item.color}`} />
                    <span className="text-[10px] text-gray-600 dark:text-gray-400">{item.label}</span>
                  </div>
                ))}
              </div>
            </>
          )}

          {/* Tooltip arrow */}
          <div className="absolute top-full left-1/2 -ml-2 border-4 border-transparent border-t-white dark:border-t-gray-800 drop-shadow-sm" />
        </div>
      )}
    </div>
  );
};

const formatAgo = (minutes: number) => {
  if (minutes < 60) return `${Math.round(minutes)}m`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)}h ${Math.round(minutes % 60)}m`;
  return `${Math.round(minutes / (24 * 60))} days`;
};

// Why a phone went quiet, judging by what last reported from it
const offlineReason = (source: string) => {
  if (source === 'background-app') return 'Phone is off or has no signal; the route fills in when it reconnects.';
  if (source === 'background') return 'Old app: tracking stops when the app is closed. Install the new app.';
  return 'Browser or old app: tracks only while open. Install the new app.';
};

const AdminAttendance: React.FC = () => {
  const navigate = useNavigate();
  const { user, hasAccess } = useAuth();
  const [attendanceRecords, setAttendanceRecords] = useState<AttendanceRecord[]>([]);
  const [userLocations, setUserLocations] = useState<UserLocation[]>([]);
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const [datePreset, setDatePreset] = useState<string>('today');
  const [isPresetOpen, setIsPresetOpen] = useState(false);
  const [selectedUser, setSelectedUser] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const [dateSortOrder, setDateSortOrder] = useState<'none' | 'asc' | 'desc'>('none');


  // Gallery Modal State
  const [galleryState, setGalleryState] = useState<{
    isOpen: boolean;
    items: { src: string; title: string }[];
    currentIndex: number;
  }>({
    isOpen: false,
    items: [],
    currentIndex: 0
  });
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);

  const [activeTab, setActiveTab] = useState<'attendance' | 'leaves' | 'locations' | 'salary'>('attendance');
  const [salaryPending, setSalaryPending] = useState(0);
  // Badge on the Salary tab before it is opened
  useEffect(() => {
    attendanceApi<{ requests: { status: string }[] }>('/api/salary/admin/overview')
      .then(d => setSalaryPending(d.requests.filter(r => r.status === 'pending').length))
      .catch(() => {});
  }, []);
  const [attSettings, setAttSettings] = useState<AttendanceSettings | null>(null);
  const [leaves, setLeaves] = useState<LeaveRequest[]>([]);
  const [leavesLoading, setLeavesLoading] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [backfillFor, setBackfillFor] = useState<{ userId: string; date?: string } | null>(null);
  const [routeUser, setRouteUser] = useState<{ userId: number; userName: string } | null>(null);
  const [users, setUsers] = useState<{
    id: number;
    name: string;
    username: string;
    routeAccess: string[];
    isAdmin: boolean;
    requireMandatoryDocs?: boolean;
    mandatoryDocsFromDate?: string;
  }[]>([]);
  const [salaryModal, setSalaryModal] = useState<{ userId: number; userName: string } | null>(null);


  const [salaryData, setSalaryData] = useState<{
    monthlySalary: string;
    weeklyOffDays: number[];
    month: string;
    additions: SalaryAddition[];
    deductions: SalaryDeduction[];
  }>({
    monthlySalary: '',
    weeklyOffDays: [], // Array of day numbers (0=Sunday, 1=Monday, etc.)
    month: '',
    additions: [],
    deductions: []
  });

  // Helper function to get current date in Indian Standard Time
  const getIndianDate = () => {
    const now = new Date();
    const istOffset = 5.5 * 60 * 60 * 1000; // IST is UTC+5:30
    const istTime = new Date(now.getTime() + istOffset);
    return istTime.toISOString().split('T')[0];
  };

  // Helper function to get current month in Indian Standard Time
  const getIndianMonth = () => {
    const now = new Date();
    const istOffset = 5.5 * 60 * 60 * 1000; // IST is UTC+5:30
    const istTime = new Date(now.getTime() + istOffset);
    return istTime.toISOString().substring(0, 7);
  };

  // Function to get storage key for salary data persistence
  const getSalaryDataStorageKey = (userId: number, month: string) => {
    return `salaryData_${userId}_${month}`;
  };

  // Function to save salary data to localStorage
  const saveSalaryDataToStorage = (userId: number, month: string, data: typeof salaryData) => {
    if (month && userId) {
      const key = getSalaryDataStorageKey(userId, month);
      localStorage.setItem(key, JSON.stringify(data));
    }
  };

  // Function to load salary data from localStorage
  const loadSalaryDataFromStorage = (userId: number, month: string) => {
    if (month && userId) {
      const key = getSalaryDataStorageKey(userId, month);
      const stored = localStorage.getItem(key);
      if (stored) {
        try {
          return JSON.parse(stored);
        } catch (error) {
          console.error('Error parsing stored salary data:', error);
        }
      }
    }
    return null;
  };

  // Enhanced setSalaryData function that automatically saves to localStorage
  const updateSalaryData = (newData: typeof salaryData | ((prev: typeof salaryData) => typeof salaryData)) => {
    setSalaryData(prevData => {
      const updatedData = typeof newData === 'function' ? newData(prevData) : newData;
      // Save to localStorage if we have a modal open
      if (salaryModal && updatedData.month) {
        saveSalaryDataToStorage(salaryModal.userId, updatedData.month, updatedData);
      }
      return updatedData;
    });
  };

  const [storedSalaries, setStoredSalaries] = useState<StoredSalaryCalculation[]>([]);
  const [printSlipModal, setPrintSlipModal] = useState<StoredSalaryCalculation | null>(null);
  const [showStoredSalaries, setShowStoredSalaries] = useState<{ [key: number]: boolean }>({});
  const [visibleSalarySlips, setVisibleSalarySlips] = useState<{ [key: string]: boolean }>({});
  const [userActivityModal, setUserActivityModal] = useState<{ userId: number; userName: string } | null>(null);
  const [userActivityLogs, setUserActivityLogs] = useState<UserActivityLog[]>([]);
  const [activityLoading, setActivityLoading] = useState(false);

  // Message state management
  const [messageModal, setMessageModal] = useState<{ userId: number; userName: string } | null>(null);
  const [messageData, setMessageData] = useState<{
    message: string;
    photoAttachment: File | null;
    photoPreview: string | null;
  }>({
    message: '',
    photoAttachment: null,
    photoPreview: null
  });
  const [sendingMessage, setSendingMessage] = useState(false);

  useEffect(() => {
    // Check if user has admin access
    if (!hasAccess('Admin')) {
      navigate('/account-master');
      return;
    }

    const today = getIndianDate();
    setFromDate(today);
    setToDate(today);

    fetchUsers();
    fetchUserLocations();
  }, [hasAccess, navigate]);

  useEffect(() => {
    if (fromDate || toDate) {
      fetchAttendanceRecords();
    }
  }, [fromDate, toDate, selectedUser]);

  // Resolve date preset → fromDate and toDate
  useEffect(() => {
    const pad = (n: number) => String(n).padStart(2, '0');
    const fmt = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const today = new Date();
    switch (datePreset) {
      case 'today':     setFromDate(fmt(today)); setToDate(fmt(today)); break;
      case 'yesterday': { const y = new Date(today); y.setDate(y.getDate() - 1); setFromDate(fmt(y)); setToDate(fmt(y)); break; }
      case 'thisMonth': { const mStart = new Date(today.getFullYear(), today.getMonth(), 1); const mEnd = new Date(today.getFullYear(), today.getMonth() + 1, 0); setFromDate(fmt(mStart)); setToDate(fmt(mEnd)); break; }
      case 'lastMonth': { const lmStart = new Date(today.getFullYear(), today.getMonth() - 1, 1); const lmEnd = new Date(today.getFullYear(), today.getMonth(), 0); setFromDate(fmt(lmStart)); setToDate(fmt(lmEnd)); break; }
      // 'custom' — user picks manually, don't override
    }
  }, [datePreset]);

  useEffect(() => {
    fetchStoredSalaries();
  }, []);

  const fetchUsers = async () => {
    try {
      const token = localStorage.getItem('token');
      const response = await fetch(`${constants.baseURL}/api/users`, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });

      if (response.ok) {
        const data = await response.json();
        setUsers(data.users || []);
      }
    } catch (error) {
      console.error('Error fetching users:', error);
    }
  };

  const fetchStoredSalaries = async () => {
    try {
      const token = localStorage.getItem('token');
      const response = await fetch(`${constants.baseURL}/api/attendance/admin/stored-salaries`, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });

      if (response.ok) {
        const data = await response.json();
        const salaries = data.salaries || [];
        setStoredSalaries(salaries);
        // Load salary slip visibility after fetching salaries
        await loadSalarySlipVisibilityForSalaries(salaries);
      }
    } catch (error) {
      console.error('Error fetching stored salaries:', error);
    }
  };

  const fetchAttendanceRecords = async () => {
    setLoading(true);
    try {
      const token = localStorage.getItem('token');
      const response = await fetch(`${constants.baseURL}/api/attendance/admin/records`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          fromDate: fromDate,
          toDate: toDate,
          userId: selectedUser || null
        })
      });

      if (response.ok) {
        const data = await response.json();
        setAttendanceRecords(data.records || []);
      } else {
        setToast({ message: 'Failed to fetch attendance records', type: 'error' });
      }
    } catch (error) {
      console.error('Error fetching attendance records:', error);
      setToast({ message: 'Error fetching attendance records', type: 'error' });
    } finally {
      setLoading(false);
    }
  };

  const fetchUserLocations = async () => {
    try {
      const token = localStorage.getItem('token');
      const response = await fetch(`${constants.baseURL}/api/attendance/admin/locations`, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });

      if (response.ok) {
        const data = await response.json();
        setUserLocations(data.locations || []);
      }
    } catch (error) {
      console.error('Error fetching user locations:', error);
    }
  };

  const formatDate = (dateString: string) => {
    const date = new Date(dateString);
    return date.toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    });
  };

  const getLocationString = (location: AttendanceRecord['location']) => {
    if (!location || typeof location.latitude !== 'number' || typeof location.longitude !== 'number') return '—';
    return `${location.latitude.toFixed(6)}, ${location.longitude.toFixed(6)}`;
  };

  const fetchAttSettings = async () => {
    try {
      const data = await attendanceApi<{ settings: AttendanceSettings }>('/api/attendance/admin/settings');
      setAttSettings(data.settings);
    } catch (error) {
      console.error('Error loading attendance settings:', error);
    }
  };

  const fetchLeaves = async () => {
    setLeavesLoading(true);
    try {
      const data = await attendanceApi<{ leaves: LeaveRequest[] }>('/api/attendance/admin/leaves?status=all');
      setLeaves(data.leaves || []);
    } catch (error) {
      console.error('Error loading leave requests:', error);
    } finally {
      setLeavesLoading(false);
    }
  };

  useEffect(() => {
    fetchAttSettings();
    fetchLeaves();
  }, []);

  const sortedRecords = [...attendanceRecords].sort((a, b) => {
    if (dateSortOrder === 'none') return 0;
    const da = new Date(a.date).getTime();
    const db = new Date(b.date).getTime();
    return dateSortOrder === 'asc' ? da - db : db - da;
  });

  const pendingLeaves = leaves.filter(l => l.status === 'pending').length;

  const openBackfill = (userId = selectedUser, date?: string) => {
    setBackfillFor({ userId, date: date || (fromDate && fromDate === toDate ? fromDate : undefined) });
  };

  const lateTag = (record: AttendanceRecord) => {
    const late = minutesLate(record.time, record.status, attSettings?.lateCutoff);
    return late > 0 ? (
      <span className="mt-1 block w-fit px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300" title={`Late cut-off ${attSettings?.lateCutoff}`}>
        ⏰ {formatLate(late)}
      </span>
    ) : null;
  };

  const openGallery = (index: number, items: { src: string; title: string }[]) => {
    setGalleryState({
      isOpen: true,
      items,
      currentIndex: index
    });
    setZoom(1);
    setRotation(0);
  };

  const closeGallery = () => {
    setGalleryState(prev => ({ ...prev, isOpen: false }));
  };

  const openLocationInMaps = (latitude: number, longitude: number) => {
    const url = `https://www.google.com/maps?q=${latitude},${longitude}`;
    window.open(url, '_blank');
  };

  const getLocationStatus = (location: UserLocation) => {
    if (!location.currentLocation) {
      return {
        status: 'No Location',
        color: 'text-gray-500',
        bgColor: 'bg-gray-100',
        icon: '❌',
        description: 'No location data available'
      };
    }

    const source = location.source || 'unknown';

    // Special case: user only has check-in location (no background updates)
    if (source === 'attendance-checkin') {
      return {
        status: 'Check-in Only',
        color: 'text-blue-800',
        bgColor: 'bg-blue-100',
        icon: '📌',
        description: 'Location at time of check-in (no live updates yet)'
      };
    }

    const lastUpdated = new Date(location.lastUpdated);
    const now = new Date();
    const diffMinutes = (now.getTime() - lastUpdated.getTime()) / (1000 * 60);
    const isBackgroundTracking = location.isBackgroundTracking || false;

    if (diffMinutes < 5) {
      return {
        status: isBackgroundTracking ? 'Online (BG)' : 'Online',
        color: 'text-green-800',
        bgColor: 'bg-green-100',
        icon: isBackgroundTracking ? '🌍' : '📍',
        description: isBackgroundTracking
          ? `Active with background tracking (${source})`
          : 'Active with foreground tracking'
      };
    } else if (diffMinutes < 30) {
      return {
        status: isBackgroundTracking ? 'Recent (BG)' : 'Recent',
        color: 'text-yellow-800',
        bgColor: 'bg-yellow-100',
        icon: isBackgroundTracking ? '🟡' : '🟠',
        description: isBackgroundTracking
          ? `Recently active with background tracking (${formatAgo(diffMinutes)} ago)`
          : `Recently active (${formatAgo(diffMinutes)} ago)`
      };
    } else {
      return {
        status: 'Offline',
        color: 'text-red-800',
        bgColor: 'bg-red-100',
        icon: '🔴',
        description: `Last contact ${formatAgo(diffMinutes)} ago. ${offlineReason(source)}`
      };
    }
  };


  // Keep Live Locations fresh while that tab is open
  useEffect(() => {
    if (activeTab !== 'locations') return;
    fetchUserLocations();
    const id = setInterval(fetchUserLocations, 30000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  const refreshLocations = () => {
    fetchUserLocations();
    setToast({ message: 'Locations refreshed', type: 'success' });
  };

  // Function to cycle through status options
  const cycleStatus = (currentStatus: string): string => {
    const statusOrder = ['present', 'absent', 'half_day'];
    const currentIndex = statusOrder.indexOf(currentStatus);
    const nextIndex = (currentIndex + 1) % statusOrder.length;
    return statusOrder[nextIndex];
  };

  const updateAttendanceStatus = async (recordId: string, newStatus: string) => {
    try {
      const token = localStorage.getItem('token');
      const response = await fetch(`${constants.baseURL}/api/attendance/admin/update-status`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          recordId,
          newStatus
        })
      });

      if (response.ok) {
        setToast({ message: 'Attendance status updated successfully', type: 'success' });
        fetchAttendanceRecords(); // Refresh the records
        // Remove setEditingStatus since it's not defined and not needed
      } else {
        setToast({ message: 'Failed to update attendance status', type: 'error' });
      }
    } catch (error) {
      console.error('Error updating attendance status:', error);
      setToast({ message: 'Error updating attendance status', type: 'error' });
    }
  };

  // Function to handle double-click status change
  const handleStatusDoubleClick = (record: AttendanceRecord) => {
    const newStatus = cycleStatus(record.status);
    updateAttendanceStatus(record.id, newStatus);
  };

  // Function to delete attendance record
  const deleteAttendanceRecord = async (recordId: string) => {
    if (!confirm('Are you sure you want to delete this attendance record?')) {
      return;
    }

    try {
      const token = localStorage.getItem('token');
      const response = await fetch(`${constants.baseURL}/api/attendance/admin/delete-record`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ recordId })
      });

      if (response.ok) {
        setToast({ message: 'Attendance record deleted successfully', type: 'success' });
        fetchAttendanceRecords(); // Refresh the records
      } else {
        setToast({ message: 'Failed to delete attendance record', type: 'error' });
      }
    } catch (error) {
      console.error('Error deleting attendance record:', error);
      setToast({ message: 'Error deleting attendance record', type: 'error' });
    }
  };

  const calculateSalary = async () => {
    if (!salaryModal) return;

    try {
      const token = localStorage.getItem('token');
      const response = await fetch(`${constants.baseURL}/api/attendance/admin/calculate-salary`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          userId: salaryModal.userId,
          monthlySalary: parseFloat(salaryData.monthlySalary),
          weeklyOffDays: salaryData.weeklyOffDays, // Array of day numbers
          month: salaryData.month || fromDate.substring(0, 7), // YYYY-MM format
          additions: salaryData.additions,
          deductions: salaryData.deductions
        })
      });

      if (response.ok) {
        const data = await response.json();
        setToast({
          message: `Salary calculated: ₹${data.calculation.salary.totalEarnedSalary} (${data.calculation.totalWorkingDays} working days)`,
          type: 'success'
        });
        setSalaryModal(null);
        setSalaryData({ monthlySalary: '', weeklyOffDays: [], month: '', additions: [], deductions: [] });
        fetchStoredSalaries(); // Refresh stored salaries after calculation
      } else {
        setToast({ message: 'Failed to calculate salary', type: 'error' });
      }
    } catch (error) {
      console.error('Error calculating salary:', error);
      setToast({ message: 'Error calculating salary', type: 'error' });
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'present':
        return 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-300';
      case 'absent':
        return 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-300';
      case 'half_day':
        return 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-300';
      default:
        return 'bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-300';
    }
  };

  const getStatusText = (status: string) => {
    switch (status) {
      case 'present':
        return '✅ Present';
      case 'absent':
        return '❌ Absent';
      case 'half_day':
        return '🟡 Half Day';
      default:
        return status;
    }
  };

  const addAddition = () => {
    const newAddition: SalaryAddition = {
      id: Date.now().toString(),
      description: '',
      amount: 0
    };
    updateSalaryData(prev => ({
      ...prev,
      additions: [...prev.additions, newAddition]
    }));
  };

  const removeAddition = (id: string) => {
    updateSalaryData(prev => ({
      ...prev,
      additions: prev.additions.filter(addition => addition.id !== id)
    }));
  };

  const updateAddition = (id: string, field: 'description' | 'amount', value: string | number) => {
    updateSalaryData(prev => ({
      ...prev,
      additions: prev.additions.map(addition =>
        addition.id === id ? { ...addition, [field]: value } : addition
      )
    }));
  };

  const addDeduction = () => {
    const newDeduction: SalaryDeduction = {
      id: Date.now().toString(),
      description: '',
      amount: 0
    };
    updateSalaryData(prev => ({
      ...prev,
      deductions: [...prev.deductions, newDeduction]
    }));
  };

  const removeDeduction = (id: string) => {
    updateSalaryData(prev => ({
      ...prev,
      deductions: prev.deductions.filter(deduction => deduction.id !== id)
    }));
  };

  const updateDeduction = (id: string, field: 'description' | 'amount', value: string | number) => {
    updateSalaryData(prev => ({
      ...prev,
      deductions: prev.deductions.map(deduction =>
        deduction.id === id ? { ...deduction, [field]: value } : deduction
      )
    }));
  };

  const toggleStoredSalaries = (userId: number) => {
    setShowStoredSalaries(prev => ({
      ...prev,
      [userId]: !prev[userId]
    }));
  };

  const handlePrintSlip = (salary: StoredSalaryCalculation) => {
    setPrintSlipModal(salary);
  };

  const fetchUserActivityLogs = async (userId: number) => {
    setActivityLoading(true);
    try {
      const token = localStorage.getItem('token');
      // Fetch real logs from backend
      const response = await fetch(`${constants.baseURL}/api/activity/logs?userId=${userId}`, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });

      if (response.ok) {
        const data = await response.json();

        // Filter client-side if the backend doesn't support filtering by userId yet
        // (Our planned backend route returns all logs, so we filter here for safety)
        const allLogs = data.logs || [];
        const userLogs = allLogs.filter((log: any) => String(log.userId) === String(userId));

        setUserActivityLogs(userLogs);
      } else {
        setToast({ message: 'Failed to fetch activity logs', type: 'error' });
      }

    } catch (error) {
      console.error('Error fetching user activity logs:', error);
      setToast({ message: 'Failed to fetch user activity logs', type: 'error' });
    } finally {
      setActivityLoading(false);
    }
  };

  const handleUserActivityClick = async (userId: number, userName: string) => {
    setUserActivityModal({ userId, userName });
    await fetchUserActivityLogs(userId);
  };

  // Functions for managing salary slip visibility to users
  const getSalarySlipVisibilityKey = (userId: number, month: string) => {
    return `salary_slip_visible_${userId}_${month}`;
  };

  const toggleSalarySlipVisibility = (salary: StoredSalaryCalculation) => {
    const key = getSalarySlipVisibilityKey(salary.userId, salary.month);
    const newVisibility = !visibleSalarySlips[key];

    setVisibleSalarySlips(prev => ({
      ...prev,
      [key]: newVisibility
    }));

    // Save to localStorage
    localStorage.setItem(key, JSON.stringify(newVisibility));

    // Also send to backend to update user's visible salary slips
    updateUserSalarySlipVisibility(salary.userId, salary.month, newVisibility);
  };

  const updateUserSalarySlipVisibility = async (userId: number, month: string, isVisible: boolean) => {
    try {
      const response = await fetch(`${constants.baseURL}/api/attendance/admin/salary-slip-visibility`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${localStorage.getItem('token')}`
        },
        body: JSON.stringify({ userId, month, isVisible })
      });

      if (!response.ok) {
        throw new Error('Failed to update salary slip visibility');
      }
    } catch (error) {
      console.error('Error updating salary slip visibility:', error);
      setToast({ message: 'Failed to update salary slip visibility', type: 'error' });
    }
  };

  const loadSalarySlipVisibilityForSalaries = async (salaries: StoredSalaryCalculation[]) => {
    try {
      const token = localStorage.getItem('token');
      const response = await fetch(`${constants.baseURL}/api/attendance/admin/salary-slip-visibility`, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });

      if (response.ok) {
        const data = await response.json();
        const backendVisibility = data.visibilityData || {};

        // Convert backend format to frontend format
        const visibility: { [key: string]: boolean } = {};
        salaries.forEach(salary => {
          const key = getSalarySlipVisibilityKey(salary.userId, salary.month);
          const backendKey = `${salary.userId}_${salary.month}`;

          // Check backend data first, then fall back to localStorage
          if (backendVisibility[backendKey] && backendVisibility[backendKey].isVisible) {
            visibility[key] = true;
            // Sync with localStorage
            localStorage.setItem(key, JSON.stringify(true));
          } else {
            // Check localStorage as fallback
            const saved = localStorage.getItem(key);
            if (saved) {
              visibility[key] = JSON.parse(saved);
            } else {
              visibility[key] = false;
            }
          }
        });

        setVisibleSalarySlips(visibility);
      } else {
        // Fallback to localStorage if API fails
        const visibility: { [key: string]: boolean } = {};
        salaries.forEach(salary => {
          const key = getSalarySlipVisibilityKey(salary.userId, salary.month);
          const saved = localStorage.getItem(key);
          if (saved) {
            visibility[key] = JSON.parse(saved);
          }
        });
        setVisibleSalarySlips(visibility);
      }
    } catch (error) {
      console.error('Error loading salary slip visibility:', error);
      // Fallback to localStorage if API fails
      const visibility: { [key: string]: boolean } = {};
      salaries.forEach(salary => {
        const key = getSalarySlipVisibilityKey(salary.userId, salary.month);
        const saved = localStorage.getItem(key);
        if (saved) {
          visibility[key] = JSON.parse(saved);
        }
      });
      setVisibleSalarySlips(visibility);
    }
  };

  const handleViewDocs = async (userId: number, userName: string, date: string) => {
    // Show loading state using toast or global loading if preferred, here we use toast for feedback
    // const loadingToastId = 'docs-loading'; 
    // We could use a toast here to indicate loading if network is slow

    try {
      const token = localStorage.getItem('token');
      const response = await fetch(`${constants.baseURL}/api/docs/get`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ userId, date })
      });

      if (response.ok) {
        const data = await response.json();
        const docs = data.docs; // Accessing docs from response

        if (docs) {
          const items: { src: string; title: string }[] = [];
          if (docs.stockRegister) items.push({ src: docs.stockRegister, title: 'Physical Stock Register' });
          if (docs.cashBook) items.push({ src: docs.cashBook, title: 'Physical Cash Book' });
          if (docs.bankSlips && Array.isArray(docs.bankSlips)) {
            docs.bankSlips.forEach((s: string, i: number) => items.push({ src: s, title: `Bank Deposit Slip #${i + 1}` }));
          }

          if (items.length > 0) {
            openGallery(0, items);
          } else {
            setToast({ message: 'No documents uploaded for this date', type: 'error' });
          }
        } else {
          setToast({ message: 'No documents found', type: 'error' });
        }

      } else {
        setToast({ message: 'No documents found for this date', type: 'error' });
      }
    } catch (error) {
      console.error('Error fetching documents:', error);
      setToast({ message: 'Failed to fetch documents', type: 'error' });
    }
  };

  const handleSendMessageClick = (userId: number, userName: string) => {
    setMessageModal({ userId, userName });
    setMessageData({
      message: '',
      photoAttachment: null,
      photoPreview: null
    });
  };

  const handlePhotoAttachment = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      if (file.size > 5 * 1024 * 1024) { // 5MB limit
        setToast({ message: 'Photo size must be less than 5MB', type: 'error' });
        return;
      }

      const reader = new FileReader();
      reader.onload = (e) => {
        setMessageData(prev => ({
          ...prev,
          photoAttachment: file,
          photoPreview: e.target?.result as string
        }));
      };
      reader.readAsDataURL(file);
    }
  };

  const removePhotoAttachment = () => {
    setMessageData(prev => ({
      ...prev,
      photoAttachment: null,
      photoPreview: null
    }));
  };

  const sendMessage = async () => {
    if (!messageModal || (!messageData.message.trim() && !messageData.photoAttachment)) {
      setToast({ message: 'Please enter a message or attach a photo', type: 'error' });
      return;
    }

    setSendingMessage(true);
    try {
      // Simulate API call with delay for realistic UX
      await new Promise(resolve => setTimeout(resolve, 1000));

      // Mock successful message sending
      // In a real implementation, this would send to the backend API
      const messagePayload = {
        id: Date.now().toString(),
        recipientId: messageModal.userId,
        recipientName: messageModal.userName,
        message: messageData.message.trim(),
        photoAttachment: messageData.photoPreview || null, // Use the actual photo data URL
        sentAt: new Date().toISOString(),
        sentBy: user?.id || 0, // Use actual admin user ID from auth context
        isRead: false
      };

      try {
        const response = await fetch(`${constants.baseURL}/api/messages`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${localStorage.getItem('token')}`
          },
          body: JSON.stringify(messagePayload)
        });
        if (!response.ok) throw new Error('Failed to send message');
        console.log('Message sent:', messagePayload);
      } catch (error) {
        console.error('Error sending message:', error);
      }

      setToast({ message: `Message sent to ${messageModal.userName} successfully!`, type: 'success' });
      setMessageModal(null);
      setMessageData({
        message: '',
        photoAttachment: null,
        photoPreview: null
      });
    } catch (error) {
      console.error('Error sending message:', error);
      setToast({ message: 'Failed to send message. Please try again.', type: 'error' });
    } finally {
      setSendingMessage(false);
    }
  };

  const loadSalarySlipVisibility = async () => {
    await loadSalarySlipVisibilityForSalaries(storedSalaries);
  };

  const printSalarySlip = () => {
    if (printSlipModal) {
      const printWindow = window.open('', '_blank');
      if (printWindow) {
        printWindow.document.write(generateSalarySlipHTML(printSlipModal));
        printWindow.document.close();
        printWindow.print();
      }
    }
  };

  const generateSalarySlipHTML = (salary: StoredSalaryCalculation) => {
    const weekDays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const weeklyOffDaysText = salary.weeklyOffDays.map(day => weekDays[day]).join(', ');
    const totalDays = salary.totalDaysInMonth || salary.totalWorkingDays + salary.weeklyOffDaysCount;
    const wo = salary.weeklyOff;
    const woNote = wo
      ? `${wo.paidDays} of ${wo.totalWeeklyOffDays} weekly-off day(s) are paid (all other days in those weeks were present).`
      : '';

    return `
      <!DOCTYPE html>
      <html>
      <head>
        <title>Salary Slip - ${salary.userName}</title>
        <style>
          body { font-family: Arial, sans-serif; margin: 20px; color: #333; }
          .header { text-align: center; border-bottom: 2px solid #2e7d32; padding-bottom: 10px; margin-bottom: 20px; }
          .company-name { font-size: 24px; font-weight: bold; color: #2e7d32; }
          .slip-title { font-size: 18px; margin-top: 6px; color: #555; }
          .meta { display: flex; justify-content: space-between; margin-bottom: 18px; font-size: 13px; }
          .meta p { margin: 2px 0; }
          table { width: 100%; border-collapse: collapse; margin-bottom: 12px; }
          th, td { border: 1px solid #ddd; padding: 7px 10px; text-align: left; font-size: 13px; }
          th { background: #e8f5e9; font-weight: 600; }
          .section-header td { background: #f1f8e9; font-weight: bold; font-size: 13px; }
          .total-row td { background: #e8f5e9; font-weight: bold; }
          .final-row td { background: #1b5e20; color: #fff; font-weight: bold; font-size: 14px; }
          .deduction { color: #c62828; }
          .addition { color: #2e7d32; }
          .note { font-size: 11px; color: #666; font-style: italic; margin-top: 3px; }
          .footer { margin-top: 24px; text-align: center; font-size: 11px; color: #888; border-top: 1px solid #ddd; padding-top: 10px; }
        </style>
      </head>
      <body>
        <div class="header">
          <div class="company-name">Ekta Enterprises</div>
          <div class="slip-title">Salary Slip</div>
        </div>

        <div class="meta">
          <div>
            <p><strong>Employee Name:</strong> ${salary.userName}</p>
            <p><strong>Month:</strong> ${salary.month}</p>
          </div>
          <div style="text-align:right">
            <p><strong>Generated On:</strong> ${new Date().toLocaleDateString()}</p>
            <p><strong>Calculated On:</strong> ${new Date(salary.calculatedAt).toLocaleDateString()}</p>
          </div>
        </div>

        <table>
          <tr><th>Description</th><th>Days/Count</th><th>Amount</th></tr>

          <!-- Base Info -->
          <tr><td>Monthly Salary (${totalDays} days)</td><td>-</td><td>&#8377;${salary.monthlySalary.toFixed(2)}</td></tr>
          <tr><td>Weekly Off Days</td><td>${weeklyOffDaysText} (${salary.weeklyOffDaysCount} days)</td><td>-</td></tr>
          <tr><td><strong>Daily Salary</strong> (&#8377;${salary.monthlySalary.toFixed(0)} &divide; ${totalDays} days)</td><td>-</td><td><strong>&#8377;${salary.dailySalary.toFixed(2)}</strong></td></tr>

          <!-- Attendance -->
          <tr class="section-header"><td colspan="3">Attendance Earnings</td></tr>
          <tr><td>Present Days</td><td>${salary.attendance.presentDays}</td><td class="addition">&#8377;${salary.salary.presentDaysSalary.toFixed(2)}</td></tr>
          <tr><td>Half Days</td><td>${salary.attendance.halfDays}</td><td class="addition">&#8377;${salary.salary.halfDaysSalary.toFixed(2)}</td></tr>

          <!-- Weekly Off Paid Leaves -->
          <tr class="section-header"><td colspan="3">Weekly Off Paid Leaves</td></tr>
          ${wo ? `
          <tr>
            <td>
              Weekly Off (Paid) &mdash; <span class="note">${woNote}</span>
            </td>
            <td>${wo.paidDays}</td>
            <td class="addition">&#8377;${wo.paidAmount.toFixed(2)}</td>
          </tr>
          <tr>
            <td>Weekly Off (Unpaid) &mdash; <span class="note">Weeks with absent/unmarked working days</span></td>
            <td>${wo.unpaidDays}</td>
            <td>&#8377;0.00</td>
          </tr>
          ` : `<tr><td colspan="3">N/A (legacy record)</td></tr>`}

          <!-- Absent count (info only, no deduction) -->
          <tr><td>Absent Days (info only)</td><td>${salary.attendance.absentDays}</td><td>&#8377;0.00</td></tr>

          ${salary.additions && salary.additions.length > 0 ? `
          <tr class="section-header"><td colspan="3">Additions</td></tr>
          ${salary.additions.map(a => `<tr><td>${a.description}</td><td>-</td><td class="addition">+&#8377;${Number(a.amount).toFixed(2)}</td></tr>`).join('')}
          ` : ''}

          ${salary.deductions && salary.deductions.length > 0 ? `
          <tr class="section-header"><td colspan="3">Deductions</td></tr>
          ${salary.deductions.map(d => `<tr><td>${d.description}</td><td>-</td><td class="deduction">-&#8377;${Number(d.amount).toFixed(2)}</td></tr>`).join('')}
          ` : ''}

          <tr class="total-row"><td>Total Earned Salary</td><td>-</td><td>&#8377;${salary.salary.totalEarnedSalary.toFixed(2)}</td></tr>
          <tr class="final-row"><td>Final Salary</td><td>-</td><td>&#8377;${(salary.salary.finalSalary || salary.salary.totalEarnedSalary).toFixed(2)}</td></tr>
        </table>

        <div class="footer">
          <p>This is a computer-generated salary slip.</p>
          <p>Calculated on: ${new Date(salary.calculatedAt).toLocaleString()}</p>
        </div>
      </body>
      </html>
    `;
  };

  if (!hasAccess('Admin')) {
    return (
      <div className="flex items-center justify-center h-screen">
        <div className="text-center">
          <h2 className="text-2xl font-bold text-gray-900 dark:text-white mb-4">
            Access Denied
          </h2>
          <p className="text-gray-600 dark:text-gray-400">
            You don't have permission to access this page.
          </p>
        </div>
      </div>
    );
  }

  return (
    <>
      <PageMeta
        title="Admin Attendance Portal | Ekta Enterprises"
        description="Admin portal to view all user attendance records and locations"
      />
      <PageBreadcrumb
        pageTitle="Admin Attendance Portal"
      />

      <div className="max-w-7xl mx-auto px-0 py-2 md:p-6">
        <div className="bg-white dark:bg-gray-800 rounded-lg shadow-lg p-3 md:p-6">
          <div className="flex justify-between items-center mb-6">
            <h1 className="text-2xl font-bold text-gray-900 dark:text-white">
              Admin Attendance Portal
            </h1>
          </div>

          {/* Tab Navigation */}
          <div className="mb-6">
            <div className="border-b border-gray-200 dark:border-gray-700">
              <nav className="-mb-px flex space-x-6 sm:space-x-8 overflow-x-auto whitespace-nowrap">
                <button
                  onClick={() => setActiveTab('attendance')}
                  className={`py-2 px-1 border-b-2 font-medium text-sm ${activeTab === 'attendance'
                    ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                    : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300 dark:text-gray-400 dark:hover:text-gray-300'
                    }`}
                >
                  📅 Attendance Records
                </button>
                <button
                  onClick={() => setActiveTab('leaves')}
                  className={`py-2 px-1 border-b-2 font-medium text-sm ${activeTab === 'leaves'
                    ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                    : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300 dark:text-gray-400 dark:hover:text-gray-300'
                    }`}
                >
                  🌴 Leave Requests
                  {pendingLeaves > 0 && (
                    <span className="ml-1.5 inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-red-500 text-white text-[11px] font-semibold">{pendingLeaves}</span>
                  )}
                </button>
                <button
                  onClick={() => setActiveTab('locations')}
                  className={`py-2 px-1 border-b-2 font-medium text-sm ${activeTab === 'locations'
                    ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                    : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300 dark:text-gray-400 dark:hover:text-gray-300'
                    }`}
                >
                  📍 Live Locations
                </button>
                <button
                  onClick={() => setActiveTab('salary')}
                  className={`py-2 px-1 border-b-2 font-medium text-sm ${activeTab === 'salary'
                    ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                    : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300 dark:text-gray-400 dark:hover:text-gray-300'
                    }`}
                >
                  💰 Salary
                  {salaryPending > 0 && (
                    <span className="ml-1.5 inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-red-500 text-white text-[11px] font-semibold">{salaryPending}</span>
                  )}
                </button>
              </nav>
            </div>
          </div>

          {/* Attendance Records Tab */}
          {activeTab === 'attendance' && (
            <>
              {/* Filters */}
              <div className="mb-6">
                <div className="flex flex-wrap gap-4 items-end">
                  <div className="flex flex-col gap-2 w-full md:w-auto">
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                      Select Date
                    </label>
                    <div className="flex flex-wrap md:flex-nowrap gap-2 items-center">
                      {/* Preset quick-select — custom dropdown (Chrome ignores CSS on native <option>) */}
                      <div className="relative w-full md:w-auto">
                        <button
                          type="button"
                          onClick={() => setIsPresetOpen(o => !o)}
                          className="flex items-center justify-between gap-2 w-full md:w-auto min-w-[130px] bg-gray-50 border border-gray-300 text-gray-900 text-sm rounded-lg p-2.5 dark:bg-gray-700 dark:border-gray-600 dark:text-white hover:bg-gray-100 dark:hover:bg-gray-600 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        >
                          <span>{({ today: 'Today', yesterday: 'Yesterday', thisMonth: 'This Month', lastMonth: 'Last Month', custom: 'Custom Date' } as Record<string,string>)[datePreset] ?? 'Select'}</span>
                          <svg className={`w-4 h-4 ml-1 transition-transform ${isPresetOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
                        </button>
                        {isPresetOpen && (
                          <div className="absolute left-0 top-full mt-1 z-50 min-w-[130px] rounded-lg border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-700 shadow-lg overflow-hidden">
                            {(['today','yesterday','thisMonth','lastMonth','custom'] as const).map((val) => (
                              <button
                                key={val}
                                type="button"
                                onClick={() => { setDatePreset(val); setIsPresetOpen(false); }}
                                className={`w-full text-left px-4 py-2 text-sm ${
                                  datePreset === val
                                    ? 'bg-blue-500 text-white'
                                    : 'text-gray-900 dark:text-white hover:bg-gray-100 dark:hover:bg-gray-600'
                                }`}
                              >
                                {({ today: 'Today', yesterday: 'Yesterday', thisMonth: 'This Month', lastMonth: 'Last Month', custom: 'Custom Date' } as Record<string,string>)[val]}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="flex flex-1 min-w-0 items-center gap-1.5 md:gap-2">
                      {/* Raw date picker (From) — always visible */}
                      <input
                        type="date"
                        value={fromDate}
                        onChange={(e) => { setDatePreset('custom'); setFromDate(e.target.value); }}
                        className={`bg-gray-50 dark:bg-gray-700 border text-gray-900 dark:text-white text-sm rounded-lg focus:ring-blue-500 focus:border-blue-500 px-1.5 py-2.5 md:p-2.5 min-w-0 flex-1 md:flex-none ${
                          datePreset === 'custom' ? 'border-blue-400 dark:border-blue-500' : 'border-gray-300 dark:border-gray-600 opacity-75'
                        }`}
                      />
                      <span className="text-gray-500 dark:text-gray-400 font-medium md:px-1">to</span>
                      {/* Raw date picker (To) — always visible */}
                      <input
                        type="date"
                        value={toDate}
                        onChange={(e) => { setDatePreset('custom'); setToDate(e.target.value); }}
                        className={`bg-gray-50 dark:bg-gray-700 border text-gray-900 dark:text-white text-sm rounded-lg focus:ring-blue-500 focus:border-blue-500 px-1.5 py-2.5 md:p-2.5 min-w-0 flex-1 md:flex-none ${
                          datePreset === 'custom' ? 'border-blue-400 dark:border-blue-500' : 'border-gray-300 dark:border-gray-600 opacity-75'
                        }`}
                      />
                      </div>
                    </div>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                      Filter by User
                    </label>
                    <select
                      value={selectedUser}
                      onChange={(e) => setSelectedUser(e.target.value)}
                      className="bg-gray-50 border border-gray-300 text-gray-900 text-sm rounded-lg focus:ring-blue-500 focus:border-blue-500 block w-full p-2.5 dark:bg-gray-700 dark:border-gray-600 dark:placeholder-gray-400 dark:text-white"
                    >
                      <option value="" className="dark:bg-gray-700 dark:text-white">All Users</option>
                      {users.map(user => (
                        <option key={user.id} value={user.id.toString()} className="dark:bg-gray-700 dark:text-white">
                          {user.name} {user.isAdmin ? '(admin)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Salary Management Buttons */}
                  <div className="flex flex-col space-y-2">
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                      Salary Management
                    </label>
                    <div className="flex space-x-2">
                      <button
                        onClick={() => {
                          if (selectedUser) {
                            const user = users.find(u => u.id.toString() === selectedUser);
                            if (user) {
                              setSalaryModal({ userId: user.id, userName: user.name });
                              // Load persisted data for the current month
                              const currentMonth = fromDate.substring(0, 7);
                              const persistedData = loadSalaryDataFromStorage(user.id, currentMonth);
                              if (persistedData) {
                                setSalaryData(persistedData);
                              } else {
                                // Reset to default values with current month
                                setSalaryData({
                                  monthlySalary: '',
                                  weeklyOffDays: userSetting(attSettings, user.id, user.isAdmin).weeklyOffDays,
                                  month: currentMonth,
                                  additions: [],
                                  deductions: []
                                });
                              }
                            }
                          } else {
                            setToast({ message: 'Please select a user first', type: 'error' });
                          }
                        }}
                        className="bg-purple-600 hover:bg-purple-700 text-white text-sm px-4 py-2 rounded-lg transition-colors flex items-center space-x-1"
                      >
                        <span>💰</span>
                        <span>Calculate Salary</span>
                      </button>
                      <button
                        onClick={() => {
                          if (selectedUser) {
                            const userId = parseInt(selectedUser);
                            toggleStoredSalaries(userId);
                          } else {
                            setToast({ message: 'Please select a user first', type: 'error' });
                          }
                        }}
                        className="bg-blue-600 hover:bg-blue-700 text-white text-sm px-4 py-2 rounded-lg transition-colors flex items-center space-x-1"
                      >
                        <span>📊</span>
                        <span>View History</span>
                      </button>
                    </div>
                  </div>

                  {/* Backfill Attendance (admin only: this page and its API both require Admin) */}
                  <div className="flex flex-col space-y-2">
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                      Attendance Entry
                    </label>
                    <div className="flex space-x-2">
                      <button
                        onClick={() => openBackfill()}
                        className="bg-orange-500 hover:bg-orange-600 text-white text-sm px-4 py-2 rounded-lg transition-colors flex items-center space-x-1"
                      >
                        <span>📝</span>
                        <span>Backfill Attendance</span>
                      </button>
                      <button
                        onClick={() => setShowSettings(true)}
                        className="bg-gray-600 hover:bg-gray-700 text-white text-sm px-4 py-2 rounded-lg transition-colors flex items-center space-x-1"
                        title="Weekly off per user, who must mark attendance, late cut-off"
                      >
                        <span>⚙️</span>
                        <span>Settings</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Salary History Display */}
              {selectedUser && showStoredSalaries[parseInt(selectedUser)] && (
                <div className="mb-6 bg-gray-50 dark:bg-gray-900 rounded-lg p-6">
                  <div className="space-y-3">
                    <h4 className="font-medium text-gray-900 dark:text-white mb-3">
                      Salary History for {users.find(u => u.id.toString() === selectedUser)?.name}
                    </h4>
                    {storedSalaries
                      .filter(salary => salary.userId === parseInt(selectedUser))
                      .length === 0 ? (
                      <p className="text-gray-500 dark:text-gray-400 text-sm">
                        No salary calculations found for this user.
                      </p>
                    ) : (
                      <div className="grid gap-3">
                        {storedSalaries
                          .filter(salary => salary.userId === parseInt(selectedUser))
                          .sort((a, b) => new Date(b.calculatedAt).getTime() - new Date(a.calculatedAt).getTime())
                          .map((salary) => (
                            <div key={salary.id} className="bg-white dark:bg-gray-800 rounded-lg p-4 border border-gray-200 dark:border-gray-700">
                              <div className="flex justify-between items-start mb-2">
                                <div>
                                  <h5 className="font-medium text-gray-900 dark:text-white">
                                    {salary.month}
                                  </h5>
                                  <p className="text-sm text-gray-500 dark:text-gray-400">
                                    Calculated: {new Date(salary.calculatedAt).toLocaleString()}
                                  </p>
                                </div>
                                <div className="flex flex-col gap-2">
                                  <button
                                    onClick={() => handlePrintSlip(salary)}
                                    className="bg-green-600 hover:bg-green-700 text-white text-xs px-3 py-1 rounded-md transition-colors"
                                  >
                                    🖨️ Print Slip
                                  </button>
                                  <div className="flex items-center gap-2">
                                    <label className="flex items-center cursor-pointer">
                                      <input
                                        type="checkbox"
                                        checked={visibleSalarySlips[getSalarySlipVisibilityKey(salary.userId, salary.month)] || false}
                                        onChange={() => toggleSalarySlipVisibility(salary)}
                                        className="sr-only"
                                      />
                                      <div className={`relative w-10 h-5 rounded-full transition-colors ${visibleSalarySlips[getSalarySlipVisibilityKey(salary.userId, salary.month)]
                                        ? 'bg-blue-600'
                                        : 'bg-gray-300 dark:bg-gray-600'
                                        }`}>
                                        <div className={`absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full transition-transform ${visibleSalarySlips[getSalarySlipVisibilityKey(salary.userId, salary.month)]
                                          ? 'translate-x-5'
                                          : 'translate-x-0'
                                          }`}></div>
                                      </div>
                                      <span className="ml-2 text-xs text-gray-700 dark:text-gray-300">
                                        Show salary slip to user
                                      </span>
                                    </label>
                                  </div>
                                </div>
                              </div>
                              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
                                <div>
                                  <span className="text-gray-500 dark:text-gray-400">Monthly Salary:</span>
                                  <p className="font-medium text-gray-900 dark:text-white">₹{salary.monthlySalary.toFixed(2)}</p>
                                </div>
                                <div>
                                  <span className="text-gray-500 dark:text-gray-400 block mb-1">Present Days:</span>
                                  <PresentDaysTooltip
                                    userId={salary.userId}
                                    month={salary.month}
                                    targetValue={salary.attendance.presentDays}
                                    weeklyOffDays={salary.weeklyOffDays}
                                  />
                                </div>
                                <div>
                                  <span className="text-gray-500 dark:text-gray-400">Half Days:</span>
                                  <p className="font-medium text-gray-900 dark:text-white">{salary.attendance.halfDays}</p>
                                </div>
                                <div>
                                  <span className="text-gray-500 dark:text-gray-400">Final Salary:</span>
                                  <p className="font-medium text-green-600 dark:text-green-400">₹{(salary.salary.finalSalary || salary.salary.totalEarnedSalary).toFixed(2)}</p>
                                </div>
                              </div>
                            </div>
                          ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Day summary: counts, not marked, on leave, weekly off (single-day view) */}
              {!loading && fromDate && fromDate === toDate && (
                <DaySummaryPanel
                  date={fromDate}
                  users={selectedUser ? users.filter(u => u.id.toString() === selectedUser) : users}
                  records={attendanceRecords}
                  settings={attSettings}
                  leaves={leaves}
                  onBackfill={(userId) => openBackfill(String(userId), fromDate)}
                  onMessage={handleSendMessageClick}
                />
              )}

              {/* Loading State */}
              {loading && (
                <div className="text-center py-8">
                  <PulseLoadAnimation size="md" />
                  <p className="text-gray-600 dark:text-gray-400 mt-4">Loading attendance records...</p>
                </div>
              )}

              {/* Attendance Records Table */}
              {!loading && (
                <>
                  {attendanceRecords.length === 0 ? (
                    <div className="text-center py-8">
                      <div className="text-gray-400 text-6xl mb-4">📅</div>
                      <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-2">
                        No Attendance Records Found
                      </h3>
                      <p className="text-gray-600 dark:text-gray-400">
                        No attendance records found for {fromDate === toDate ? formatDate(fromDate) : `${formatDate(fromDate)} to ${formatDate(toDate)}`}
                      </p>
                    </div>
                  ) : (
                    <>
                      <div className="mb-4">
                        <p className="text-sm text-gray-600 dark:text-gray-400">
                          Showing {attendanceRecords.length} record(s) for {fromDate === toDate ? formatDate(fromDate) : `${formatDate(fromDate)} to ${formatDate(toDate)}`}
                        </p>
                      </div>

                      {/* Phone: one card per record */}
                      <div className="md:hidden space-y-3">
                        {sortedRecords.map((record) => (
                          <div key={record.id} className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-3">
                            <div className="flex gap-3">
                              {record.selfieData ? (
                                <button onClick={() => openGallery(0, [{ src: record.selfieData, title: 'Attendance Selfie' }])} className="shrink-0">
                                  <img src={record.selfieData} alt="Selfie" className="w-16 h-16 rounded-lg object-cover" />
                                </button>
                              ) : (
                                <div className="shrink-0 w-16 h-16 rounded-lg bg-gray-100 dark:bg-gray-700 flex items-center justify-center text-gray-400 text-xs">No photo</div>
                              )}
                              <div className="min-w-0 flex-1">
                                <div className="flex items-start justify-between gap-2">
                                  <button
                                    onClick={() => handleUserActivityClick(record.userId, record.userName)}
                                    className="text-blue-600 dark:text-blue-400 font-semibold text-left truncate"
                                  >
                                    {record.userName}
                                  </button>
                                  <span
                                    className={`shrink-0 inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium ${getStatusColor(record.status)}`}
                                    onDoubleClick={() => handleStatusDoubleClick(record)}
                                    title="Double-click to change status"
                                  >
                                    {getStatusText(record.status)}
                                  </span>
                                </div>
                                <div className="text-xs text-gray-600 dark:text-gray-400 mt-0.5">
                                  {formatDate(record.date)} · {record.time}
                                </div>
                                <div className="flex flex-wrap gap-1 mt-1">
                                  {record.source === 'backfill' ? (
                                    <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300">📝 Backfilled</span>
                                  ) : record.source && (
                                    <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${record.source === 'app' ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300' : 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300'}`}>
                                      {record.source === 'app' ? '📱 App' : '🌐 Web'}
                                    </span>
                                  )}
                                  {lateTag(record)}
                                </div>
                              </div>
                            </div>
                            <div className="flex flex-wrap gap-x-4 gap-y-1 mt-3 pt-2 border-t border-gray-100 dark:border-gray-700 text-sm font-medium">
                              <button onClick={() => handleSendMessageClick(record.userId, record.userName)} className="text-blue-600 dark:text-blue-400">💬 Message</button>
                              {record.location && (
                                <button onClick={() => openLocationInMaps(record.location!.latitude, record.location!.longitude)} className="text-green-600 dark:text-green-400">🗺️ Maps</button>
                              )}
                              {users.find(u => u.id === record.userId)?.requireMandatoryDocs && (
                                <button onClick={() => handleViewDocs(record.userId, record.userName, record.date)} className="text-purple-600 dark:text-purple-400">📄 Docs</button>
                              )}
                              <button onClick={() => deleteAttendanceRecord(record.id)} className="ml-auto text-red-600 dark:text-red-400">✕ Delete</button>
                            </div>
                          </div>
                        ))}
                      </div>

                      <div className="hidden md:block overflow-x-auto">
                        <table className="w-full text-sm text-left text-gray-500 dark:text-gray-400">
                          <thead className="text-xs text-gray-700 uppercase bg-gray-50 dark:bg-gray-700 dark:text-gray-400">
                            <tr>
                              <th scope="col" className="px-6 py-3">User</th>
                              <th
                                scope="col"
                                className="px-6 py-3 cursor-pointer select-none hover:bg-gray-100 dark:hover:bg-gray-600 transition-colors"
                                onClick={() =>
                                  setDateSortOrder(prev =>
                                    prev === 'none' || prev === 'desc' ? 'asc' : 'desc'
                                  )
                                }
                                title="Click to sort by date"
                              >
                                <span className="inline-flex items-center gap-1">
                                  Date
                                  <span className="inline-flex flex-col leading-none" style={{ fontSize: '10px', lineHeight: 1 }}>
                                    <span style={{ opacity: dateSortOrder === 'asc' ? 1 : 0.35, display: 'block', lineHeight: '1' }}>▲</span>
                                    <span style={{ opacity: dateSortOrder === 'desc' ? 1 : 0.35, display: 'block', lineHeight: '1' }}>▼</span>
                                  </span>
                                </span>
                              </th>
                              <th scope="col" className="px-6 py-3">Time</th>
                              <th scope="col" className="px-6 py-3">Status</th>
                              <th scope="col" className="px-6 py-3">Location</th>
                              <th scope="col" className="px-6 py-3">Selfie</th>
                              <th scope="col" className="px-6 py-3">Actions</th>
                            </tr>
                          </thead>
                          <tbody>
                            {sortedRecords.map((record) => (
                              <React.Fragment key={record.id}>
                                <tr className="bg-white border-b dark:bg-gray-800 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-600">
                                  <td className="px-6 py-4 font-medium text-gray-900 dark:text-white">
                                    <button
                                      onClick={() => handleUserActivityClick(record.userId, record.userName)}
                                      className="text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 hover:underline transition-colors duration-200 text-left font-medium"
                                    >
                                      {record.userName}
                                    </button>
                                    <div className="text-xs text-gray-500 dark:text-gray-400">
                                      ID: {record.userId}
                                    </div>
                                  </td>
                                  <td className="px-6 py-4">
                                    {formatDate(record.date)}
                                  </td>
                                  <td className="px-6 py-4">
                                    {record.time}
                                    {record.source === 'backfill' ? (
                                      <span
                                        className="mt-1 block w-fit px-2 py-0.5 rounded-full text-[11px] font-medium bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300"
                                        title={`Backfilled by admin${record.backfilledByName ? ` ${record.backfilledByName}` : ''}${record.note ? ` — ${record.note}` : ''}`}
                                      >
                                        📝 Backfilled
                                      </span>
                                    ) : record.source && (
                                      <span
                                        className={`mt-1 block w-fit px-2 py-0.5 rounded-full text-[11px] font-medium ${record.source === 'app' ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300' : 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300'}`}
                                        title={record.source === 'app' ? 'Marked from the mobile app' : 'Marked from the website'}
                                      >
                                        {record.source === 'app' ? '📱 App' : '🌐 Web'}
                                      </span>
                                    )}
                                    {lateTag(record)}
                                  </td>
                                  <td className="px-6 py-4">
                                    <span
                                      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium cursor-pointer hover:opacity-80 transition-opacity ${getStatusColor(record.status)}`}
                                      onDoubleClick={() => handleStatusDoubleClick(record)}
                                      title="Double-click to change status"
                                    >
                                      {getStatusText(record.status)}
                                    </span>
                                  </td>
                                  <td className="px-6 py-4">
                                    <span className="text-xs font-mono">
                                      {getLocationString(record.location)}
                                    </span>
                                  </td>
                                  <td className="px-6 py-4">
                                    {record.selfieData ? (
                                      <button
                                        onClick={() => openGallery(0, [{ src: record.selfieData, title: 'Attendance Selfie' }])}
                                        className="text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 font-medium"
                                      >
                                        📷 View
                                      </button>
                                    ) : (
                                      <span className="text-gray-400">—</span>
                                    )}
                                  </td>

                                  <td className="px-6 py-4">
                                    <div className="flex space-x-2">
                                      {users.find(u => u.id === record.userId)?.requireMandatoryDocs && (
                                        <button
                                          onClick={() => handleViewDocs(record.userId, record.userName, record.date)}
                                          className="text-purple-600 hover:text-purple-800 dark:text-purple-400 dark:hover:text-purple-300 font-medium transition-colors"
                                          title="View mandatory documents"
                                        >
                                          📄 View Docs
                                        </button>
                                      )}
                                      <button
                                        onClick={() => handleSendMessageClick(record.userId, record.userName)}
                                        className="text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 font-medium transition-colors"
                                        title="Send message to user"
                                      >
                                        💬 Message
                                      </button>
                                      {record.location && (
                                        <button
                                          onClick={() => openLocationInMaps(record.location!.latitude, record.location!.longitude)}
                                          className="text-green-600 hover:text-green-800 dark:text-green-400 dark:hover:text-green-300 font-medium"
                                        >
                                          🗺️ Maps
                                        </button>
                                      )}
                                      <button
                                        onClick={() => deleteAttendanceRecord(record.id)}
                                        className="text-red-600 hover:text-red-800 dark:text-red-400 dark:hover:text-red-300 font-medium transition-colors"
                                        title="Delete attendance record"
                                      >
                                        ✕
                                      </button>
                                    </div>
                                  </td>
                                </tr>

                              </React.Fragment>
                              ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </>
              )}
            </>
          )}

          {/* Leave Requests Tab */}
          {activeTab === 'leaves' && (
            <LeaveRequestsPanel
              leaves={leaves}
              loading={leavesLoading}
              onReload={fetchLeaves}
              onToast={(message, type) => setToast({ message, type })}
            />
          )}

          {/* Salary Tab */}
          {activeTab === 'salary' && (
            <AdminSalaryPanel
              onToast={(message, type) => setToast({ message, type })}
              onPendingChange={setSalaryPending}
            />
          )}

          {/* Live Locations Tab */}
          {activeTab === 'locations' && (
            <>
              <div className="flex justify-between items-center mb-6">
                <h2 className="text-xl font-semibold text-gray-900 dark:text-white">
                  Real-time User Locations
                </h2>
                <button
                  onClick={refreshLocations}
                  className="bg-blue-600 hover:bg-blue-700 text-white font-medium py-2 px-4 rounded-lg transition-colors"
                >
                  🔄 Refresh
                </button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left text-gray-500 dark:text-gray-400">
                  <thead className="text-xs text-gray-700 uppercase bg-gray-50 dark:bg-gray-700 dark:text-gray-400">
                    <tr>
                      <th scope="col" className="px-6 py-3">User</th>
                      <th scope="col" className="px-6 py-3">Status</th>
                      <th scope="col" className="px-6 py-3">Current Location</th>
                      <th scope="col" className="px-6 py-3">Location Time</th>
                      <th scope="col" className="px-6 py-3">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {userLocations.map((location) => {
                      const status = getLocationStatus(location);
                      return (
                        <tr key={location.userId} className="bg-white border-b dark:bg-gray-800 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-600">
                          <td className="px-6 py-4 font-medium text-gray-900 dark:text-white">
                            <button
                              onClick={() => handleUserActivityClick(location.userId, location.userName)}
                              className="text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 hover:underline transition-colors duration-200 text-left font-medium"
                            >
                              {location.userName}
                            </button>
                            <div className="text-xs text-gray-500 dark:text-gray-400">
                              ID: {location.userId}
                            </div>
                          </td>
                          <td className="px-6 py-4">
                            <div className="flex flex-col space-y-1">
                              <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${status.bgColor} ${status.color}`}>
                                <span className="mr-1">{status.icon}</span>
                                {status.status}
                              </span>
                              <div className="text-xs text-gray-500 dark:text-gray-400">
                                {status.description}
                              </div>
                            </div>
                          </td>
                          <td className="px-6 py-4">
                            {location.currentLocation ? (
                              <span className="text-xs font-mono">
                                {location.currentLocation.latitude.toFixed(6)}, {location.currentLocation.longitude.toFixed(6)}
                              </span>
                            ) : (
                              <span className="text-gray-400">No location data</span>
                            )}
                          </td>
                          <td className="px-6 py-4">
                            {new Date(location.currentLocation?.timestamp || location.lastUpdated).toLocaleString()}
                          </td>
                          <td className="px-6 py-4">
                            <div className="flex flex-col gap-1 items-start">
                              {location.currentLocation && (
                                <button
                                  onClick={() => openLocationInMaps(location.currentLocation!.latitude, location.currentLocation!.longitude)}
                                  className="text-green-600 hover:text-green-800 dark:text-green-400 dark:hover:text-green-300 font-medium"
                                >
                                  🗺️ View on Maps
                                </button>
                              )}
                              <button
                                onClick={() => setRouteUser({ userId: location.userId, userName: location.userName })}
                                className="text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 font-medium"
                              >
                                🛣️ Daily Route
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Salary Calculation Modal */}
      {salaryModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-gray-800 rounded-lg max-w-md w-full">
            <div className="p-6">
              <div className="flex justify-between items-center mb-4">
                <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
                  Calculate Salary - {salaryModal.userName}
                </h3>
                <button
                  onClick={() => {
                    setSalaryModal(null);
                    setSalaryData({ monthlySalary: '', weeklyOffDays: [], month: '', additions: [], deductions: [] });
                  }}
                  className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
                >
                  ✕
                </button>
              </div>

              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                    Monthly Salary (₹)
                  </label>
                  <input
                    type="number"
                    value={salaryData.monthlySalary}
                    onChange={(e) => updateSalaryData({ ...salaryData, monthlySalary: e.target.value })}
                    className="w-full bg-gray-50 border border-gray-300 text-gray-900 text-sm rounded-lg focus:ring-blue-500 focus:border-blue-500 p-2.5 dark:bg-gray-700 dark:border-gray-600 dark:placeholder-gray-400 dark:text-white"
                    placeholder="Enter monthly salary"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                    Weekly Off Days
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((day, index) => (
                      <label key={day} className="flex items-center space-x-2 text-sm">
                        <input
                          type="checkbox"
                          checked={salaryData.weeklyOffDays.includes(index)}
                          onChange={(e) => {
                            const updatedDays = e.target.checked
                              ? [...salaryData.weeklyOffDays, index]
                              : salaryData.weeklyOffDays.filter(d => d !== index);
                            updateSalaryData({ ...salaryData, weeklyOffDays: updatedDays });
                          }}
                          className="rounded border-gray-300 text-blue-600 focus:ring-blue-500 dark:border-gray-600 dark:bg-gray-700"
                        />
                        <span className="text-gray-700 dark:text-gray-300">{day}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                    Month (YYYY-MM)
                  </label>
                  <input
                    type="month"
                    value={salaryData.month || fromDate.substring(0, 7)}
                    max={getIndianMonth()}
                    onChange={(e) => {
                      const newMonth = e.target.value;
                      if (salaryModal && salaryModal.userId) {
                        const persistedData = loadSalaryDataFromStorage(salaryModal.userId, newMonth);
                        if (persistedData) {
                          setSalaryData(persistedData);
                        } else {
                          updateSalaryData({ ...salaryData, month: newMonth });
                        }
                      } else {
                        updateSalaryData({ ...salaryData, month: newMonth });
                      }
                    }}
                    className="w-full bg-gray-50 border border-gray-300 text-gray-900 text-sm rounded-lg focus:ring-blue-500 focus:border-blue-500 p-2.5 dark:bg-gray-700 dark:border-gray-600 dark:placeholder-gray-400 dark:text-white"
                  />
                </div>

                {/* Additions Section */}
                <div>
                  <div className="flex justify-between items-center mb-2">
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                      Additions
                    </label>
                    <button
                      type="button"
                      onClick={addAddition}
                      className="text-green-600 hover:text-green-700 text-sm font-medium"
                    >
                      + Add
                    </button>
                  </div>
                  {salaryData.additions.map((addition) => (
                    <div key={addition.id} className="flex gap-2 mb-2">
                      <input
                        type="text"
                        value={addition.description}
                        onChange={(e) => updateAddition(addition.id, 'description', e.target.value)}
                        placeholder="Description"
                        className="flex-1 bg-gray-50 border border-gray-300 text-gray-900 text-sm rounded-lg focus:ring-blue-500 focus:border-blue-500 p-2 dark:bg-gray-700 dark:border-gray-600 dark:placeholder-gray-400 dark:text-white"
                      />
                      <input
                        type="number"
                        value={addition.amount}
                        onChange={(e) => updateAddition(addition.id, 'amount', parseFloat(e.target.value) || 0)}
                        placeholder="Amount"
                        className="w-24 bg-gray-50 border border-gray-300 text-gray-900 text-sm rounded-lg focus:ring-blue-500 focus:border-blue-500 p-2 dark:bg-gray-700 dark:border-gray-600 dark:placeholder-gray-400 dark:text-white"
                      />
                      <button
                        type="button"
                        onClick={() => removeAddition(addition.id)}
                        className="text-red-600 hover:text-red-700 px-2"
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>

                {/* Deductions Section */}
                <div>
                  <div className="flex justify-between items-center mb-2">
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                      Deductions
                    </label>
                    <button
                      type="button"
                      onClick={addDeduction}
                      className="text-red-600 hover:text-red-700 text-sm font-medium"
                    >
                      + Add
                    </button>
                  </div>
                  {salaryData.deductions.map((deduction) => (
                    <div key={deduction.id} className="flex gap-2 mb-2">
                      <input
                        type="text"
                        value={deduction.description}
                        onChange={(e) => updateDeduction(deduction.id, 'description', e.target.value)}
                        placeholder="Description"
                        className="flex-1 bg-gray-50 border border-gray-300 text-gray-900 text-sm rounded-lg focus:ring-blue-500 focus:border-blue-500 p-2 dark:bg-gray-700 dark:border-gray-600 dark:placeholder-gray-400 dark:text-white"
                      />
                      <input
                        type="number"
                        value={deduction.amount}
                        onChange={(e) => updateDeduction(deduction.id, 'amount', parseFloat(e.target.value) || 0)}
                        placeholder="Amount"
                        className="w-24 bg-gray-50 border border-gray-300 text-gray-900 text-sm rounded-lg focus:ring-blue-500 focus:border-blue-500 p-2 dark:bg-gray-700 dark:border-gray-600 dark:placeholder-gray-400 dark:text-white"
                      />
                      <button
                        type="button"
                        onClick={() => removeDeduction(deduction.id)}
                        className="text-red-600 hover:text-red-700 px-2"
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>

                <div className="text-sm text-gray-600 dark:text-gray-400">
                  <p>Calculation will be based on:</p>
                  <ul className="list-disc list-inside mt-1">
                    <li>Attendance records for {salaryData.month || fromDate.substring(0, 7)}</li>
                    <li>Present days = Full pay</li>
                    <li>Half days = 50% pay</li>
                    <li>Absent days = No pay</li>
                  </ul>
                </div>
              </div>

              <div className="flex justify-end gap-3 mt-6">
                <button
                  onClick={() => {
                    setSalaryModal(null);
                    setSalaryData({ monthlySalary: '', weeklyOffDays: [], month: '', additions: [], deductions: [] });
                  }}
                  className="px-4 py-2 text-sm font-medium text-gray-700 bg-gray-200 hover:bg-gray-300 rounded-lg dark:bg-gray-600 dark:text-gray-300 dark:hover:bg-gray-500"
                >
                  Cancel
                </button>
                <button
                  onClick={calculateSalary}
                  disabled={!salaryData.monthlySalary || salaryData.weeklyOffDays.length === 0}
                  className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed rounded-lg"
                >
                  Calculate Salary
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Image Modal */}
      {/* Gallery Modal */}
      {galleryState.isOpen && (
        <div className="fixed inset-0 bg-black/95 flex flex-col z-[99999]">
          {/* Header */}
          <div className="absolute top-0 left-0 right-0 p-4 flex justify-between items-center z-10 bg-gradient-to-b from-black/50 to-transparent">
            <h3 className="text-lg font-semibold text-white px-2 truncate max-w-[70%]">
              {galleryState.items[galleryState.currentIndex]?.title}
              <span className="ml-2 text-sm font-normal text-gray-300">
                ({galleryState.currentIndex + 1} / {galleryState.items.length})
              </span>
            </h3>
            <button
              onClick={closeGallery}
              className="text-white/80 hover:text-white p-2 rounded-full hover:bg-white/10 transition-colors"
            >
              ✕ Close
            </button>
          </div>

          {/* Main Content */}
          <div className="flex-1 flex items-center justify-center overflow-hidden relative p-4">
            {/* Navigation Buttons */}
            {galleryState.items.length > 1 && (
              <>
                <button
                  onClick={() => {
                    setGalleryState(prev => ({
                      ...prev,
                      currentIndex: (prev.currentIndex - 1 + prev.items.length) % prev.items.length
                    }));
                    setZoom(1);
                    setRotation(0);
                  }}
                  className="absolute left-4 z-20 text-white/50 hover:text-white p-4 rounded-full hover:bg-white/10 transition-colors text-4xl"
                  disabled={galleryState.items.length <= 1}
                >
                  ‹
                </button>
                <button
                  onClick={() => {
                    setGalleryState(prev => ({
                      ...prev,
                      currentIndex: (prev.currentIndex + 1) % prev.items.length
                    }));
                    setZoom(1);
                    setRotation(0);
                  }}
                  className="absolute right-4 z-20 text-white/50 hover:text-white p-4 rounded-full hover:bg-white/10 transition-colors text-4xl"
                  disabled={galleryState.items.length <= 1}
                >
                  ›
                </button>
              </>
            )}

            {/* Image */}
            <div
              className="relative transition-transform duration-200 ease-out will-change-transform"
              style={{
                transform: `scale(${zoom}) rotate(${rotation}deg)`,
              }}
            >
              <img
                src={galleryState.items[galleryState.currentIndex]?.src}
                alt={galleryState.items[galleryState.currentIndex]?.title}
                className="max-h-[85vh] max-w-[90vw] object-contain shadow-2xl"
                draggable={false}
              />
            </div>
          </div>

          {/* Controls Toolbar */}
          <div className="absolute bottom-24 md:bottom-6 left-1/2 transform -translate-x-1/2 w-[90%] max-w-lg bg-gray-900/90 backdrop-blur-md rounded-full px-4 py-2 md:px-6 md:py-3 flex items-center justify-between md:space-x-6 shadow-2xl border border-white/10 z-20">
            <div className="flex items-center space-x-2 border-r border-white/20 pr-4">
              <button
                onClick={() => setZoom(z => Math.max(0.2, z - 0.2))}
                className="text-white hover:text-blue-400 transition-colors p-2 text-xl"
                title="Zoom Out (-)"
              >
                −
              </button>
              <span className="text-white/80 w-8 md:w-12 text-center text-xs md:text-sm tabular-nums">
                {Math.round(zoom * 100)}%
              </span>
              <button
                onClick={() => setZoom(z => Math.min(4, z + 0.2))}
                className="text-white hover:text-blue-400 transition-colors p-2 text-xl"
                title="Zoom In (+)"
              >
                +
              </button>
            </div>

            <button
              onClick={() => setRotation(r => r + 90)}
              className="text-white hover:text-blue-400 transition-colors p-2 flex items-center gap-2"
              title="Rotate 90°"
            >
              <span className="text-xl">↻</span>
              <span className="text-sm">Rotate</span>
            </button>

            <button
              onClick={() => {
                setZoom(1);
                setRotation(0);
              }}
              className="text-white hover:text-blue-400 transition-colors p-2 text-sm border-l border-white/20 pl-4"
            >
              Reset
            </button>
          </div>
        </div>
      )}

      {/* Print Slip Modal */}
      {printSlipModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-gray-800 rounded-lg max-w-4xl max-h-full overflow-auto">
            <div className="p-6">
              <div className="flex justify-between items-center mb-6">
                <h3 className="text-xl font-semibold text-gray-900 dark:text-white">
                  🖨️ Print Salary Slip - {printSlipModal.userName}
                </h3>
                <button
                  onClick={() => setPrintSlipModal(null)}
                  className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 text-xl"
                >
                  ✕
                </button>
              </div>

              {/* Salary Slip Preview */}
              <div className="bg-gray-50 dark:bg-gray-900 p-6 rounded-lg mb-6">
                <div className="text-center border-b-2 border-gray-300 pb-4 mb-6">
                  <h2 className="text-2xl font-bold text-gray-900 dark:text-white">EKTA ENTERPRISES </h2>
                  <p className="text-lg text-gray-600 dark:text-gray-400 mt-2">Salary Slip</p>
                </div>

                <div className="grid grid-cols-2 gap-6 mb-6">
                  <div>
                    <p className="text-sm text-gray-600 dark:text-gray-400">Employee Name:</p>
                    <p className="font-semibold text-gray-900 dark:text-white">{printSlipModal.userName}</p>
                  </div>
                  <div>
                    <p className="text-sm text-gray-600 dark:text-gray-400">Month:</p>
                    <p className="font-semibold text-gray-900 dark:text-white">{printSlipModal.month}</p>
                  </div>
                  <div>
                    <p className="text-sm text-gray-600 dark:text-gray-400">Generated On:</p>
                    <p className="font-semibold text-gray-900 dark:text-white">{new Date().toLocaleDateString()}</p>
                  </div>
                  <div>
                    <p className="text-sm text-gray-600 dark:text-gray-400">Calculated On:</p>
                    <p className="font-semibold text-gray-900 dark:text-white">{new Date(printSlipModal.calculatedAt).toLocaleDateString()}</p>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full border-collapse border border-gray-300 dark:border-gray-600">
                    <thead>
                      <tr className="bg-gray-200 dark:bg-gray-700">
                        <th className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-left text-gray-900 dark:text-white">Description</th>
                        <th className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-left text-gray-900 dark:text-white">Days/Count</th>
                        <th className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-right text-gray-900 dark:text-white">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-gray-900 dark:text-white">
                          Monthly Salary ({printSlipModal.totalDaysInMonth ?? (printSlipModal.totalWorkingDays + printSlipModal.weeklyOffDaysCount)} days)
                        </td>
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-gray-900 dark:text-white">-</td>
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-right text-gray-900 dark:text-white">₹{printSlipModal.monthlySalary.toFixed(2)}</td>
                      </tr>
                      <tr>
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-gray-900 dark:text-white">Daily Salary</td>
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-gray-900 dark:text-white">-</td>
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-right text-gray-900 dark:text-white">₹{printSlipModal.dailySalary.toFixed(2)}</td>
                      </tr>
                      <tr className="bg-gray-100 dark:bg-gray-800">
                        <td colSpan={3} className="border border-gray-300 dark:border-gray-600 px-4 py-2 font-semibold text-gray-900 dark:text-white">Attendance Summary</td>
                      </tr>
                      <tr>
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-gray-900 dark:text-white">Present Days</td>
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-gray-900 dark:text-white">{printSlipModal.attendance.presentDays}</td>
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-right text-gray-900 dark:text-white">₹{printSlipModal.salary.presentDaysSalary.toFixed(2)}</td>
                      </tr>
                      <tr>
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-gray-900 dark:text-white">Half Days</td>
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-gray-900 dark:text-white">{printSlipModal.attendance.halfDays}</td>
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-right text-gray-900 dark:text-white">₹{printSlipModal.salary.halfDaysSalary.toFixed(2)}</td>
                      </tr>
                      <tr>
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-gray-500 dark:text-gray-400">Absent Days (info only)</td>
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-gray-500 dark:text-gray-400">{printSlipModal.attendance.absentDays}</td>
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-right text-gray-500 dark:text-gray-400">₹0.00</td>
                      </tr>
                      {/* Weekly Off Paid Leaves */}
                      <tr className="bg-gray-100 dark:bg-gray-800">
                        <td colSpan={3} className="border border-gray-300 dark:border-gray-600 px-4 py-2 font-semibold text-gray-900 dark:text-white">Weekly Off Paid Leaves</td>
                      </tr>
                      <tr>
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-gray-900 dark:text-white">
                          Weekly Off (Paid)
                          {printSlipModal.weeklyOff && (
                            <span className="ml-2 text-xs text-gray-500 dark:text-gray-400">
                              — all working days present in those weeks
                            </span>
                          )}
                        </td>
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-gray-900 dark:text-white">
                          {printSlipModal.weeklyOff?.paidDays ?? 0}
                        </td>
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-right text-green-600 dark:text-green-400">
                          ₹{(printSlipModal.weeklyOff?.paidAmount ?? 0).toFixed(2)}
                        </td>
                      </tr>
                      <tr>
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-gray-500 dark:text-gray-400">
                          Weekly Off (Unpaid)
                          <span className="ml-2 text-xs text-gray-400 dark:text-gray-500">— absent/unmarked days in those weeks</span>
                        </td>
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-gray-500 dark:text-gray-400">
                          {printSlipModal.weeklyOff?.unpaidDays ?? 0}
                        </td>
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-right text-gray-500 dark:text-gray-400">₹0.00</td>
                      </tr>
                      <tr className="bg-gray-100 dark:bg-gray-800">
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 font-bold text-gray-900 dark:text-white">Total Earned Salary</td>
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-gray-900 dark:text-white">-</td>
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-right font-bold text-gray-900 dark:text-white">₹{printSlipModal.salary.totalEarnedSalary.toFixed(2)}</td>
                      </tr>
                      {printSlipModal.additions && printSlipModal.additions.length > 0 && (
                        <>
                          <tr className="bg-gray-100 dark:bg-gray-800">
                            <td colSpan={3} className="border border-gray-300 dark:border-gray-600 px-4 py-2 font-semibold text-gray-900 dark:text-white">Additions</td>
                          </tr>
                          {printSlipModal.additions.map((addition, index) => (
                            <tr key={index}>
                              <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-gray-900 dark:text-white">{addition.description}</td>
                              <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-gray-900 dark:text-white">-</td>
                              <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-right text-green-600 dark:text-green-400">+₹{addition.amount.toFixed(2)}</td>
                            </tr>
                          ))}
                        </>
                      )}
                      {printSlipModal.deductions && printSlipModal.deductions.length > 0 && (
                        <>
                          <tr className="bg-gray-100 dark:bg-gray-800">
                            <td colSpan={3} className="border border-gray-300 dark:border-gray-600 px-4 py-2 font-semibold text-gray-900 dark:text-white">Deductions</td>
                          </tr>
                          {printSlipModal.deductions.map((deduction, index) => (
                            <tr key={index}>
                              <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-gray-900 dark:text-white">{deduction.description}</td>
                              <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-gray-900 dark:text-white">-</td>
                              <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-right text-red-600 dark:text-red-400">-₹{deduction.amount.toFixed(2)}</td>
                            </tr>
                          ))}
                        </>
                      )}
                      <tr className="bg-green-100 dark:bg-green-900">
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 font-bold text-gray-900 dark:text-white">Final Salary</td>
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-gray-900 dark:text-white">-</td>
                        <td className="border border-gray-300 dark:border-gray-600 px-4 py-2 text-right font-bold text-green-600 dark:text-green-400">₹{(printSlipModal.salary.finalSalary || printSlipModal.salary.totalEarnedSalary).toFixed(2)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div className="text-center mt-6 text-sm text-gray-600 dark:text-gray-400">
                  <p>This is a computer-generated salary slip.</p>
                </div>
              </div>

              <div className="flex justify-end gap-3">
                <button
                  onClick={() => setPrintSlipModal(null)}
                  className="px-4 py-2 text-sm font-medium text-gray-700 bg-gray-200 hover:bg-gray-300 rounded-lg dark:bg-gray-600 dark:text-gray-300 dark:hover:bg-gray-500"
                >
                  Close
                </button>
                <button
                  onClick={printSalarySlip}
                  className="px-4 py-2 text-sm font-medium text-white bg-green-600 hover:bg-green-700 rounded-lg"
                >
                  🖨️ Print
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* User Activity Modal */}
      {userActivityModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-gray-800 rounded-lg max-w-4xl w-full max-h-[90vh] overflow-hidden">
            <div className="p-6">
              <div className="flex justify-between items-center mb-6">
                <h3 className="text-xl font-semibold text-gray-900 dark:text-white">
                  👤 User Activity - {userActivityModal.userName}
                </h3>
                <button
                  onClick={() => {
                    setUserActivityModal(null);
                    setUserActivityLogs([]);
                  }}
                  className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 text-xl"
                >
                  ✕
                </button>
              </div>

              <div className="mb-4 flex items-center space-x-4">
                <span className="text-sm font-medium text-gray-700 dark:text-gray-300">Filter:</span>
                <label className="inline-flex items-center">
                  <input
                    type="checkbox"
                    className="form-checkbox h-4 w-4 text-blue-600 rounded border-gray-300 focus:ring-blue-500 dark:border-gray-600 dark:bg-gray-700"
                    onChange={(e) => {
                      if (e.target.checked) {
                        // Filter logs for today
                        const today = new Date();
                        today.setHours(0, 0, 0, 0);
                        const filteredLogs = userActivityLogs.filter(log => {
                          const logDate = new Date(log.timestamp);
                          return logDate >= today;
                        });
                        setUserActivityLogs(filteredLogs);
                      } else {
                        // Reset filter by refetching all logs
                        fetchUserActivityLogs(userActivityModal.userId);
                      }
                    }}
                  />
                  <span className="ml-2 text-sm text-gray-700 dark:text-gray-300">Today</span>
                </label>
                <label className="inline-flex items-center">
                  <input
                    type="checkbox"
                    className="form-checkbox h-4 w-4 text-blue-600 rounded border-gray-300 focus:ring-blue-500 dark:border-gray-600 dark:bg-gray-700"
                    onChange={(e) => {
                      if (e.target.checked) {
                        // Filter logs for last week
                        const lastWeek = new Date();
                        lastWeek.setDate(lastWeek.getDate() - 7);
                        const filteredLogs = userActivityLogs.filter(log => {
                          const logDate = new Date(log.timestamp);
                          return logDate >= lastWeek;
                        });
                        setUserActivityLogs(filteredLogs);
                      } else {
                        // Reset filter by refetching all logs
                        fetchUserActivityLogs(userActivityModal.userId);
                      }
                    }}
                  />
                  <span className="ml-2 text-sm text-gray-700 dark:text-gray-300">Last Week</span>
                </label>
              </div>

              <div className="max-h-[60vh] overflow-y-auto">
                {activityLoading ? (
                  <div className="flex items-center justify-center py-12">
                    <PulseLoadAnimation size="sm" />
                    <span className="ml-3 text-gray-600 dark:text-gray-400">Loading activity logs...</span>
                  </div>
                ) : userActivityLogs.length === 0 ? (
                  <div className="text-center py-12">
                    <div className="text-gray-400 text-6xl mb-4">📋</div>
                    <p className="text-gray-500 dark:text-gray-400">No activity logs found for this user.</p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {userActivityLogs.map((log) => (
                      <div key={log.id} className="bg-gray-50 dark:bg-gray-700 rounded-lg p-4 border-l-4 border-blue-500">
                        <div className="flex justify-between items-start mb-2">
                          <div className="flex-1">
                            <div className="flex items-center space-x-2 mb-1">
                              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-300">
                                {log.page}
                              </span>
                              <span className="text-sm font-medium text-gray-900 dark:text-white">
                                {log.action}
                              </span>
                            </div>
                            <p className="text-sm text-gray-600 dark:text-gray-400">
                              🕒 {new Date(log.timestamp).toLocaleString()}
                            </p>
                            {log.ipAddress && (
                              <p className="text-xs text-gray-500 dark:text-gray-500 mt-1">
                                🌐 IP: {log.ipAddress}
                              </p>
                            )}
                          </div>
                          <div className="text-xs text-gray-400 dark:text-gray-500">
                            <div className="text-xs text-gray-400 dark:text-gray-500 flex flex-col items-end">
                              <span>
                                {(() => {
                                  const now = new Date();
                                  const logTime = new Date(log.timestamp);
                                  const diffMs = now.getTime() - logTime.getTime();
                                  const diffMins = Math.floor(diffMs / (1000 * 60));
                                  const diffHours = Math.floor(diffMins / 60);
                                  const diffDays = Math.floor(diffHours / 24);

                                  if (diffMins < 1) return 'Just now';
                                  if (diffMins < 60) return `${diffMins}m ago`;
                                  if (diffHours < 24) return `${diffHours}h ago`;
                                  return `${diffDays}d ago`;
                                })()}
                              </span>
                              {log.duration && (
                                <span className="mt-1" title={`${(log.duration / 1000).toFixed(1)}s`}>
                                  ⏱️ {log.duration < 60000
                                    ? `${Math.round(log.duration / 1000)}s`
                                    : `${Math.round(log.duration / 60000)}m`}
                                </span>
                              )}
                              {log.nextPage && (
                                <span className="mt-1 text-blue-400" title={`Next: ${log.nextPage}`}>
                                  ➡️ {log.nextPage.split('/').pop()}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex justify-end mt-6">
                <button
                  onClick={() => {
                    setUserActivityModal(null);
                    setUserActivityLogs([]);
                  }}
                  className="px-4 py-2 text-sm font-medium text-gray-700 bg-gray-200 hover:bg-gray-300 rounded-lg dark:bg-gray-600 dark:text-gray-300 dark:hover:bg-gray-500 transition-colors"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Send Message Modal */}
      {messageModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-gray-800 rounded-lg shadow-xl w-full max-w-md max-h-[90vh] overflow-y-auto">
            <div className="p-6">
              <div className="flex justify-between items-center mb-4">
                <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
                  💬 Send Message to {messageModal.userName}
                </h3>
                <button
                  onClick={() => {
                    setMessageModal(null);
                    setMessageData({ message: '', photoAttachment: null, photoPreview: null });
                  }}
                  className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition-colors"
                >
                  ✕
                </button>
              </div>

              <div className="space-y-4">
                {/* Message Text Input */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                    Message
                  </label>
                  <textarea
                    value={messageData.message}
                    onChange={(e) => setMessageData(prev => ({ ...prev, message: e.target.value }))}
                    placeholder="Type your message here..."
                    rows={4}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 dark:bg-gray-700 dark:border-gray-600 dark:text-white dark:focus:ring-blue-400 resize-none"
                  />
                </div>

                {/* Photo Attachment */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                    Photo Attachment (Optional)
                  </label>

                  {messageData.photoPreview ? (
                    <div className="relative">
                      <img
                        src={messageData.photoPreview}
                        alt="Photo preview"
                        className="w-full h-32 object-cover rounded-lg border border-gray-300 dark:border-gray-600"
                      />
                      <button
                        onClick={removePhotoAttachment}
                        className="absolute top-2 right-2 bg-red-500 hover:bg-red-600 text-white rounded-full w-6 h-6 flex items-center justify-center text-sm transition-colors"
                        title="Remove photo"
                      >
                        ✕
                      </button>
                    </div>
                  ) : (
                    <div className="border-2 border-dashed border-gray-300 dark:border-gray-600 rounded-lg p-4 text-center">
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handlePhotoAttachment}
                        className="hidden"
                        id="photo-upload"
                      />
                      <label
                        htmlFor="photo-upload"
                        className="cursor-pointer flex flex-col items-center space-y-2"
                      >
                        <div className="text-gray-400 text-2xl">📷</div>
                        <span className="text-sm text-gray-600 dark:text-gray-400">
                          Click to attach a photo
                        </span>
                        <span className="text-xs text-gray-500 dark:text-gray-500">
                          Max size: 5MB
                        </span>
                      </label>
                    </div>
                  )}
                </div>

                {/* Action Buttons */}
                <div className="flex justify-end space-x-3 pt-4">
                  <button
                    onClick={() => {
                      setMessageModal(null);
                      setMessageData({ message: '', photoAttachment: null, photoPreview: null });
                    }}
                    className="px-4 py-2 text-sm font-medium text-gray-700 bg-gray-200 hover:bg-gray-300 rounded-lg dark:bg-gray-600 dark:text-gray-300 dark:hover:bg-gray-500 transition-colors"
                    disabled={sendingMessage}
                  >
                    Cancel
                  </button>
                  <button
                    onClick={sendMessage}
                    disabled={sendingMessage || (!messageData.message.trim() && !messageData.photoAttachment)}
                    className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg disabled:bg-gray-400 disabled:cursor-not-allowed transition-colors flex items-center space-x-2"
                  >
                    {sendingMessage ? (
                      <>
                        <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white"></div>
                        <span>Sending...</span>
                      </>
                    ) : (
                      <>
                        <span>📤</span>
                        <span>Send Message</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {routeUser && (
        <UserRouteModal
          userId={routeUser.userId}
          userName={routeUser.userName}
          onClose={() => setRouteUser(null)}
        />
      )}

      {/* Backfill Attendance Modal (admin only) */}
      {backfillFor && (
        <BackfillModal
          users={users}
          settings={attSettings}
          initialUserId={backfillFor.userId}
          initialDate={backfillFor.date}
          onClose={() => setBackfillFor(null)}
          onSaved={(message) => { setToast({ message, type: 'success' }); setBackfillFor(null); fetchAttendanceRecords(); }}
          onError={(message) => setToast({ message, type: 'error' })}
        />
      )}

      {/* Attendance Settings Modal (admin only) */}
      {showSettings && (
        <AttendanceSettingsModal
          users={users}
          settings={attSettings}
          onClose={() => setShowSettings(false)}
          onSaved={(next, message) => { setAttSettings(next); setShowSettings(false); setToast({ message, type: 'success' }); }}
          onError={(message) => setToast({ message, type: 'error' })}
        />
      )}

      {toast && (
        <Toast
          message={toast.message}
          type={toast.type}
          onClose={() => setToast(null)}
        />
      )}


    </>
  );
};

export default AdminAttendance;