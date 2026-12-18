import React, { useState, useEffect, useLayoutEffect, Suspense, lazy } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { MediaProvider } from './context/MediaContext';
import { CallProvider } from './context/CallContext';
import { GroupCallProvider } from './context/GroupCallContext';
import { GlobalNotificationToast } from './components/GlobalNotificationToast';
import { Navbar } from './components/Navbar';
import { NotificationPrompt } from './components/NotificationPrompt';
// NEW: notification auto-refresh (adjust path if your service lives elsewhere)
import { loadNotifications, markNotificationAsRead } from './utils/notifications';
import { syncFollowsFromServer } from './utils/follows';

import { FeedView } from './views/FeedView';
// Chunk-load self-heal: every deploy renames the hashed chunks and the old
// files 404. A phone holding the old app that opens a view whose chunk is
// gone would hang on Suspense ("Loading…") forever — there is no error
// boundary to catch it. Reload once for fresh files instead; the session
// flag stops any reload loop.
const lazyRetry = <T extends React.ComponentType<any>>(
  importer: () => Promise<{ default: T }>
) => {
  return lazy(() =>
    importer().catch((err) => {
      try {
        if (!sessionStorage.getItem('oc_chunk_reload')) {
          sessionStorage.setItem('oc_chunk_reload', '1');
          window.location.reload();
          // Never-settling promise so React keeps the fallback up while
          // the reload happens instead of flashing an error.
          return new Promise<{ default: T }>(() => {});
        }
      } catch {}
      throw err;
    })
  );
};
// Route-based code splitting: every non-default view loads on demand,
// keeping the initial bundle small for a fast first paint.
const VideosView = lazyRetry(() => import('./views/VideosView').then((m) => ({ default: m.VideosView })));
const LiveBroadcastView = lazyRetry(() => import('./views/LiveBroadcastView').then((m) => ({ default: m.LiveBroadcastView })));
const GroupRoomsView = lazyRetry(() => import('./views/GroupRoomsView').then((m) => ({ default: m.GroupRoomsView })));
const MessengerView = lazyRetry(() => import('./views/MessengerView').then((m) => ({ default: m.MessengerView })));
const ProfileView = lazyRetry(() => import('./views/ProfileView').then((m) => ({ default: m.ProfileView })));
import type { UserProfileData } from './views/ProfileView';
const AdminPanelView = lazyRetry(() => import('./views/AdminPanelView').then((m) => ({ default: m.AdminPanelView })));
const CalendarView = lazyRetry(() => import('./views/CalendarView').then((m) => ({ default: m.CalendarView })));
const ChurchesView = lazyRetry(() => import('./views/ChurchesView').then((m) => ({ default: m.ChurchesView })));
const ChurchProfileView = lazyRetry(() => import('./views/ChurchProfileView').then((m) => ({ default: m.ChurchProfileView })));
const KidsView = lazyRetry(() => import('./views/KidsView').then((m) => ({ default: m.KidsView })));
const MarketplaceView = lazyRetry(() => import('./views/MarketplaceView').then((m) => ({ default: m.MarketplaceView })));
const JobsView = lazyRetry(() => import('./views/JobsView').then((m) => ({ default: m.JobsView })));
const SettingsView = lazyRetry(() => import('./views/SettingsView').then((m) => ({ default: m.SettingsView })));
const RadioView = lazyRetry(() => import('./views/RadioView').then((m) => ({ default: m.RadioView })));
const StudyView = lazyRetry(() => import('./views/StudyView').then((m) => ({ default: m.StudyView })));
const FamilyCasesView = lazyRetry(() => import('./views/FamilyCasesView').then((m) => ({ default: m.FamilyCasesView })));
const WorldView = lazyRetry(() => import('./views/WorldView').then((m) => ({ default: m.WorldView })));
const NotificationsView = lazyRetry(() => import('./views/NotificationsView').then((m) => ({ default: m.NotificationsView })));
const LibraryView = lazyRetry(() => import('./views/LibraryView').then((m) => ({ default: m.LibraryView })));
// Load slimming (2026-10-21): modals, the landing page and desktop-only
// panels load on demand — none of them are needed for the first paint.
const GroupCallModal = lazyRetry(() => import('./components/GroupCallModal').then((m) => ({ default: m.GroupCallModal })));
const Sidebar = lazyRetry(() => import('./components/Sidebar').then((m) => ({ default: m.Sidebar })));
const ActiveChatsPanel = lazyRetry(() => import('./components/ActiveChatsPanel').then((m) => ({ default: m.ActiveChatsPanel })));
const InviteModal = lazyRetry(() => import('./components/InviteModal').then((m) => ({ default: m.InviteModal })));
const CandleModal = lazyRetry(() => import('./components/CandleModal'));
const ThemePickerModal = lazyRetry(() => import('./components/ThemePickerModal'));
const EditProfileModal = lazyRetry(() => import('./components/EditProfileModal').then((m) => ({ default: m.EditProfileModal })));
const AuthModal = lazyRetry(() => import('./components/AuthModal').then((m) => ({ default: m.AuthModal })));
const LandingPage = lazyRetry(() => import('./components/LandingPage').then((m) => ({ default: m.LandingPage })));
import { updateSEOForView } from './utils/seo';

// Lightweight fallback shown while a lazily-loaded view chunk downloads.
const ViewLoadingFallback = () => (
  <div className="flex flex-col items-center justify-center py-20 gap-3">
    <div className="w-10 h-10 rounded-full border-4 border-(--ln-gold) border-t-transparent animate-spin" />
    <p className="text-xs text-(--tx-mute) font-serif">Loading…</p>
  </div>
);

// Per-view safety net: if one screen crashes (bad data, bad chunk), only
// that screen shows the snag panel — the navbar and the rest of the app
// stay up, and the panel names the screen that broke so a screenshot of
// it says exactly where the crash lives. Mounted with key={currentView}
// so switching screens gives it fresh state.
const VIEW_LABELS: Record<string, string> = {
  feed: 'Feed', videos: 'Videos', reels: 'Videos', library: 'Library',
  live: 'Live broadcasts', myNetwork: 'My Network', kids: 'Kids Corner',
  messages: 'Messages', notifications: 'Notifications', profile: 'Profile',
  admin: 'Admin Panel', calendar: 'Calendar', churches: 'Churches',
  churchProfile: 'Church profile', marketplace: 'Marketplace', jobs: 'Jobs',
  settings: 'Settings', radio: 'Radio', study: 'Study Corner', familyCases: 'Family Cases',
};

class ViewErrorBoundary extends React.Component<
  { viewName: string; children: React.ReactNode },
  { hasError: boolean; errorMessage: string; errorStack: string; componentStack: string }
> {
  constructor(props: { viewName: string; children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '', errorStack: '', componentStack: '' };
  }
  static getDerivedStateFromError(err: unknown) {
    return { hasError: true, errorMessage: err instanceof Error ? err.message : String(err) };
  }
  componentDidCatch(err: unknown, errorInfo?: React.ErrorInfo) {
    console.error('[App] view render error:', this.props.viewName, err);
    const stack = err instanceof Error && err.stack ? err.stack : '';
    const compStack = errorInfo && errorInfo.componentStack ? errorInfo.componentStack : '';
    this.setState({ errorStack: stack, componentStack: compStack });
  }
  render() {
    if (this.state.hasError) {
      const label = VIEW_LABELS[this.props.viewName] || this.props.viewName;
      return (
        <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
          <div className="text-2xl text-(--ac-gold-tx)">☨</div>
          <p className="font-serif font-bold mt-3">The {label} screen hit a snag.</p>
          <p className="text-xs opacity-80 mt-1">The rest of the app is fine — tap below to reload, or use the menu to open another screen.</p>
          <button
            onClick={() => {
              try { sessionStorage.removeItem('oc_chunk_reload'); } catch {}
              try { sessionStorage.removeItem('oc_boot_reload'); } catch {}
              window.location.reload();
            }}
            className="mt-4 px-5 py-2.5 rounded-full bg-(--ac-gold) text-white font-bold text-sm"
          >Reload the app</button>
          {this.state.errorMessage && (
            <p className="mt-4 text-[11px] font-mono opacity-65 break-words text-left bg-black/5 dark:bg-white/5 rounded-lg px-3 py-2 max-w-md">
              {this.state.errorMessage}
            </p>
          )}
          {this.state.componentStack && (
            <pre className="mt-3 text-[10px] font-mono opacity-60 break-words text-left bg-black/5 dark:bg-white/5 rounded-lg px-3 py-2 max-w-md whitespace-pre-wrap">
              {this.state.componentStack.split('\n').slice(0, 12).join('\n')}
            </pre>
          )}
          {this.state.errorStack && (
            <pre className="mt-3 text-[10px] font-mono opacity-50 break-words text-left bg-black/5 dark:bg-white/5 rounded-lg px-3 py-2 max-w-md whitespace-pre-wrap">
              {this.state.errorStack.split('\n').slice(0, 6).join('\n')}
            </pre>
          )}
        </div>
      );
    }
    return this.props.children;
  }
}

function AppContent() {
  const [currentView, setCurrentView] = useState<string>(() => {
    try {
      const saved = localStorage.getItem('orthodox_active_tab');
      if (saved) return saved;
    } catch (e) {
      console.warn('LocalStorage active tab read error:', e);
    }
    return 'feed';
  });
  const currentViewRef = React.useRef(currentView);
  currentViewRef.current = currentView;
  const lastFeedBackRef = React.useRef(0);
  const [showExitToast, setShowExitToast] = useState(false);
  const [isInviteOpen, setIsInviteOpen] = useState<boolean>(false);
  const [isEditProfileOpen, setIsEditProfileOpen] = useState<boolean>(false);
  const [candleOpen, setCandleOpen] = useState<boolean>(false);
  const [candleMode, setCandleMode] = useState<'welcome' | 'pray'>('pray');
  // Re-open the theme picker from settings (palette button)
  useEffect(() => {
    const openPicker = () => setShowThemePicker(true);
    window.addEventListener('oc:open-theme-picker', openPicker);
    return () => window.removeEventListener('oc:open-theme-picker', openPicker);
  }, []);

  const [showThemePicker, setShowThemePicker] = useState<boolean>(() => {
    try {
      return !localStorage.getItem('oc_theme_chosen');
    } catch {
      return false;
    }
  });

  // Candle: opened from the 🕯 button (oc:open-candle event), or once as a
  // welcome ritual right after a new user signs up.
  useEffect(() => {
    const openCandle = () => {
      setCandleMode('pray');
      setCandleOpen(true);
    };
    window.addEventListener('oc:open-candle', openCandle);
    try {
      if (localStorage.getItem('oc_welcome_candle') === '1') {
        localStorage.removeItem('oc_welcome_candle');
        setCandleMode('welcome');
        setCandleOpen(true);
      }
    } catch {}
    return () => window.removeEventListener('oc:open-candle', openCandle);
  }, []);
  const [activeMessengerContactId, setActiveMessengerContactId] = useState<string | undefined>(undefined);
  const [viewedUserProfile, setViewedUserProfile] = useState<UserProfileData | null>(null);
  // ?user=<id> restore: captured synchronously on first render so the
  // profile view shows a loader (never the signed-in user's own profile —
  // viewedUser=null means "own profile") while the viewed profile loads.
  const [restoringUserId, setRestoringUserId] = useState<string | null>(() => {
    // The ?user= param is primary; localStorage is the backup for phones
    // that drop the query string on reload/app restart.
    try {
      return new URLSearchParams(window.location.search).get('user')
        || localStorage.getItem('orthodox_viewed_user_id');
    } catch { return null; }
  });
  const [selectedChurchId, setSelectedChurchId] = useState<string | null>(null);
  // When a notification targets a specific post, we navigate to the feed and
  // ask FeedView to scroll to + highlight that post, then clear it.
  const [focusPostId, setFocusPostId] = useState<string | null>(null);
  // Share-link deep link: ?live=<streamId> opens the live view on that stream.
  const [focusStreamId, setFocusStreamId] = useState<string | null>(null);
  // Share-link deep link: ?book=<bookId> opens the library focused on that book.
  const [focusBookId, setFocusBookId] = useState<string | null>(null);
  // Settings -> Moderation deep link: which admin tab to open.
  const [adminInitialTab, setAdminInitialTab] = useState<'reports' | 'audit' | undefined>(undefined);
  // Share-link deep link: ?synax=<MM-DD> opens the Synaxarium reader on that Coptic day.
  const [focusSynaxKey, setFocusSynaxKey] = useState<string | null>(null);
  // Share-link deep link: ?track=<radioTrackId> opens the radio on that track.
  const [focusTrackId, setFocusTrackId] = useState<string | null>(null);
  // Share-link deep link: ?radioLive=1 opens the radio on the live broadcast.
  const [focusRadioLive, setFocusRadioLive] = useState(false);
  // Share-link deep link: ?event=<eventId> opens the calendar on that event.
  const [focusEventId, setFocusEventId] = useState<string | null>(null);
  // Share-link deep link: ?listing=<listingId> opens the marketplace on that listing.
  const [focusListingId, setFocusListingId] = useState<string | null>(null);


  // Check URL params for referral invite link /invite?ref=xyz
  useEffect(() => {
    const path = window.location.pathname;
    const searchParams = new URLSearchParams(window.location.search);

    if (path.includes('/invite') || searchParams.has('ref')) {
      setIsInviteOpen(true);
    }

    // Phone-top notification tap: service worker appends ?readNotif=<id> so the
    // tapped notification is marked as read (badge clears) on app open.
    const readNotifId = searchParams.get('readNotif');
    if (readNotifId) {
      markNotificationAsRead(readNotifId).catch(() => {});
      searchParams.delete('readNotif');
    }

    // Profile deep link: ?user=<id> reopens that user's profile (e.g. after
    // a refresh). Unlike the share links below, this param is intentionally
    // kept in the URL so every refresh restores the same profile.
    // restoringUserId (captured at mount) drives a loader until the fetch
    // lands, so the signed-in user's own profile never flashes in between.
    if (restoringUserId) {
      const restoreId = restoringUserId;
      const fallBackToSavedTab = () => {
        try {
          const saved = localStorage.getItem('orthodox_active_tab');
          setCurrentView(saved && saved !== 'profile' ? saved : 'feed');
        } catch { setCurrentView('feed'); }
      };
      void (async () => {
        try {
          const r = await fetch(`/api/profiles/${encodeURIComponent(restoreId)}`);
          const d = await r.json().catch(() => ({} as any));
          if (d && d.success && d.profile) {
            const p = d.profile;
            // Normalize the API shape (full_name/avatar_url) to UserProfileData
            // (name/avatar): ProfileView treats a missing `name` as "own
            // profile", which mixed the signed-in account into the restored page.
            setViewedUserProfile({
              id: p.id,
              name: p.full_name || p.name || '',
              avatar: p.avatar_url || p.avatar || '',
              parish: p.parish || '',
              role: p.role || 'user',
              bio: p.bio || '',
            } as UserProfileData);
            setCurrentView('profile');
          } else {
            fallBackToSavedTab();
          }
        } catch {
          fallBackToSavedTab();
        } finally {
          setRestoringUserId(null);
        }
      })();
    }

    // Share-link deep links: ?post=<id> opens the feed focused on that post,
    // ?live=<id> opens the live view on that stream, ?synax=<MM-DD> opens the
    // Synaxarium reader on that Coptic day. Consumed once, then the
    // URL is cleaned so a refresh doesn't re-trigger the jump.
    if (searchParams.get('view') === 'world') setCurrentView('world');
    const sharedPostId = searchParams.get('post');
    const sharedLiveId = searchParams.get('live');
    const sharedBookId = searchParams.get('book');
    const sharedSynaxKey = searchParams.get('synax');
    const sharedTrackId = searchParams.get('track');
    const sharedRadioLive = searchParams.get('radioLive');
    const sharedEventId = searchParams.get('event');
    const sharedListingId = searchParams.get('listing');
    if (sharedPostId) {
      setFocusPostId(sharedPostId);
      setCurrentView('feed');
      searchParams.delete('post');
    }
    if (sharedLiveId) {
      setFocusStreamId(sharedLiveId);
      setCurrentView('live');
      searchParams.delete('live');
    }
    if (sharedBookId) {
      setFocusBookId(sharedBookId);
      setCurrentView('library');
      searchParams.delete('book');
    }
    if (sharedSynaxKey) {
      setFocusSynaxKey(sharedSynaxKey);
      setCurrentView('feed');
      searchParams.delete('synax');
    }
    if (sharedTrackId) {
      setFocusTrackId(sharedTrackId);
      setCurrentView('radio');
      searchParams.delete('track');
    }
    if (sharedRadioLive) {
      setFocusRadioLive(true);
      setCurrentView('radio');
      searchParams.delete('radioLive');
    }
    if (sharedEventId) {
      setFocusEventId(sharedEventId);
      setCurrentView('calendar');
      searchParams.delete('event');
    }
    if (sharedListingId) {
      setFocusListingId(sharedListingId);
      setCurrentView('marketplace');
      searchParams.delete('listing');
    }
    if (readNotifId || sharedPostId || sharedLiveId || sharedBookId || sharedSynaxKey || sharedTrackId || sharedRadioLive || sharedEventId || sharedListingId) {
      const cleanUrl = window.location.pathname + (searchParams.toString() ? `?${searchParams.toString()}` : '') + window.location.hash;
      window.history.replaceState(null, '', cleanUrl);
    }
  }, []);

  // Persist the active tab and keep the ?user=<id> profile deep link in sync
  // with what's on screen: the param is present only while viewing another
  // user's profile, so a refresh reopens that same profile instead of
  // dropping back to the saved tab. Declared after the deep-link effect so
  // the initial ?user= restore is read before this clears anything.
  useEffect(() => {
    try {
      localStorage.setItem('orthodox_active_tab', currentView);
    } catch (e) {
      console.warn('LocalStorage active tab save error:', e);
    }

    try {
      const sp = new URLSearchParams(window.location.search);
      const viewedId = currentView === 'profile' ? ((viewedUserProfile as any)?.id || restoringUserId) : null;
      if (viewedId) {
        sp.set('user', String(viewedId));
        try { localStorage.setItem('orthodox_viewed_user_id', String(viewedId)); } catch {}
      } else {
        sp.delete('user');
        try { localStorage.removeItem('orthodox_viewed_user_id'); } catch {}
      }
      const qs = sp.toString();
      window.history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash);
    } catch {}

    // Update dynamic canonical link tag, title, and social meta
    updateSEOForView(currentView);
  }, [currentView, viewedUserProfile, restoringUserId]);

  // NEW: auto-refresh notifications so likes/comments from other users appear
  // without a manual page refresh. Polls the D1-backed /api/notifications
  // endpoint; loadNotifications merges into the cache and notifies listeners
  // via the 'orthodox:notifications_updated' event.
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;

    const refresh = () => {
      loadNotifications().catch((err) =>
        console.warn('[notifications] auto-refresh failed:', err)
      );
    };

    // One fetch shortly after the app becomes interactive
    const initial = setTimeout(refresh, 5000);

    // Then poll every 30s while the tab is visible
    timer = setInterval(() => {
      if (document.visibilityState === 'visible') refresh();
    }, 30000);

    // And refresh immediately when the user comes back to the tab
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);

    return () => {
      clearTimeout(initial);
      if (timer) clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, []);

  const handleOpenMessengerWithUser = (contactId?: string) => {
    setActiveMessengerContactId(contactId);
    try {
      if (contactId) localStorage.setItem('orthodox_active_contact_id', contactId);
    } catch (e) {}
    setCurrentView('messages');
  };

  const handleSelectUser = (userData: UserProfileData) => {
    setViewedUserProfile(userData);
    setCurrentView('profile');
  };

  const handleOpenChurch = (churchId: string) => {
    setSelectedChurchId(churchId);
    setCurrentView('churchProfile');
  };

  const handleNavigate = (view: string, postId?: string) => {
    // Deep link from a church-event notification: "church:<id>"
    if (typeof view === 'string' && view.startsWith('church:')) {
      const cid = view.slice('church:'.length).trim();
      if (cid) {
        handleOpenChurch(cid);
        return;
      }
    }
    if (view === 'profile') {
      setViewedUserProfile(null); // Clicking "Profile" in nav resets to logged-in user profile
    }
    // Keep the target post only when heading to the feed; anything else clears it.
    setFocusPostId(view === 'feed' && postId ? postId : null);
    // Push a history entry so the Android back button walks back through
    // visited tabs instead of closing the app.
    if (view !== currentView) {
      try {
        window.history.pushState({ view }, '', window.location.href);
      } catch (e) {}
    }
    setCurrentView(view);
  };

  // Android / browser back button (Hany, 2026-12-14: "close the app after
  // 2 clicks of the back button"). Back walks back through visited tabs;
  // on the feed, first press shows "press back again to exit", second
  // press within 2 seconds closes the app. Before this, back fell back
  // to the feed forever and the app could never be closed with back.
  useEffect(() => {
    // Guard entry so the first back press on the feed is caught here
    // instead of closing the app immediately.
    try { window.history.pushState({ view: currentViewRef.current }, '', window.location.href); } catch (e) {}
    const onPopState = (e: PopStateEvent) => {
      const view = (e.state as any)?.view;
      handleBack(view);
    };
    const handleBack = (view?: string) => {
      if (currentViewRef.current !== 'feed') {
        setViewedUserProfile(null);
        setFocusPostId(null);
        setCurrentView(view && typeof view === 'string' ? view : 'feed');
        return;
      }
      const now = Date.now();
      if (now - lastFeedBackRef.current < 2000) {
        // Second press: close the app.
        const capApp = (window as any).Capacitor?.Plugins?.App;
        if (capApp?.exitApp) { capApp.exitApp(); return; }
        try { window.history.go(-(window.history.length)); } catch (err) {}
        setTimeout(() => { try { window.close(); } catch (err) {} }, 50);
        return;
      }
      lastFeedBackRef.current = now;
      setShowExitToast(true);
      setTimeout(() => setShowExitToast(false), 2000);
      // Re-arm the guard so the second press is caught too.
      try { window.history.pushState({ view: 'feed' }, '', window.location.href); } catch (err) {}
    };
    window.addEventListener('popstate', onPopState);
    // Native app: hardware back fires Capacitor's backButton, not popstate
    // (Hany, 2026-12-17: back on main page did nothing in the app).
    let capListener: any = null;
    try {
      const capApp = (window as any).Capacitor?.Plugins?.App;
      if (capApp?.addListener) {
        capListener = capApp.addListener('backButton', () => handleBack());
      }
    } catch (e) {}
    return () => {
      window.removeEventListener('popstate', onPopState);
      try { capListener?.remove?.(); } catch (e) {}
    };
  }, []);

  // Consume the Settings -> admin tab deep link after the admin view mounts,
  // so later drawer taps open the default tab.
  useEffect(() => {
    if (currentView === 'admin' && adminInitialTab !== undefined) {
      const timer = setTimeout(() => setAdminInitialTab(undefined), 500);
      return () => clearTimeout(timer);
    }
  }, [currentView, adminInitialTab]);

  const renderView = () => {
    switch (currentView) {
      case 'feed':
        return (
          <FeedView
            onSelectUser={handleSelectUser}
            onOpenMessengerWithUser={handleOpenMessengerWithUser}
            onOpenCalendar={() => handleNavigate('calendar')}
            onOpenChurch={handleOpenChurch}
            onOpenLive={() => handleNavigate('live')}
            focusPostId={focusPostId}
            onFocusPostConsumed={() => setFocusPostId(null)}
            focusSynaxKey={focusSynaxKey}
            onFocusSynaxConsumed={() => setFocusSynaxKey(null)}
          />
        );
      case 'videos':
      case 'reels':
        return <VideosView onSelectUser={handleSelectUser} onOpenMessengerWithUser={handleOpenMessengerWithUser} />;
      case 'library':
        return <LibraryView focusBookId={focusBookId} onFocusBookConsumed={() => setFocusBookId(null)} />;
      case 'live':
        return (
          <LiveBroadcastView
            focusStreamId={focusStreamId}
            onFocusStreamConsumed={() => setFocusStreamId(null)}
          />
        );
      case 'myNetwork':
        return <GroupRoomsView onSelectUser={handleSelectUser} onOpenMessengerWithUser={handleOpenMessengerWithUser} />;
      case 'kids':
        return <KidsView />;
      case 'messages':
        return <MessengerView initialContactId={activeMessengerContactId} onSelectUser={handleSelectUser} />;
      case 'notifications':
        return (
          <NotificationsView
            onNavigate={handleNavigate}
            onSelectUser={handleSelectUser}
            onOpenMessengerWithUser={handleOpenMessengerWithUser}
          />
        );
      case 'profile':
        // While a ?user=<id> restore is in flight, show a loader — never the
        // signed-in user's own profile (viewedUser=null means "own profile").
        if (restoringUserId && !viewedUserProfile) {
          return <ViewLoadingFallback />;
        }
        return (
          <ProfileView
            onOpenEditProfile={() => setIsEditProfileOpen(true)}
            viewedUser={viewedUserProfile}
            onBack={() => setCurrentView('feed')}
            onOpenMessengerWithUser={handleOpenMessengerWithUser}
          />
        );
      case 'admin':
        return <AdminPanelView onSelectUser={handleSelectUser} initialTab={adminInitialTab} />;
      case 'calendar':
        return <CalendarView focusEventId={focusEventId} onFocusEventConsumed={() => setFocusEventId(null)} />;
      case 'churches':
        return <ChurchesView onOpenChurch={handleOpenChurch} />;
      case 'churchProfile':
        return selectedChurchId ? (
          <ChurchProfileView churchId={selectedChurchId} onBack={() => setCurrentView('churches')} />
        ) : (
          <ChurchesView onOpenChurch={handleOpenChurch} />
        );
      case 'marketplace':
        return <MarketplaceView focusListingId={focusListingId} onFocusListingConsumed={() => setFocusListingId(null)} />;
      case 'jobs':
        return <JobsView />;
      case 'settings':
        return (
          <SettingsView
            onNavigate={handleNavigate}
            onOpenAdminTab={(tab) => {
              setAdminInitialTab(tab);
              handleNavigate('admin');
            }}
          />
        );
      case 'radio':
        return <RadioView focusTrackId={focusTrackId} onFocusTrackConsumed={() => setFocusTrackId(null)} focusRadioLive={focusRadioLive} onFocusRadioLiveConsumed={() => setFocusRadioLive(false)} />;
      case 'study':
        return <StudyView />;
      case 'familyCases':
        return <FamilyCasesView />;
      case 'world':
        return <WorldView />;
      default:
        return <FeedView onSelectUser={handleSelectUser} />;
    }
  };

  return (
    <div className="min-h-screen bg-(--bg-page) dark:bg-[#0f0c09] text-(--tx-strong) dark:text-[#f5ebd9] font-sans selection:bg-(--ac-gold) selection:text-white transition-colors">
      {/* Top Navbar */}
      <Navbar
        onOpenInvite={() => setIsInviteOpen(true)}
        onOpenEditProfile={() => setIsEditProfileOpen(true)}
        onNavigate={handleNavigate}
        currentView={currentView}
        onSelectUser={handleSelectUser}
        onOpenChurch={handleOpenChurch}
      />

      {/* Notification enable prompt */}
      <NotificationPrompt />
      {showExitToast && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 z-[90] bg-black/85 text-white text-sm font-semibold px-5 py-2.5 rounded-full shadow-2xl pointer-events-none whitespace-nowrap">
          Press back again to exit · اضغط رجوع مرة تانية للخروج
        </div>
      )}

      {/* Main Container Layout */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
        {currentView === 'feed' ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Left Sidebar */}
            <div className="hidden lg:block lg:col-span-4 xl:col-span-3">
              <Suspense fallback={null}>
                <Sidebar
                  currentView={currentView}
                  onNavigate={handleNavigate}
                  onOpenInvite={() => setIsInviteOpen(true)}
                />
              </Suspense>
            </div>

            {/* Main Feed Column */}
            <div className="col-span-1 lg:col-span-8 xl:col-span-6 min-w-0">
              <ViewErrorBoundary key={currentView} viewName={currentView}>
                <Suspense fallback={<ViewLoadingFallback />}>{renderView()}</Suspense>
              </ViewErrorBoundary>
            </div>

            {/* Right Active Chats / Community Widgets Panel */}
            <div className="hidden xl:block xl:col-span-3">
              <Suspense fallback={null}>
                <ActiveChatsPanel
                  onOpenMessenger={handleOpenMessengerWithUser}
                  onSelectUser={handleSelectUser}
                />
              </Suspense>
            </div>
          </div>
        ) : (
          /* Dedicated View Layout */
          <div className="w-full min-h-[calc(100vh-8rem)]">
            <ViewErrorBoundary key={currentView} viewName={currentView}>
              <Suspense fallback={<ViewLoadingFallback />}>{renderView()}</Suspense>
            </ViewErrorBoundary>
          </div>
        )}
      </main>

      {/* Global Modals & Notifications */}
      <GlobalNotificationToast
        onNavigate={handleNavigate}
        onOpenMessengerWithUser={handleOpenMessengerWithUser}
      />
      <Suspense fallback={null}>
        <InviteModal isOpen={isInviteOpen} onClose={() => setIsInviteOpen(false)} />
        <EditProfileModal isOpen={isEditProfileOpen} onClose={() => setIsEditProfileOpen(false)} />
        <CandleModal isOpen={candleOpen} onClose={() => setCandleOpen(false)} mode={candleMode} />
        {showThemePicker && <ThemePickerModal onDone={() => setShowThemePicker(false)} />}
        <AuthModal />
      </Suspense>
    </div>
  );
}

function AppRoot() {
  const { user, loading } = useAuth();

  // Pull server-backed follows once per login so follows survive refresh
  // even on devices where localStorage writes fail.
  useEffect(() => {
    if (user?.id) void syncFollowsFromServer(user.id);
  }, [user?.id]);

  if (loading) {
    return (
      <div className="min-h-screen bg-(--bg-page) dark:bg-[#0f0c09] text-(--tx-strong) dark:text-[#f5ebd9] flex items-center justify-center p-4">
        <div className="flex flex-col items-center gap-3">
          <div className="w-12 h-12 rounded-2xl bg-(--ac-gold)/20 border border-(--ln-gold) flex items-center justify-center text-(--ac-gold-tx) animate-pulse">
            <span className="font-bold text-xl">☨</span>
          </div>
          <p className="font-serif font-bold text-sm tracking-wider uppercase text-(--ac-bronze-tx)">
            Loading OrthodoxConnect...
          </p>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <Suspense fallback={<ViewLoadingFallback />}>
        <LandingPage />
      </Suspense>
    );
  }

  return (
    <CallProvider>
      <GroupCallProvider>
        <AppContent />
        <Suspense fallback={null}>
          <GroupCallModal />
        </Suspense>
      </GroupCallProvider>
    </CallProvider>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <MediaProvider>
          <AppRoot />
        </MediaProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}
