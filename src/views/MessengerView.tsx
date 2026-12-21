import React, { useState, useEffect, useRef } from 'react';
import {
  MessageSquare,
  Send,
  Check,
  CheckCheck,
  Search,
  Phone,
  Video as VideoIcon,
  Image as ImageIcon,
  Mic,
  Paperclip,
  Film,
  X,
  Volume2,
  ThumbsUp,
  Smile,
  MoreHorizontal,
  Info,
  Plus,
  Bell,
  Palette,
  Heart,
  User,
  Shield,
  ChevronDown,
  ChevronRight,
  Sparkles,
  ArrowLeft,
  MessageCircle,
} from 'lucide-react';
import { messagesApi, profilesApi } from '../lib/api';
import { addNotification, markNotificationsAsReadByType } from '../utils/notifications';
import { Message, CallState } from '../types';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { useCall } from '../context/CallContext';
import { WebRTCCallModal } from '../components/WebRTCCallModal';
import { UserProfileData } from './ProfileView';
import { uploadMediaFile } from '../utils/storage';
import { TimeAgo } from '../components/TimeAgo';
import { ClergyBadge } from '../components/ClergyBadge';
import { formatTimeAgo, isRecentlyActive, presenceLabel } from '../utils/timeAgo';
import { renderLinkedMessageText } from '../utils/linkify';

interface ChatContact {
  id: string;
  name: string;
  full_name?: string;
  username?: string;
  parish: string;
  role?: string;
  avatar: string;
  isOnline?: boolean;
  last_seen?: string | null;
  lastMessage?: string;
  lastMessageTime?: string;
  unreadCount?: number;
}

const CONTACTS: ChatContact[] = [];

function isUUIDString(str?: string | null): boolean {
  if (!str) return false;
  const clean = str.trim().replace(/^auth-/, '');
  return /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(clean);
}

function getContactDisplayName(
  contact?: { full_name?: string; username?: string; name?: string; id?: string } | null
): string {
  if (!contact) return 'Parish Member';

  const fullName = contact.full_name?.trim();
  if (fullName && !isUUIDString(fullName)) return fullName;

  const username = contact.username?.trim();
  if (username && !isUUIDString(username)) return username;

  const name = contact.name?.trim();
  if (name && !isUUIDString(name) && !name.startsWith('auth-')) return name;

  return 'Parish Member';
}

function findContactInList(contacts: ChatContact[], searchId?: string): ChatContact | undefined {
  if (!searchId) return undefined;
  const normalized = searchId.toLowerCase().trim();

  return contacts.find(
    (c) =>
      c.id.toLowerCase() === normalized ||
      getContactDisplayName(c).toLowerCase() === normalized ||
      getContactDisplayName(c).toLowerCase().includes(normalized)
  );
}

const MESSENGER_THEMES = [
  { id: 'classic', name: 'Messenger Blue', gradient: 'bg-gradient-to-r from-blue-600 to-indigo-600', bubbleBg: 'bg-[#0084ff]' },
  { id: 'orthodox', name: 'Byzantine Gold', gradient: 'bg-gradient-to-r from-(--ac-gold) to-[#a8833c]', bubbleBg: 'bg-(--ac-bronze)' },
  { id: 'berry', name: 'Grape Violet', gradient: 'bg-gradient-to-r from-purple-600 to-pink-600', bubbleBg: 'bg-purple-600' },
  { id: 'emerald', name: 'Emerald Forest', gradient: 'bg-gradient-to-r from-emerald-600 to-teal-600', bubbleBg: 'bg-emerald-600' },
  { id: 'sunset', name: 'Coral Sunset', gradient: 'bg-gradient-to-r from-rose-500 to-amber-500', bubbleBg: 'bg-rose-500' },
];

const QUICK_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏', '🔥', '☦️'];

interface ExtendedMessage extends Message {
  reaction?: string;
}

interface MessengerViewProps {
  initialContactId?: string;
  onSelectUser?: (userData: UserProfileData) => void;
}

export const MessengerView: React.FC<MessengerViewProps> = ({ initialContactId, onSelectUser }) => {
  const { profile } = useAuth();
  const { t, language } = useTheme();
  const { initiateCall } = useCall();

  // Clear the message badge when the messages view is opened
  useEffect(() => {
    if (profile?.id) {
      markNotificationsAsReadByType('message', profile.id).catch(() => {});
    }
  }, [profile?.id]);

  // Per-account cache key: two accounts on one device must never share cached chats.
  const LOCAL_MESSAGES_KEY = `orthodox_local_messages_v2_${profile?.id || 'anon'}`;

  const loadLocalMessagesForContact = (contactId: string): ExtendedMessage[] => {
    try {
      const raw = localStorage.getItem(LOCAL_MESSAGES_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed[contactId] && Array.isArray(parsed[contactId]) && parsed[contactId].length > 0) {
          return parsed[contactId];
        }
      }
    } catch (e) {
      console.warn('Local messages read error:', e);
    }
    return [];
  };

  const saveLocalMessagesForContact = (contactId: string, msgs: ExtendedMessage[]) => {
    try {
      const raw = localStorage.getItem(LOCAL_MESSAGES_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      parsed[contactId] = msgs;
      localStorage.setItem(LOCAL_MESSAGES_KEY, JSON.stringify(parsed));
    } catch (e) {
      console.warn('Local messages write error:', e);
    }
  };

  const [contactsList, setContactsList] = useState<ChatContact[]>(() => {
    try {
      const raw = localStorage.getItem('oc_messenger_contacts_v1');
      if (raw) { const parsed = JSON.parse(raw); if (Array.isArray(parsed)) return parsed; }
    } catch (e) { /* ignore */ }
    return CONTACTS;
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTheme, setActiveTheme] = useState(() => {
    try {
      const savedThemeName = localStorage.getItem('orthodox_messenger_theme');
      if (savedThemeName) {
        const match = MESSENGER_THEMES.find((t) => t.name === savedThemeName);
        if (match) return match;
      }
    } catch (e) {
      console.warn('Theme read error:', e);
    }
    return MESSENGER_THEMES[0];
  });
  const [showRightSidebar, setShowRightSidebar] = useState(true);
  const [activeEmoji, setActiveEmoji] = useState('👍');
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [isMobileChatOpen, setIsMobileChatOpen] = useState<boolean>(() => {
    // Only auto-open when explicitly passed (e.g. from notification tap).
    // Do NOT restore from localStorage on refresh - user expects the chats list.
    return !!initialContactId;
  });

  const [activeContact, setActiveContact] = useState<ChatContact | null>(() => {
    // Only auto-select when explicitly passed via prop. Refresh shows the chats list.
    const savedContactId = initialContactId;
    if (savedContactId) {
      return {
        id: savedContactId,
        name: 'Parish Member',
        parish: 'Orthodox Fellowship',
        avatar: 'https://orthodoxconnect.live/launchericon-512x512.png',
        isOnline: true,
      };
    }
    return null;
  });

  // Removed: do not auto-restore last chat from localStorage on refresh.

  useEffect(() => {
    async function loadRealContacts() {
      try {
        // Fetch profiles + messages in parallel (was sequential: the chat
        // list waited for both round trips one after another).
        const activePartnerIds = new Set<string>();
        const lastMessageTime = new Map<string, number>();
        const myCleanId = profile?.id ? profile.id.replace(/^auth-/, '') : '';
        const [profilesData, msgsData] = await Promise.all([
          profilesApi.getAll(undefined, profile?.id),
          profile?.id ? messagesApi.getConversation(myCleanId).catch(() => []) : Promise.resolve([]),
        ]);
        if (profile?.id) {

          if (msgsData && Array.isArray(msgsData)) {
            msgsData.forEach((m: any) => {
              const partnerId = m.sender_id === myCleanId ? m.receiver_id : m.sender_id;
              if (partnerId && partnerId !== myCleanId) {
                activePartnerIds.add(partnerId);
                const ts = new Date(m.created_at).getTime() || 0;
                const prev = lastMessageTime.get(partnerId) || 0;
                if (ts > prev) lastMessageTime.set(partnerId, ts);
              }
            });
          }
        }

        if (profilesData && profilesData.length > 0) {
          const mapped: ChatContact[] = profilesData.map((p) => {
            const displayName = getContactDisplayName(p);
            const lastSeen = (p as any).last_seen || null;
            return {
              id: p.id,
              name: displayName,
              full_name: p.full_name || undefined,
              parish: p.parish || 'Orthodox Church',
              role: (p as any).role || undefined,
              avatar: p.avatar_url || 'https://orthodoxconnect.live/launchericon-512x512.png',
              isOnline: isRecentlyActive(lastSeen),
              last_seen: lastSeen,
              lastMessage: activePartnerIds.has(p.id) ? 'Active conversation' : 'Tap to chat',
            };
          });

          // Sort contacts so the most recently messaged partners come first,
          // then everyone else alphabetically
          mapped.sort((a, b) => {
            const aTime = lastMessageTime.get(a.id) || 0;
            const bTime = lastMessageTime.get(b.id) || 0;
            if (aTime !== bTime) return bTime - aTime;
            const aHas = activePartnerIds.has(a.id) ? 1 : 0;
            const bHas = activePartnerIds.has(b.id) ? 1 : 0;
            if (aHas !== bHas) return bHas - aHas;
            return (a.name || '').localeCompare(b.name || '');
          });

          setContactsList(mapped);
          try { localStorage.setItem('oc_messenger_contacts_v1', JSON.stringify(mapped.slice(0, 400))); } catch (e) { /* ignore */ }

          if (mapped.length > 0) {
            setActiveContact((curr) => {
              // Never auto-open the first contact — if there's no saved contact,
              // leave it null so the user sees the contact list (not Load Test 0001)
              if (!curr) return null;
              const found = mapped.find((m) => m.id === curr.id);
              if (found) return found;
              return {
                ...curr,
                name: getContactDisplayName(curr),
              };
            });
          }
        }
      } catch (err) {
        console.warn('Error loading real contacts in Messenger:', err);
      }
    }
    loadRealContacts();
  }, [profile?.id]);

  // Fetch individual profile details when activeContact has a raw UUID or default name
  useEffect(() => {
    if (!activeContact?.id) return;

    if (
      !activeContact.full_name &&
      !activeContact.username &&
      (isUUIDString(activeContact.name) || activeContact.name === 'Parish Member' || activeContact.name.startsWith('auth-'))
    ) {
      async function fetchSingleProfile() {
        try {
          const cleanId = activeContact!.id.replace(/^auth-/, '');
          const data = await profilesApi.getById(cleanId);

          if (data) {
            const realName = getContactDisplayName(data);
            setActiveContact((prev) =>
              prev && prev.id === activeContact!.id
                ? {
                    ...prev,
                    name: realName,
                    full_name: data.full_name || undefined,
                    parish: data.parish || prev.parish,
                    role: (data as any).role || prev.role,
                    avatar: data.avatar_url || prev.avatar,
                  }
                : prev
            );

            setContactsList((prevList) =>
              prevList.map((c) =>
                c.id === activeContact!.id
                  ? {
                      ...c,
                      name: realName,
                      full_name: data.full_name || undefined,
                      parish: data.parish || c.parish,
                      role: (data as any).role || c.role,
                      avatar: data.avatar_url || c.avatar,
                    }
                  : c
              )
            );
          } else {
            setActiveContact((prev) => (prev ? { ...prev, name: getContactDisplayName(prev) } : null));
          }
        } catch (err) {
          console.warn('Profile fetch error for active contact:', err);
        }
      }
      fetchSingleProfile();
    }
  }, [activeContact?.id, activeContact?.name]);

  useEffect(() => {
    if (!initialContactId) return;

    setIsMobileChatOpen(true);

    setContactsList((prev) => {
      const match = findContactInList(prev, initialContactId);
      if (match) {
        setActiveContact(match);
        return prev;
      }

      const newContact: ChatContact = {
        id: initialContactId,
        name: 'Parish Member',
        parish: 'Orthodox Fellowship',
        avatar: 'https://orthodoxconnect.live/launchericon-512x512.png',
        isOnline: true,
        lastMessage: 'Started a new conversation',
        lastMessageTime: 'Just now',
      };

      setActiveContact(newContact);
      const filtered = prev.filter((c) => c.id !== initialContactId);
      return [newContact, ...filtered];
    });
  }, [initialContactId]);

  const handleSelectContact = (contact: ChatContact) => {
    setActiveContact(contact);
    setIsMobileChatOpen(true);
    try {
      localStorage.setItem(`orthodox_active_contact_id_${profile?.id || 'anon'}`, contact.id);
    } catch (e) {
      console.warn('Active contact save error:', e);
    }
  };

  const handleBackToList = () => {
    setIsMobileChatOpen(false);
  };

  const [messages, setMessages] = useState<ExtendedMessage[]>(() =>
    activeContact ? loadLocalMessagesForContact(activeContact.id) : []
  );
  const [isMessagesLoading, setIsMessagesLoading] = useState<boolean>(true);

  const [inputContent, setInputContent] = useState(() => {
    try {
      return activeContact ? localStorage.getItem(`orthodox_messenger_draft_${profile?.id || 'anon'}_${activeContact.id}`) || '' : '';
    } catch (e) {
      return '';
    }
  });

  useEffect(() => {
    if (!activeContact) return;
    try {
      const draft = localStorage.getItem(`orthodox_messenger_draft_${profile?.id || 'anon'}_${activeContact.id}`) || '';
      setInputContent(draft);
    } catch (e) {
      setInputContent('');
    }
  }, [activeContact?.id]);

  const handleInputChange = (val: string) => {
    setInputContent(val);
    if (!activeContact) return;
    try {
      localStorage.setItem(`orthodox_messenger_draft_${profile?.id || 'anon'}_${activeContact.id}`, val);
    } catch (e) {
      console.warn('Draft error:', e);
    }
  };

  const [imageAttachment, setImageAttachment] = useState<string>('');
  const [videoAttachment, setVideoAttachment] = useState<string>('');
  const [hoveredMsgId, setHoveredMsgId] = useState<string | null>(null);

  // Audio Voice Note Recording
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<any>(null);

  // WebRTC Call state
  const [activeCall, setActiveCall] = useState<CallState | null>(null);

  const imageInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (activeContact) {
      fetchMessages();
    } else {
      setMessages([]);
      setIsMessagesLoading(false);
    }
  }, [activeContact?.id]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // Real-time synchronization using BroadcastChannel and storage events
  useEffect(() => {
    if (!activeContact) return;

    let msgBroadcast: BroadcastChannel | null = null;
    try {
      msgBroadcast = new BroadcastChannel('orthodox_messenger_channel');
      msgBroadcast.onmessage = (event) => {
        if (event.data?.type === 'NEW_MESSAGE' && event.data?.message) {
          const newM = event.data.message as ExtendedMessage;
          if (newM.sender_id === activeContact.id || newM.receiver_id === activeContact.id) {
            setMessages((prev) => {
              if (prev.some((m) => m.id === newM.id)) return prev;
              const updated = [...prev, newM];
              saveLocalMessagesForContact(activeContact.id, updated);
              return updated;
            });
          }
        }
      };
    } catch (e) {
      console.warn('BroadcastChannel error:', e);
    }

    const handleStorageChange = (e: StorageEvent) => {
      if (e.key === LOCAL_MESSAGES_KEY) {
        setMessages(loadLocalMessagesForContact(activeContact.id));
      }
    };
    window.addEventListener('storage', handleStorageChange);

    return () => {
      msgBroadcast?.close();
      window.removeEventListener('storage', handleStorageChange);
    };
  }, [activeContact?.id]);

  const fetchMessages = async (silent = false) => {
    if (!activeContact) return;
    if (!silent) {
      setIsMessagesLoading(true);
      const localMsgs = loadLocalMessagesForContact(activeContact.id);
      setMessages(localMsgs);
    }

    const cleanContactId = activeContact.id.replace(/^auth-/, '');
    const myCleanId = (profile?.id || '').replace(/^auth-/, '');

    try {
      const data = myCleanId
        ? await messagesApi.getChat(myCleanId, cleanContactId)
        : await messagesApi.getConversation(cleanContactId);

      if (data && data.length > 0) {
        // Merge Cloudflare D1 messages with local messages
        const localMsgs = loadLocalMessagesForContact(activeContact.id);
        const msgMap = new Map<string, ExtendedMessage>();
        localMsgs.forEach((m) => msgMap.set(m.id, m));
        data.forEach((m: any) => {
          const serverMsg = m as ExtendedMessage;
          // Defensive dedupe: if a local optimistic message ('msg-' id) matches
          // this server message by sender + content + time, drop the local copy
          // so the same message never appears twice.
          for (const [localId, localMsg] of msgMap) {
            if (
              localId.startsWith('msg-') &&
              localMsg.sender_id === serverMsg.sender_id &&
              (localMsg.content || '').trim() === (serverMsg.content || '').trim() &&
              Math.abs(
                new Date(localMsg.created_at).getTime() - new Date(serverMsg.created_at).getTime()
              ) < 120000
            ) {
              msgMap.delete(localId);
              break;
            }
          }
          msgMap.set(serverMsg.id, serverMsg);
        });

        // Mark the partner's messages as read on the server (real read receipts).
        // The sender will see "Seen" on their next poll.
        if (myCleanId && cleanContactId) {
          messagesApi.markAsRead(myCleanId, cleanContactId);
        }

        const merged = Array.from(msgMap.values()).sort(
          (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
        );

        setMessages(merged);
        saveLocalMessagesForContact(activeContact.id, merged);
      }
    } catch (err) {
      console.warn('Messages load notice:', err);
    } finally {
      if (!silent) setIsMessagesLoading(false);
    }
  };

  // Poll for new messages while a chat is open so incoming messages appear live
  useEffect(() => {
    if (!activeContact) return;
    const poll = setInterval(() => {
      fetchMessages(true);
    }, 8000);
    return () => clearInterval(poll);
  }, [activeContact?.id]);

  const handleSendMessage = async (customContent?: string, e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!activeContact) return;
    const sendText = customContent !== undefined ? customContent : inputContent;
    if (!sendText.trim() && !imageAttachment && !videoAttachment) return;

    const newMsg: ExtendedMessage = {
      id: 'msg-' + Date.now(),
      sender_id: profile?.id || 'me',
      receiver_id: activeContact.id,
      content: sendText.trim(),
      image_url: imageAttachment || undefined,
      video_url: videoAttachment || undefined,
      created_at: new Date().toISOString(),
    };

    setMessages((prev) => {
      const updated = [...prev, newMsg];
      saveLocalMessagesForContact(activeContact.id, updated);
      return updated;
    });

    if (customContent === undefined) {
      setInputContent('');
      try {
        localStorage.removeItem(`orthodox_messenger_draft_${profile?.id || 'anon'}_${activeContact.id}`);
      } catch (err) {
        console.warn('Draft clear error:', err);
      }
    }
    setImageAttachment('');
    setVideoAttachment('');
    setShowEmojiPicker(false);

    // Broadcast message to other tabs
    try {
      const msgBroadcast = new BroadcastChannel('orthodox_messenger_channel');
      msgBroadcast.postMessage({ type: 'NEW_MESSAGE', message: newMsg });
      msgBroadcast.close();
    } catch (e) {
      console.warn('Broadcast notice:', e);
    }

    // Update last message in contacts list snippet and move to top
    setContactsList((prev) => {
      const updated = prev.map((c) =>
        c.id === activeContact.id
          ? {
              ...c,
              lastMessage: sendText.trim() || 'Sent attachment',
              lastMessageTime: 'Just now',
            }
          : c
      );
      // Most recently messaged goes to the top
      updated.sort((a, b) => {
        if (a.id === activeContact.id) return -1;
        if (b.id === activeContact.id) return 1;
        return 0;
      });
      return updated;
    });

    const cleanSenderId = (profile?.id || '').replace(/^auth-/, '');
    const cleanReceiverId = activeContact.id.replace(/^auth-/, '');

    try {
      const serverMsg = await messagesApi.send({
        sender_id: cleanSenderId || 'me',
        receiver_id: cleanReceiverId,
        content: newMsg.content,
        image_url: newMsg.image_url,
        video_url: newMsg.video_url,
      });
      // Replace the optimistic message (local 'msg-' id) with the server's
      // version (real id) so the poll merge doesn't show it twice.
      if (serverMsg && serverMsg.id) {
        setMessages((prev) => {
          const updated = prev.map((m) =>
            m.id === newMsg.id ? ({ ...m, ...serverMsg } as ExtendedMessage) : m
          );
          saveLocalMessagesForContact(activeContact.id, updated);
          return updated;
        });
      }
    } catch (err) {
      console.warn('Message send error:', err);
    }

    // Trigger notification for recipient
    if (activeContact.id && profile?.id && activeContact.id !== profile.id) {
      addNotification(
        {
          userId: activeContact.id,
          type: 'message',
          title: `Message from ${profile?.full_name || 'Parishioner'}`,
          body: sendText.trim() || 'Sent an attachment',
          senderName: profile?.full_name || 'Parishioner',
          senderAvatar: profile?.avatar_url,
          senderId: profile?.id,
          link: 'messages',
        },
        profile.id
      );
    }
  };

  const handleToggleReaction = (msgId: string, emoji: string) => {
    setMessages((prev) => {
      const updated = prev.map((m) =>
        m.id === msgId ? { ...m, reaction: m.reaction === emoji ? undefined : emoji } : m
      );
      saveLocalMessagesForContact(activeContact.id, updated);
      return updated;
    });
  };

  const handleImageSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const url = await uploadMediaFile(file, 'chat-media');
      setImageAttachment(url);
    }
    e.target.value = '';
  };

  const handleVideoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const url = await uploadMediaFile(file, 'chat-media');
      setVideoAttachment(url);
    }
    e.target.value = '';
  };

  // Voice Note Recording handlers
  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mediaRecorder = new MediaRecorder(stream);
      mediaRecorderRef.current = mediaRecorder;
      audioChunksRef.current = [];

      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      mediaRecorder.onstop = () => {
        const audioBlob = new Blob(audioChunksRef.current, { type: 'audio/webm' });
        const reader = new FileReader();
        reader.onloadend = () => {
          if (typeof reader.result === 'string') {
            sendAudioMessage(reader.result, recordingSeconds);
          }
        };
        reader.readAsDataURL(audioBlob);

        stream.getTracks().forEach((track) => track.stop());
      };

      mediaRecorder.start();
      setIsRecording(true);
      setRecordingSeconds(0);

      recordingTimerRef.current = setInterval(() => {
        setRecordingSeconds((prev) => prev + 1);
      }, 1000);
    } catch (err) {
      alert('Microphone permission required for audio voice notes.');
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && isRecording) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
      if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
    }
  };

  const sendAudioMessage = (audioUrl: string, duration: number) => {
    const newMsg: ExtendedMessage = {
      id: 'msg-audio-' + Date.now(),
      sender_id: profile?.id || 'me',
      receiver_id: activeContact.id,
      content: '🎙️ Voice Note (' + duration + 's)',
      audio_url: audioUrl,
      audio_duration: duration,
      created_at: new Date().toISOString(),
    };

    setMessages((prev) => [...prev, newMsg]);
  };

  const handleStartCall = (type: 'audio' | 'video') => {
    if (!activeContact) return;
    initiateCall(
      {
        id: activeContact.id,
        name: activeContact.name,
        avatar: activeContact.avatar,
        parish: activeContact.parish,
      },
      type
    );
  };

  const activeContactsStories = contactsList.filter((c) => c.isOnline);

  return (
    <div className="bg-white dark:bg-[#18191a] text-gray-900 dark:text-gray-100 rounded-2xl md:rounded-3xl shadow-2xl border border-gray-200 dark:border-zinc-800 overflow-hidden flex flex-col md:flex-row h-[calc(100vh-6rem)] md:h-[700px] font-sans transition-colors">
      {/* Hidden File Picker Inputs */}
      <input ref={imageInputRef} type="file" accept="image/*" onChange={handleImageSelect} className="hidden" />
      <input ref={videoInputRef} type="file" accept="video/*" onChange={handleVideoSelect} className="hidden" />

      {/* 1. LEFT SIDEBAR - MESSENGER CHATS LIST (VIEW A ON MOBILE) */}
      <div
        className={`w-full md:w-80 lg:w-84 border-b md:border-b-0 md:border-r border-gray-200 dark:border-zinc-800 flex-col bg-white dark:bg-[#18191a] shrink-0 h-full ${
          isMobileChatOpen ? 'hidden md:flex' : 'flex'
        }`}
      >
        {/* Left Header */}
        <div className="p-4 pb-2 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="relative">
              <img
                src={
                  profile?.avatar_url ||
                  'https://orthodoxconnect.live/launchericon-512x512.png'
                }
                alt={profile?.full_name || 'User'}
                className="w-10 h-10 rounded-full object-cover border border-gray-200 dark:border-zinc-700 cursor-pointer hover:opacity-90"
              />
              <span className="absolute bottom-0 right-0 w-3 h-3 bg-emerald-500 rounded-full border-2 border-white dark:border-[#18191a]" />
            </div>
            <h2 className="text-2xl font-bold tracking-tight text-gray-900 dark:text-white">Chats</h2>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              className="p-2 rounded-full bg-gray-100 dark:bg-zinc-800 hover:bg-gray-200 dark:hover:bg-zinc-700 transition-colors cursor-pointer text-gray-700 dark:text-gray-200"
              title="New Message"
            >
              <Sparkles className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Messenger Search Input */}
        <div className="px-4 py-2">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              placeholder="Search Messenger"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-4 py-2 text-sm rounded-full bg-gray-100 dark:bg-zinc-800 text-gray-900 dark:text-gray-100 placeholder-gray-500 dark:placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500/50 transition-all"
            />
          </div>
        </div>

        {/* Active Stories Carousel (Active Now Row) */}
        <div className="px-4 py-2 overflow-x-auto no-scrollbar flex items-center gap-3 border-b border-gray-100 dark:border-zinc-800/60 pb-3">
          {/* Your Story */}
          <div className="flex flex-col items-center gap-1 shrink-0 cursor-pointer group">
            <div className="relative p-0.5 rounded-full border-2 border-dashed border-gray-300 dark:border-zinc-700 group-hover:border-blue-500 transition-colors">
              <img
                src={
                  profile?.avatar_url ||
                  'https://orthodoxconnect.live/launchericon-512x512.png'
                }
                alt="Your Story"
                className="w-11 h-11 rounded-full object-cover"
              />
              <div className="absolute -bottom-1 -right-1 bg-blue-600 text-white rounded-full p-0.5 border-2 border-white dark:border-[#18191a]">
                <Plus className="w-3 h-3" />
              </div>
            </div>
            <span className="text-[11px] text-gray-600 dark:text-gray-400 font-medium truncate w-14 text-center">
              Your note
            </span>
          </div>

          {/* Active Contacts */}
          {activeContactsStories.map((contact) => (
            <div
              key={`story-${contact.id}`}
              onClick={() => handleSelectContact(contact)}
              className="flex flex-col items-center gap-1 shrink-0 cursor-pointer group"
            >
              <div className="relative p-0.5 rounded-full ring-2 ring-blue-500 ring-offset-2 ring-offset-white dark:ring-offset-[#18191a] transition-all group-hover:scale-105">
                <img src={contact.avatar} alt={contact.name} className="w-11 h-11 rounded-full object-cover" />
                <span className="absolute bottom-0 right-0 w-3.5 h-3.5 bg-emerald-500 rounded-full border-2 border-white dark:border-[#18191a]" />
              </div>
              <span className="text-[11px] text-gray-700 dark:text-gray-300 font-medium truncate w-14 text-center">
                {contact.name.split(' ')[0]}
              </span>
            </div>
          ))}
        </div>

        {/* Contacts List */}
        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {contactsList
            .filter(
              (c) =>
                c.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
                (c.full_name && c.full_name.toLowerCase().includes(searchQuery.toLowerCase())) ||
                (c.username && c.username.toLowerCase().includes(searchQuery.toLowerCase())) ||
                c.parish.toLowerCase().includes(searchQuery.toLowerCase())
            )
            .slice(0, searchQuery ? 400 : 60)
            .map((contact, idx) => {
              const isActive = activeContact ? contact.id === activeContact.id : false;

              return (
                <button
                  key={`${contact.id}-${idx}`}
                  onClick={() => handleSelectContact(contact)}
                  className={`w-full flex items-center gap-3 p-2.5 rounded-2xl text-left transition-all cursor-pointer ${
                    isActive
                      ? 'bg-blue-50 dark:bg-zinc-800/80 font-semibold'
                      : 'hover:bg-gray-100 dark:hover:bg-zinc-800/50'
                  }`}
                >
                  <div className="relative shrink-0">
                    <img
                      src={contact.avatar}
                      alt={contact.name}
                      loading="lazy"
                      className="w-12 h-12 rounded-full object-cover"
                    />
                    {contact.isOnline && (
                      <span className="absolute bottom-0 right-0 w-3.5 h-3.5 bg-emerald-500 rounded-full border-2 border-white dark:border-[#18191a]" />
                    )}
                  </div>

                  <div className="overflow-hidden min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <p
                          className={`text-sm font-semibold truncate ${
                            isActive ? 'text-blue-600 dark:text-blue-400' : 'text-gray-900 dark:text-white'
                          }`}
                        >
                          {contact.name}
                        </p>
                        <ClergyBadge role={contact.role} />
                      </div>
                      {contact.lastMessageTime && (
                        <TimeAgo
                          date={contact.lastMessageTime}
                          className="text-[10px] text-gray-400 dark:text-gray-500 shrink-0 font-medium uppercase"
                        />
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-1 mt-0.5">
                      <p className="text-xs text-gray-500 dark:text-gray-400 truncate">
                        {contact.lastMessage || contact.parish}
                      </p>
                      {contact.unreadCount ? (
                        <span className="w-2 h-2 rounded-full bg-blue-600 shrink-0" />
                      ) : null}
                    </div>
                  </div>
                </button>
              );
            })}
        </div>
      </div>

      {/* 2. MAIN CHAT AREA (VIEW B ON MOBILE) */}
      <div
        className={`flex-1 flex-col bg-white dark:bg-[#18191a] relative overflow-hidden h-full ${
          isMobileChatOpen ? 'flex' : 'hidden md:flex'
        }`}
      >
        {!activeContact ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center bg-white dark:bg-[#18191a]">
            <div className="w-16 h-16 rounded-full bg-blue-100 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 flex items-center justify-center mb-4 shadow-sm">
              <MessageCircle className="w-8 h-8" />
            </div>
            <h3 className="text-lg font-bold text-gray-900 dark:text-white mb-1">
              Select a conversation
            </h3>
            <p className="text-sm text-gray-500 dark:text-gray-400 max-w-sm">
              Choose a parishioner or priest from your contacts list on the left to start messaging.
            </p>
          </div>
        ) : (
          <>
            {/* Messenger Chat Header */}
            <div className="px-3 md:px-4 py-3 border-b border-gray-200 dark:border-zinc-800 flex items-center justify-between bg-white/90 dark:bg-[#18191a]/90 backdrop-blur-md z-10">
              <div className="flex items-center gap-2 md:gap-3 min-w-0">
                {/* Mobile Back Button */}
                <button
                  onClick={handleBackToList}
                  className="md:hidden p-2 -ml-1 rounded-full text-blue-600 dark:text-blue-400 hover:bg-gray-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer shrink-0 flex items-center justify-center"
                  title="Back to Conversations"
                  aria-label="Back to conversations"
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>

                <div
                  className="flex items-center gap-2.5 cursor-pointer group min-w-0"
                  onClick={() =>
                    onSelectUser?.({
                      id: activeContact.id,
                      name: activeContact.name,
                      avatar: activeContact.avatar,
                      parish: activeContact.parish,
                    })
                  }
                >
            <div className="relative">
              <img
                src={activeContact.avatar}
                alt={activeContact.name}
                className="w-10 h-10 rounded-full object-cover group-hover:opacity-90 transition-opacity"
              />
              {isRecentlyActive(activeContact.last_seen) && (
                <span className="absolute bottom-0 right-0 w-3 h-3 bg-emerald-500 rounded-full border-2 border-white dark:border-[#18191a]" />
              )}
            </div>

            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="font-bold text-sm text-gray-900 dark:text-white truncate group-hover:underline">
                  {activeContact.name}
                </h3>
                <ClergyBadge role={activeContact.role} />
              </div>
              <p className="text-[11px] text-gray-500 dark:text-gray-400 truncate flex items-center gap-1">
                {(() => {
                  const online = isRecentlyActive(activeContact.last_seen);
                  return (
                    <span className={online ? 'text-emerald-500 font-medium' : ''}>
                      {presenceLabel(activeContact.last_seen, language)}
                    </span>
                  );
                })()}
                <span>•</span>
                <span>{activeContact.parish}</span>
              </p>
            </div>
          </div>
        </div>

          {/* WebRTC Audio & Video Calling Header Actions */}
          <div className="flex items-center gap-1">
            <button
              onClick={() => handleStartCall('audio')}
              className="p-2.5 rounded-full hover:bg-gray-100 dark:hover:bg-zinc-800 text-blue-600 dark:text-blue-400 transition-colors cursor-pointer"
              title="Start Voice Call"
            >
              <Phone className="w-5 h-5" />
            </button>

            <button
              onClick={() => handleStartCall('video')}
              className="p-2.5 rounded-full hover:bg-gray-100 dark:hover:bg-zinc-800 text-blue-600 dark:text-blue-400 transition-colors cursor-pointer"
              title="Start Video Call"
            >
              <VideoIcon className="w-5 h-5" />
            </button>

            <button
              onClick={() => setShowRightSidebar((prev) => !prev)}
              className={`p-2.5 rounded-full transition-colors cursor-pointer ${
                showRightSidebar
                  ? 'bg-blue-100 dark:bg-blue-900/40 text-blue-600 dark:text-blue-400'
                  : 'hover:bg-gray-100 dark:hover:bg-zinc-800 text-blue-600 dark:text-blue-400'
              }`}
              title="Conversation Information"
            >
              <Info className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Message Log Thread */}
        <div className="flex-1 p-4 overflow-y-auto space-y-3 bg-white dark:bg-[#18191a]">
          {/* Header Contact Intro */}
          <div className="flex flex-col items-center justify-center my-6 text-center">
            <img
              src={activeContact.avatar}
              alt={activeContact.name}
              className="w-20 h-20 rounded-full object-cover shadow-md mb-2"
            />
            <div className="flex items-center justify-center gap-2">
              <h4 className="font-bold text-lg text-gray-900 dark:text-white">{activeContact.name}</h4>
              <ClergyBadge role={activeContact.role} />
            </div>
            <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">{activeContact.parish}</p>
            <p className="text-[11px] text-gray-400 dark:text-gray-500">
              You're connected on Messenger • OrthodoxConnect
            </p>
          </div>

          {messages.map((msg, index) => {
            const isMe = msg.sender_id === (profile?.id || 'me');
            const isHovered = hoveredMsgId === msg.id;
            // Call log messages (missed/ended calls) render as centered system bubbles
            const isCallLog = typeof msg.content === 'string' && msg.content.startsWith('\uD83D\uDCDE');

            if (isCallLog) {
              return (
                <div key={msg.id} className="flex justify-center my-1">
                  <div className="px-4 py-1.5 rounded-full bg-(--bg-soft) dark:bg-[#282019] border border-(--ln-gold)/40 text-(--tx-soft) dark:text-[#f5ebd9] text-[11px] font-serif flex items-center gap-1.5">
                    <span>{msg.content}</span>
                    <TimeAgo date={msg.created_at} className="text-[10px] text-gray-400 dark:text-gray-500" />
                  </div>
                </div>
              );
            }

            return (
              <div
                key={msg.id}
                onMouseEnter={() => setHoveredMsgId(msg.id)}
                onMouseLeave={() => setHoveredMsgId(null)}
                className={`flex items-end gap-2 group ${isMe ? 'justify-end' : 'justify-start'}`}
              >
                {/* Receiver Avatar on left */}
                {!isMe && (
                  <img
                    src={activeContact.avatar}
                    alt={activeContact.name}
                    className="w-7 h-7 rounded-full object-cover shrink-0 mb-1"
                  />
                )}

                {/* Reaction Quick Picker on Hover */}
                {isHovered && isMe && (
                  <div className="flex items-center gap-0.5 bg-white dark:bg-zinc-800 border border-gray-200 dark:border-zinc-700 shadow-lg rounded-full px-2 py-0.5 animate-fadeIn">
                    {QUICK_EMOJIS.slice(0, 5).map((emoji) => (
                      <button
                        key={emoji}
                        onClick={() => handleToggleReaction(msg.id, emoji)}
                        className="hover:scale-125 transition-transform text-xs p-1 cursor-pointer"
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                )}

                <div className={`relative max-w-xs sm:max-w-md flex flex-col ${isMe ? 'items-end' : 'items-start'}`}>
                  {/* Message Bubble */}
                  <div
                    className={`px-4 py-2.5 rounded-2xl text-sm leading-relaxed shadow-xs relative ${
                      isMe
                        ? `${activeTheme.bubbleBg} text-white rounded-br-xs`
                        : 'bg-[#e4e6eb] dark:bg-[#3a3b3c] text-gray-900 dark:text-gray-100 rounded-bl-xs'
                    }`}
                  >
                    {msg.content && (
                      <p className="whitespace-pre-wrap">
                        {renderLinkedMessageText(
                          msg.content,
                          isMe ? 'text-white underline break-all' : undefined
                        )}
                      </p>
                    )}

                    {/* Image Attachment */}
                    {msg.image_url && (
                      <img
                        src={msg.image_url}
                        alt="Attachment"
                        className="mt-2 rounded-xl max-h-60 object-cover border border-black/10"
                      />
                    )}

                    {/* Video Attachment */}
                    {msg.video_url && (
                      <video
                        data-media-id={`msg-video-${msg.id}`}
                        src={msg.video_url}
                        controls
                        playsInline
                        autoPlay={false}
                        preload="none"
                        muted={true}
                        onPointerDown={(e) => {
                          e.currentTarget.dataset.userInitiated = 'true';
                        }}
                        className="mt-2 rounded-xl max-h-60 w-full object-contain bg-black"
                      />
                    )}

                    {/* Audio Voice Note Player */}
                    {msg.audio_url && (
                      <div className="mt-2 p-2 rounded-xl bg-black/10 dark:bg-black/30 flex items-center gap-2">
                        <Volume2 className="w-4 h-4 shrink-0 text-current" />
                        <audio
                          data-media-id={`msg-audio-${msg.id}`}
                          src={msg.audio_url}
                          controls
                          autoPlay={false}
                          preload="none"
                          onPointerDown={(e) => {
                            e.currentTarget.dataset.userInitiated = 'true';
                          }}
                          className="w-full h-8"
                        />
                      </div>
                    )}

                    {/* Displayed Emoji Reaction Badge */}
                    {msg.reaction && (
                      <span className="absolute -bottom-2.5 right-1 bg-white dark:bg-zinc-800 text-xs px-1.5 py-0.5 rounded-full border border-gray-200 dark:border-zinc-700 shadow-sm">
                        {msg.reaction}
                      </span>
                    )}
                  </div>

                  {/* Timestamp & Seen Indicator */}
                  <div className="flex items-center gap-1 mt-1 px-1">
                    <TimeAgo date={msg.created_at} className="text-[10px] text-gray-400 dark:text-gray-500 font-medium" />
                    {isMe && index === messages.length - 1 && (
                      <span className="text-[10px] text-blue-500 font-medium">
                        · {(msg as any).is_read ? 'Seen' : 'Sent'}
                      </span>
                    )}
                  </div>
                </div>

                {/* Reaction Quick Picker on Hover for Receiver */}
                {isHovered && !isMe && (
                  <div className="flex items-center gap-0.5 bg-white dark:bg-zinc-800 border border-gray-200 dark:border-zinc-700 shadow-lg rounded-full px-2 py-0.5 animate-fadeIn">
                    {QUICK_EMOJIS.slice(0, 5).map((emoji) => (
                      <button
                        key={emoji}
                        onClick={() => handleToggleReaction(msg.id, emoji)}
                        className="hover:scale-125 transition-transform text-xs p-1 cursor-pointer"
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          <div ref={messagesEndRef} />
        </div>

        {/* Media Preview Box */}
        {(imageAttachment || videoAttachment) && (
          <div className="p-2 px-4 bg-gray-100 dark:bg-zinc-800 border-t border-gray-200 dark:border-zinc-700 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-blue-600 dark:text-blue-400">Media attachment ready</span>
              {imageAttachment && <span className="text-[11px] text-gray-500">📷 Image</span>}
              {videoAttachment && <span className="text-[11px] text-gray-500">🎥 Video</span>}
            </div>
            <button
              onClick={() => {
                setImageAttachment('');
                setVideoAttachment('');
              }}
              className="p-1 text-gray-500 hover:text-red-500"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Messenger Input Toolbar */}
        <div className="p-3 border-t border-gray-200 dark:border-zinc-800 bg-white dark:bg-[#18191a]">
          {isRecording ? (
            /* Voice Note Recording Bar */
            <div className="flex items-center justify-between p-2.5 rounded-full bg-red-600 text-white animate-pulse">
              <div className="flex items-center gap-3 px-3">
                <Mic className="w-5 h-5" />
                <span className="text-xs font-bold uppercase tracking-wider">
                  Recording Voice Note ({recordingSeconds}s)
                </span>
              </div>
              <button
                type="button"
                onClick={stopRecording}
                className="px-4 py-1 bg-white text-red-600 hover:bg-gray-100 rounded-full text-xs font-bold uppercase tracking-wider shadow-md cursor-pointer"
              >
                Send
              </button>
            </div>
          ) : (
            <form onSubmit={(e) => handleSendMessage(undefined, e)} className="flex items-center gap-2">
              {/* Media Attach Buttons */}
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => imageInputRef.current?.click()}
                  className="p-2 rounded-full text-blue-600 dark:text-blue-400 hover:bg-gray-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer shrink-0"
                  title="Attach Photo"
                >
                  <ImageIcon className="w-5 h-5" />
                </button>

                <button
                  type="button"
                  onClick={() => videoInputRef.current?.click()}
                  className="p-2 rounded-full text-blue-600 dark:text-blue-400 hover:bg-gray-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer shrink-0"
                  title="Attach Video"
                >
                  <Film className="w-5 h-5" />
                </button>

                <button
                  type="button"
                  onClick={startRecording}
                  className="p-2 rounded-full text-blue-600 dark:text-blue-400 hover:bg-gray-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer shrink-0"
                  title="Record Voice Note"
                >
                  <Mic className="w-5 h-5" />
                </button>
              </div>

              {/* Message Pill Input */}
              <div className="flex-1 relative flex items-center">
                <input
                  type="text"
                  value={inputContent}
                  onChange={(e) => handleInputChange(e.target.value)}
                  placeholder="Aa"
                  className="w-full pl-4 pr-10 py-2.5 text-sm rounded-full bg-gray-100 dark:bg-zinc-800 text-gray-900 dark:text-gray-100 placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500/50"
                />

                {/* Emoji Launcher Button */}
                <button
                  type="button"
                  onClick={() => setShowEmojiPicker((prev) => !prev)}
                  className="absolute right-3 text-blue-600 dark:text-blue-400 hover:opacity-80 cursor-pointer"
                  title="Pick Emoji"
                >
                  <Smile className="w-5 h-5" />
                </button>

                {/* Floating Emoji Picker */}
                {showEmojiPicker && (
                  <div className="absolute bottom-12 right-0 bg-white dark:bg-zinc-800 border border-gray-200 dark:border-zinc-700 shadow-2xl rounded-2xl p-3 grid grid-cols-4 gap-2 z-50 animate-fadeIn">
                    {QUICK_EMOJIS.map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        onClick={() => {
                          handleInputChange(inputContent + emoji);
                          setShowEmojiPicker(false);
                        }}
                        className="text-xl p-2 hover:bg-gray-100 dark:hover:bg-zinc-700 rounded-xl cursor-pointer"
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Dynamic Action Button: Send or Messenger Thumbs Up 👍 */}
              {inputContent.trim() || imageAttachment || videoAttachment ? (
                <button
                  type="submit"
                  className="p-2.5 rounded-full bg-blue-600 hover:bg-blue-700 text-white transition-all cursor-pointer shadow-md shrink-0"
                  title="Send Message"
                >
                  <Send className="w-4 h-4" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => handleSendMessage(activeEmoji)}
                  className="p-2 rounded-full text-blue-600 dark:text-blue-400 hover:bg-gray-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer shrink-0"
                  title="Send Quick Emoji"
                >
                  <span className="text-xl leading-none">{activeEmoji}</span>
                </button>
              )}
            </form>
          )}
        </div>
      </>
    )}
  </div>

  {/* 3. RIGHT SIDEBAR - MESSENGER CONVERSATION DETAILS & CUSTOMIZATION */}
  {showRightSidebar && activeContact && (
        <div className="w-72 lg:w-80 border-l border-gray-200 dark:border-zinc-800 bg-white dark:bg-[#18191a] p-4 flex flex-col overflow-y-auto hidden xl:flex shrink-0">
          <div className="flex flex-col items-center text-center pb-4 border-b border-gray-100 dark:border-zinc-800/80">
            <img
              src={activeContact.avatar}
              alt={activeContact.name}
              className="w-20 h-20 rounded-full object-cover shadow-sm mb-3"
            />
            <div className="flex items-center justify-center gap-2">
              <h4 className="font-bold text-base text-gray-900 dark:text-white">{activeContact.name}</h4>
              <ClergyBadge role={activeContact.role} />
            </div>
            <p className="text-xs text-gray-500 dark:text-gray-400">{activeContact.parish}</p>

            {/* Quick Actions Row */}
            <div className="flex items-center justify-center gap-4 mt-4">
              <button
                onClick={() =>
                  onSelectUser?.({
                    id: activeContact.id,
                    name: activeContact.name,
                    avatar: activeContact.avatar,
                    parish: activeContact.parish,
                  })
                }
                className="flex flex-col items-center gap-1 group cursor-pointer"
              >
                <div className="p-2.5 rounded-full bg-gray-100 dark:bg-zinc-800 group-hover:bg-gray-200 dark:group-hover:bg-zinc-700 text-gray-800 dark:text-gray-200 transition-colors">
                  <User className="w-4 h-4" />
                </div>
                <span className="text-[11px] text-gray-600 dark:text-gray-400 font-medium">Profile</span>
              </button>

              <button className="flex flex-col items-center gap-1 group cursor-pointer">
                <div className="p-2.5 rounded-full bg-gray-100 dark:bg-zinc-800 group-hover:bg-gray-200 dark:group-hover:bg-zinc-700 text-gray-800 dark:text-gray-200 transition-colors">
                  <Bell className="w-4 h-4" />
                </div>
                <span className="text-[11px] text-gray-600 dark:text-gray-400 font-medium">Mute</span>
              </button>

              <button className="flex flex-col items-center gap-1 group cursor-pointer">
                <div className="p-2.5 rounded-full bg-gray-100 dark:bg-zinc-800 group-hover:bg-gray-200 dark:group-hover:bg-zinc-700 text-gray-800 dark:text-gray-200 transition-colors">
                  <Search className="w-4 h-4" />
                </div>
                <span className="text-[11px] text-gray-600 dark:text-gray-400 font-medium">Search</span>
              </button>
            </div>
          </div>

          {/* Messenger Settings Accordion */}
          <div className="mt-4 space-y-4">
            {/* Theme Customizer */}
            <div>
              <div className="flex items-center justify-between text-xs font-semibold text-gray-500 dark:text-gray-400 mb-2 uppercase tracking-wider">
                <span className="flex items-center gap-1.5">
                  <Palette className="w-3.5 h-3.5 text-blue-500" />
                  <span>Customize Chat</span>
                </span>
              </div>

              <div className="space-y-2">
                <p className="text-xs text-gray-600 dark:text-gray-300 font-medium">Theme Color</p>
                <div className="flex items-center gap-2">
                  {MESSENGER_THEMES.map((theme) => (
                    <button
                      key={theme.id}
                      onClick={() => setActiveTheme(theme)}
                      className={`w-6 h-6 rounded-full ${theme.gradient} transition-transform ${
                        activeTheme.id === theme.id ? 'ring-2 ring-blue-500 ring-offset-2 scale-110' : ''
                      }`}
                      title={theme.name}
                    />
                  ))}
                </div>
              </div>

              {/* Change Quick Emoji */}
              <div className="mt-3">
                <p className="text-xs text-gray-600 dark:text-gray-300 font-medium mb-1">Quick Reaction Emoji</p>
                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-1">
                  {QUICK_EMOJIS.map((emoji) => (
                    <button
                      key={`quick-${emoji}`}
                      onClick={() => setActiveEmoji(emoji)}
                      className={`text-base p-1.5 rounded-xl hover:bg-gray-100 dark:hover:bg-zinc-800 transition-colors ${
                        activeEmoji === emoji ? 'bg-blue-100 dark:bg-blue-900/40 ring-1 ring-blue-500' : ''
                      }`}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Shared Media */}
            <div className="pt-2 border-t border-gray-100 dark:border-zinc-800">
              <div className="flex items-center justify-between text-xs font-semibold text-gray-500 dark:text-gray-400 mb-2 uppercase tracking-wider">
                <span className="flex items-center gap-1.5">
                  <ImageIcon className="w-3.5 h-3.5 text-blue-500" />
                  <span>Shared Media</span>
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <img
                  src="https://orthodoxconnect.live/launchericon-512x512.png"
                  alt="Shared"
                  className="w-full h-16 object-cover rounded-lg"
                />
                <img
                  src="https://images.unsplash.com/photo-1519817650390-64a93db51149?auto=format&fit=crop&q=80&w=200"
                  alt="Shared"
                  className="w-full h-16 object-cover rounded-lg"
                />
                <img
                  src="https://images.unsplash.com/photo-1494790108377-be9c29b29330?auto=format&fit=crop&q=80&w=200"
                  alt="Shared"
                  className="w-full h-16 object-cover rounded-lg"
                />
              </div>
            </div>

            {/* Privacy & Safety */}
            <div className="pt-2 border-t border-gray-100 dark:border-zinc-800 space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                <span className="flex items-center gap-1.5">
                  <Shield className="w-3.5 h-3.5 text-blue-500" />
                  <span>Privacy & Support</span>
                </span>
              </div>

              <button className="w-full text-left text-xs text-gray-700 dark:text-gray-300 hover:text-red-600 dark:hover:text-red-400 py-1 transition-colors">
                Block {activeContact.name.split(' ')[0]}
              </button>
              <button className="w-full text-left text-xs text-gray-700 dark:text-gray-300 hover:text-red-600 dark:hover:text-red-400 py-1 transition-colors">
                Report Conversation
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
