import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Heart,
  MessageCircle,
  Repeat,
  Share2,
  Trash2,
  Flag,
  UserPlus,
  UserCheck,
  MessageSquare,
  Church,
  Send,
  X,
  Sparkles,
  Volume2,
  Square,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { Post, UserProfile, PostComment } from '../types';
import { apiFetch } from '../lib/api';
import {
  useReactions,
  useLongPress,
  ReactionPopup,
  ReactionSummary,
  ReactorsModal,
  CommentReactions,
} from './ReactionPicker';
import { REACTION_HEART, reactionLabel } from '../utils/reactions';
import { shareContent } from '../utils/share';
import { TimeAgo } from './TimeAgo';
import { ClergyBadge } from './ClergyBadge';
import { BroadcastCard } from './BroadcastCard';
import { AudioPlayer } from './AudioPlayer';
import { useTheme } from '../context/ThemeContext';
import { BUNNY_LIBRARY_ID, BUNNY_CDN_HOSTNAME } from '../utils/posts';

interface PostCardProps {
  post: Post;
  currentProfile: UserProfile | null;
  onSelectUser?: (user: { id?: string; name: string; avatar: string; parish: string }) => void;
  onOpenLive?: () => void;
  onOpenMessengerWithUser?: (userIdOrName: string) => void;
  onToggleFollow?: (authorName: string, authorId?: string) => void;
  isFollowed?: boolean;
  onDeletePost?: (postId: string) => void;
  onOpenReport: (type: 'post' | 'comment', id: string, authorName: string, snippet: string) => void;
  onReshare: (post: Post) => void;
  comments?: PostComment[] | string[];
  isCommentsOpen: boolean;
  onToggleComments: () => void;
  onAddComment: (postId: string, commentText: string, mentions?: { id: string; name: string }[]) => void;
  onDeleteComment?: (postId: string, commentId: string) => void;
}

export function parseVideoEmbed(raw?: string | null): { type: 'youtube' | 'vimeo' | 'facebook' | 'direct'; embedUrl: string } | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleanUrl = raw.trim();

  const ytMatch = cleanUrl.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=|shorts\/))([\w-]{11})/i);
  if (ytMatch && ytMatch[1]) {
    return {
      type: 'youtube',
      embedUrl: `https://www.youtube-nocookie.com/embed/${ytMatch[1]}`,
    };
  }

  // Bare YouTube video ID (bot posts store just the ID, e.g. 'Nb5OneiFYdg').
  // Without this, posts carrying a bare ID render no player at all.
  if (/^[\w-]{11}$/.test(cleanUrl)) {
    return {
      type: 'youtube',
      embedUrl: `https://www.youtube-nocookie.com/embed/${cleanUrl}`,
    };
  }

  const vimeoMatch = cleanUrl.match(/vimeo\.com\/(?:video\/)?(\d+)/i);
  if (vimeoMatch && vimeoMatch[1]) {
    return {
      type: 'vimeo',
      embedUrl: `https://player.vimeo.com/video/${vimeoMatch[1]}`,
    };
  }

  // Facebook shared videos (facebook.com/share/…, fb.watch, /videos/, /reel/, /watch)
  // embed via Facebook's video plugin — a raw <video> tag can never play these.
  if (/(?:facebook\.com|fb\.watch)\//i.test(cleanUrl)) {
    return {
      type: 'facebook',
      embedUrl: `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(cleanUrl)}&show_text=false`,
    };
  }

  if (/\.(mp4|webm|ogg)$/i.test(cleanUrl)) {
    return {
      type: 'direct',
      embedUrl: cleanUrl,
    };
  }

  return null;
}

export function extractCleanVideoId(raw?: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (parseVideoEmbed(trimmed)) return null;

  const guidRegex = /([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/i;
  const match = trimmed.match(guidRegex);
  if (match) return match[1];

  if (/^[0-9a-fA-F-]{10,}$/.test(trimmed) && !trimmed.startsWith('http') && !trimmed.includes('/')) {
    return trimmed;
  }

  if (trimmed.includes('mediadelivery.net') || trimmed.includes('bunnycdn.com') || trimmed.includes('b-cdn.net')) {
    const parts = trimmed.split('?')[0].split('/');
    const lastPart = parts[parts.length - 1];
    if (lastPart && (lastPart.length >= 10 || guidRegex.test(lastPart))) {
      const pMatch = lastPart.match(guidRegex);
      return pMatch ? pMatch[1] : lastPart;
    }
  }

  return null;
}


// Renders a post as a shareable picture card (1080x1350 PNG). Apps like
// Threads strip shared text but always show an attached image, so the verse
// travels inside the picture and can't be dropped.
async function buildPostShareImage(post: Post): Promise<Blob | null> {
  try {
    const W = 1080, H = 1350;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#101a33');
    bg.addColorStop(1, '#000000');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 10;
    ctx.strokeRect(28, 28, W - 56, H - 56);
    ctx.lineWidth = 3;
    ctx.strokeRect(54, 54, W - 108, H - 108);

    const cx = W / 2;
    let y = 158;
    ctx.textBaseline = 'alphabetic';

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 54px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.fillText('\u271D OrthodoxConnect', cx, y);
    y += 42;
    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(150, y);
    ctx.lineTo(W - 150, y);
    ctx.stroke();
    y += 88;

    const p: any = post as any;
    const authorName = String(p.authorName || p.author_name || 'OrthodoxConnect').slice(0, 60);
    ctx.fillStyle = '#dbe7ff';
    ctx.font = 'bold 46px Georgia, serif';
    ctx.fillText(authorName, cx, y);
    y += 96;

    // Work out the card's words BEFORE loading the photo, so the text can
    // leave room for it. (Long posts used to eat the whole card, so the
    // photo was skipped entirely and the shared card came out text-only.)
    // Share-card fix: links are untappable on a picture, and a URL is one
    // giant word, so it runs off the card edges. Strip them from the IMAGE
    // text only; the post itself keeps its clickable links.
    const rawContent = String(p.content || '').trim();
    let imageText = rawContent.split('\n').flatMap((ln) => {
      if (!/https?:\/\//.test(ln)) return [ln];
      const cleaned = ln.replace(/https?:\/\/\S+/g, '').trim();
      return cleaned === '' || cleaned === '🔗' ? [] : [cleaned];
    }).join('\n').trim();
    // Video posts: the content is usually just the video link, which the
    // link-stripper removes — that is how video shares came out as empty
    // cards. Give them a real watch line (plus any caption words).
    const videoSource = p.videoId || p.video_id || p.video || undefined;
    const isVideoPost = !!(videoSource && (parseVideoEmbed(videoSource) || extractCleanVideoId(videoSource)));
    if (isVideoPost) {
      const watchLine = /[\u0600-\u06FF]/.test(rawContent)
        ? '▶ شاهد هذا الفيديو على OrthodoxConnect'
        : '▶ Watch this video on OrthodoxConnect';
      imageText = imageText ? imageText + '\n\n' + watchLine : watchLine;
    } else if (!rawContent) {
      imageText = 'A post from OrthodoxConnect.';
    }

    // Load the post's photo/thumbnail. Video posts carry a derived YouTube
    // thumbnail in image_url. Fetch it as a blob first: many thumbnail
    // hosts don't send CORS headers for <img> loads, so the old
    // crossOrigin load failed and video cards shipped with no picture at
    // all. A blob object URL is same-origin, so the canvas stays clean
    // for toBlob. Fall back to a CORS <img> load; if the picture still
    // can't be drawn safely, ship the card without it (never blank).
    let photoUrl = String(p.imageUrl || p.image || p.image_url || '');
    if (!photoUrl && isVideoPost) {
      const embed = parseVideoEmbed(videoSource);
      const ytId = embed?.embedUrl.match(/embed\/([\w-]{11})/)?.[1];
      if (ytId) photoUrl = `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`;
    }
    let photoImg: HTMLImageElement | null = null;
    let photoObjUrl: string | null = null;
    let photoW = 0, photoH = 0;
    const loadImg = (src: string, cors: boolean) => new Promise<HTMLImageElement>((resolve, reject) => {
      const im = new Image();
      if (cors) im.crossOrigin = 'anonymous';
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error('photo'));
      im.src = src;
    });
    if (photoUrl) {
      try {
        const resp = await fetch(photoUrl, { mode: 'cors' });
        if (resp.ok) {
          const blob = await resp.blob();
          if (blob.type.startsWith('image/')) {
            photoObjUrl = URL.createObjectURL(blob);
            photoImg = await loadImg(photoObjUrl, false);
          }
        }
      } catch { photoImg = null; }
      if (!photoImg) {
        try { photoImg = await loadImg(photoUrl, true); } catch { photoImg = null; }
      }
      if (photoImg && !(photoImg.naturalWidth > 0 && photoImg.naturalHeight > 0)) photoImg = null;
      if (photoImg) {
        const ps = Math.min((W - 240) / photoImg.naturalWidth, 520 / photoImg.naturalHeight);
        photoW = Math.max(1, Math.floor(photoImg.naturalWidth * ps));
        photoH = Math.max(1, Math.floor(photoImg.naturalHeight * ps));
      }
    }
    const photoBlock = photoImg ? photoH + 80 : 0;

    // Never ship an empty card: if there are no words and no picture, bail
    // out so the share falls back to a plain text share (the post's words
    // plus its link) instead of a blank picture.
    if (!imageText.trim() && !photoImg) {
      if (photoObjUrl) URL.revokeObjectURL(photoObjUrl);
      return null;
    }
    const maxW = W - 220;
    const isRtl = (s: string) => /[\u0600-\u06FF]/.test(s);
    const wrap = (text: string, font: string): string[] => {
      ctx.font = font;
      const lines: string[] = [];
      for (const para of text.split('\n')) {
        if (!para.trim()) { lines.push(''); continue; }
        const words = para.split(/\s+/);
        let line = '';
        for (const w of words) {
          const t = line ? line + ' ' + w : w;
          if (line && ctx.measureText(t).width > maxW) { lines.push(line); line = w; }
          else { line = t; }
        }
        if (line) lines.push(line);
      }
      return lines;
    };

    let fontSize = 46;
    let lines: string[] = [];
    while (fontSize >= 28) {
      lines = wrap(imageText, fontSize + 'px Georgia, serif');
      if (lines.length <= 20) break;
      fontSize -= 4;
    }
    lines = lines.slice(0, 20);

    let lineH = fontSize * 1.55;
    // Fit the text above the footer: shrink first, then trim trailing lines.
    const textBottomLimit = H - 170 - 40 - photoBlock;
    const textEndY = () => {
      let yy = y;
      for (const line of lines) yy += line ? lineH : lineH * 0.55;
      return yy;
    };
    while (textEndY() > textBottomLimit && fontSize > 28) {
      fontSize -= 4;
      lines = wrap(imageText, fontSize + 'px Georgia, serif').slice(0, 20);
      lineH = fontSize * 1.55;
    }
    while (lines.length > 0 && textEndY() > textBottomLimit) lines.pop();
    ctx.fillStyle = '#dbe7ff';
    for (const line of lines) {
      if (!line) { y += lineH * 0.55; continue; }
      ctx.direction = isRtl(line) ? 'rtl' : 'ltr';
      ctx.textAlign = 'center';
      ctx.fillText(line, cx, y);
      y += lineH;
    }
    ctx.direction = 'ltr';

    // Draw the preloaded photo below the text (space was reserved above).
    if (photoImg) {
      const dx = Math.round(cx - photoW / 2);
      const dy = Math.round(y + 28);
      const rr = (x: number, yy: number, w: number, h: number, r: number) => {
        ctx.beginPath();
        ctx.moveTo(x + r, yy);
        ctx.arcTo(x + w, yy, x + w, yy + h, r);
        ctx.arcTo(x + w, yy + h, x, yy + h, r);
        ctx.arcTo(x, yy + h, x, yy, r);
        ctx.arcTo(x, yy, x + w, yy, r);
        ctx.closePath();
      };
      ctx.save();
      rr(dx, dy, photoW, photoH, 26);
      ctx.clip();
      ctx.drawImage(photoImg, dx, dy, photoW, photoH);
      ctx.restore();
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 3;
      rr(dx, dy, photoW, photoH, 26);
      ctx.stroke();
      y = dy + photoH + 52;
    }

    ctx.fillStyle = '#93c5fd';
    ctx.textAlign = 'center';
    ctx.font = '36px Georgia, serif';
    ctx.fillText('orthodoxconnect.live', cx, H - 148);
    ctx.font = '30px Georgia, serif';
    ctx.fillText('Faith \u00B7 Fellowship \u00B7 Community', cx, H - 96);

    if (photoObjUrl) URL.revokeObjectURL(photoObjUrl);
    return await new Promise<Blob | null>((res) => canvas.toBlob((b) => res(b), 'image/png'));
  } catch {
    return null;
  }
}

export const PostCard: React.FC<PostCardProps> = ({
  post,
  currentProfile,
  onSelectUser,
  onOpenLive,
  onOpenMessengerWithUser,
  onToggleFollow,
  isFollowed = false,
  onDeletePost,
  onOpenReport,
  onReshare,
  comments = [],
  isCommentsOpen,
  onToggleComments,
  onAddComment,
  onDeleteComment,
}) => {
  const { t, language } = useTheme();
  const isLiveBroadcast = (post.id || '').startsWith('livepost-') || (post.author_name || '').toLowerCase() === 'live broadcast';
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const [commentInput, setCommentInput] = useState<string>('');
  // @mention picker state for the comment composer
  const [mentionOpen, setMentionOpen] = useState<boolean>(false);
  const [mentionQuery, setMentionQuery] = useState<string>('');
  const [mentionCandidates, setMentionCandidates] = useState<{ id: string; name: string; avatar: string }[]>([]);
  const [mentionIndex, setMentionIndex] = useState<number>(0);
  const [pickedMentions, setPickedMentions] = useState<{ id: string; name: string }[]>([]);
  const mentionProfilesCache = useRef<{ id: string; name: string; avatar: string }[] | null>(null);
  const commentInputRef = useRef<HTMLInputElement | null>(null);
  const [showReactorsModal, setShowReactorsModal] = useState<boolean>(false);
  const [pickerOpen, setPickerOpen] = useState<boolean>(false);
  const [pickerRect, setPickerRect] = useState<DOMRect | null>(null);
  const [isVideoLoaded, setIsVideoLoaded] = useState<boolean>(false);
  const [confirmDeletePost, setConfirmDeletePost] = useState<boolean>(false);
  const [videoThumbFailed, setVideoThumbFailed] = useState<boolean>(false);
  const [isSpeaking, setIsSpeaking] = useState<boolean>(false);
  const [translatedText, setTranslatedText] = useState<string | null>(null);
  const [isTranslating, setIsTranslating] = useState<boolean>(false);
  const [translateFailed, setTranslateFailed] = useState<boolean>(false);
  const [viewOriginal, setViewOriginal] = useState<boolean>(false);
  const [textExpanded, setTextExpanded] = useState<boolean>(false);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const autoTranslateStarted = useRef<boolean>(false);

  // Sync state from D1 snake_case or standard camelCase
  const rawPost = post as any;
  // Unified emoji reactions (2026-10-01): one hook drives the summary row,
  // the Bless toolbar button (tap = heart, press-and-hold = emoji picker)
  // and the reactors modal. Old bless data arrives as heart reactions.
  const postReactions = useReactions(
    'post',
    post.id,
    (rawPost.reaction_counts as Record<string, number>) || undefined,
    rawPost.my_emoji || (post.isLiked || rawPost.is_liked ? REACTION_HEART : null),
    currentProfile
  );

  const postContent = (post.content ?? post.text ?? '').trim();

  // Auto-translate is OFF (disabled 2026-09-17 per Hany: "Never mind" — the
  // translator wasn't reliable enough, and a half-working feature is worse
  // than none). Posts always show in their original language. The server
  // pieces (/api/translate, post_translations) stay in place, inert, so this
  // can be revisited later with a better approach.
  const needsTranslation = false;

  // Whatever is currently displayed: the translation when available (unless
  // the user asked for the original), else the original post text.
  const displayedText = translatedText && !viewOriginal ? translatedText : postContent;

  // Read more (Hany 2026-10-22): a long post collapses to a ~500-character
  // preview cut at a word/line boundary, so one post cannot eat the whole
  // feed; a gold "Read more" at the end of the preview expands it in place.
  const TEXT_LIMIT = 500;
  const isLongText = !isLiveBroadcast && displayedText.length > TEXT_LIMIT;
  let previewText = displayedText;
  if (isLongText) {
    const boundary = Math.max(
      displayedText.lastIndexOf(' ', TEXT_LIMIT),
      displayedText.lastIndexOf('\n', TEXT_LIMIT)
    );
    previewText = displayedText.slice(0, boundary > TEXT_LIMIT * 0.5 ? boundary : TEXT_LIMIT).trimEnd();
    // Never end a preview inside a URL: a cut Google News link (1500+ chars)
    // tapped from the preview opened as a truncated link and Google answered
    // 400. If the preview ends mid-URL, trim back to before that URL so the
    // preview shows text only; the full link appears after "Read more".
    const urlStart = previewText.search(/https?:\/\/[^\s]*$/);
    if (urlStart > 50 && previewText.length < displayedText.length) {
      const nextChar = displayedText[previewText.length];
      if (nextChar && nextChar !== ' ' && nextChar !== '\n') {
        previewText = previewText.slice(0, urlStart).trimEnd();
        // Drop a dangling "🔗" marker left behind when the URL was trimmed.
        if (previewText.endsWith('🔗')) previewText = previewText.slice(0, -1).trimEnd();
      }
    }
  }
  const shownText = isLongText && !textExpanded ? previewText : displayedText;

  // Render URLs in post text as tappable links (e.g. live-stream watch links).
  const renderLinkedText = (text: string) => {
    const parts = text.split(/(https?:\/\/[^\s]+)/g);
    return parts.map((part, i) =>
      /^https?:\/\//.test(part) ? (
        <a
          key={i}
          href={part}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="text-amber-700 dark:text-amber-300 underline break-all"
        >
          {part}
        </a>
      ) : (
        <span key={i}>{part}</span>
      )
    );
  };

  // Automatically translate the post into the app's language the first time
  // the card scrolls into view (via /api/translate; the server caches each
  // post's translation in D1 so it is only ever translated once).
  const doTranslate = useCallback(async () => {
    if (!needsTranslation || translatedText || isTranslating) return;
    setIsTranslating(true);
    setTranslateFailed(false);
    try {
      const res = await apiFetch<{ success: boolean; translatedText?: string }>('/api/translate', {
        method: 'POST',
        body: JSON.stringify({ text: postContent, target: language === 'ar' ? 'ar' : 'en', post_id: post.id }),
      });
      if (res && res.success && res.translatedText) {
        setTranslatedText(res.translatedText);
      } else {
        setTranslateFailed(true);
      }
    } catch (e) {
      setTranslateFailed(true);
    } finally {
      setIsTranslating(false);
    }
  }, [needsTranslation, translatedText, isTranslating, language, postContent, post.id]);

  // Reset translation state when the app language or the post changes.
  useEffect(() => {
    setTranslatedText(null);
    setViewOriginal(false);
    setTranslateFailed(false);
    autoTranslateStarted.current = false;
  }, [language, post.id]);

  // Fire the automatic translation once the card becomes visible.
  useEffect(() => {
    if (!needsTranslation || autoTranslateStarted.current) return;
    const el = cardRef.current;
    if (!el) return;
    const start = () => {
      autoTranslateStarted.current = true;
      doTranslate();
    };
    if (typeof IntersectionObserver === 'undefined') {
      start();
      return;
    }
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          obs.disconnect();
          start();
        }
      },
      { rootMargin: '200px' }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [needsTranslation, doTranslate]);

  // What the Listen button reads aloud: the translation when shown, else the original.

  // Cancel Speech on Component Unmount
  useEffect(() => {
    return () => {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  // Synchronize reaction state when fresh post props arrive (feed refresh).
  useEffect(() => {
    postReactions.sync(
      (rawPost.reaction_counts as Record<string, number>) || undefined,
      rawPost.my_emoji !== undefined
        ? rawPost.my_emoji
        : post.isLiked || rawPost.is_liked
          ? REACTION_HEART
          : null
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawPost.reaction_counts, rawPost.my_emoji, post.isLiked, rawPost.is_liked]);


  const toggleTextToSpeech = () => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      alert(language === 'ar' ? 'القراءة الصوتية غير مدعومة في هذا المتصفح' : 'Text-to-speech is not supported on this browser');
      return;
    }

    if (isSpeaking) {
      window.speechSynthesis.cancel();
      setIsSpeaking(false);
      return;
    }

    if (!postContent) return;

    // Read aloud whatever is currently displayed (translation if shown).
    const textToSpeak = displayedText;
    window.speechSynthesis.cancel();
    const chunks = textToSpeak.match(/[^.!?،؛\n]+[.!?،؛\n]?/g) || [textToSpeak];
    const voices = window.speechSynthesis.getVoices();
    // Detect content language: if mostly Arabic script, use Arabic voice; otherwise American English
    const arabicChars = (textToSpeak.match(/[\u0600-\u06FF]/g) || []).length;
    const isArabic = arabicChars > textToSpeak.length * 0.3;
    let voice: SpeechSynthesisVoice | undefined;
    let lang: string;
    if (isArabic) {
      lang = 'ar-SA';
      voice = voices.find((v) => v.lang.startsWith('ar'));
    } else {
      lang = 'en-US';
      // Prefer American English voice for a natural US accent
      voice = voices.find((v) => v.lang === 'en-US') || voices.find((v) => v.lang.startsWith('en'));
    }

    setIsSpeaking(true);

    chunks.forEach((chunk, index) => {
      const utterance = new SpeechSynthesisUtterance(chunk.trim());
      utterance.lang = lang;
      utterance.rate = 0.9;
      if (voice) utterance.voice = voice;

      if (index === chunks.length - 1) {
        utterance.onend = () => setIsSpeaking(false);
        utterance.onerror = () => setIsSpeaking(false);
      }

      window.speechSynthesis.speak(utterance);
    });
  };

  const authorName = post.authorName || post.author_name || rawPost.profile?.full_name || (language === 'ar' ? 'عضو الرعية' : 'Orthodox Parishioner');
  const authorRole = (post as any).author_role || (post as any).authorRole || rawPost?.profile?.role || null;
  const authorParish = post.authorParish || post.author_parish || rawPost.profile?.parish || (language === 'ar' ? 'كنيسة أرثوذكسية' : 'Orthodox Parish');
  const authorAvatar = post.authorAvatar || post.author_avatar || rawPost.profile?.avatar_url || 'https://orthodoxconnect.live/launchericon-512x512.png';
  const authorId = post.authorId || post.author_id || rawPost.author_id;
  const postImage = post.imageUrl || post.image || post.image_url || null;
  const galleryUrls: string[] =
    Array.isArray(post.image_urls) && post.image_urls.length > 1
      ? post.image_urls
      : postImage
        ? [postImage]
        : [];

  const rawVideoSource = post.videoId || post.video_id || post.video || undefined;
  const parsedEmbed = parseVideoEmbed(rawVideoSource);
  const cleanVideoId = extractCleanVideoId(rawVideoSource);

  const libraryId = BUNNY_LIBRARY_ID || '713265';
  const cdnHost = BUNNY_CDN_HOSTNAME || 'vz-840ad26e-6fe.b-cdn.net';

  // A Bunny video whose thumbnail never generated and whose post is older
  // than ~20 minutes is dead (upload failed/stalled) — show "unavailable"
  // instead of an eternal black loading box.
  const videoPostAgeMin = (() => {
    const ts = (post as any).createdAt || rawPost.created_at;
    if (!ts) return 0;
    const t = new Date(ts).getTime();
    return isNaN(t) ? 0 : (Date.now() - t) / 60000;
  })();
  const videoUnavailable = !!cleanVideoId && videoThumbFailed && videoPostAgeMin > 20;

  const isSuperAdminOrAuthor =
    currentProfile?.id === authorId ||
    (currentProfile as any)?.is_admin === true ||
    currentProfile?.role === 'admin' ||
    currentProfile?.role === 'owner' ||
    currentProfile?.role === 'super_admin' ||
    currentProfile?.email === 'orthodoxconnect.live@gmail.com' ||
    currentProfile?.id === '9e63fd72-f7c1-4748-b463-1137b469c7f5';

  // Press-and-hold the Bless button to open the emoji picker.
  const longPress = useLongPress((rect) => {
    setPickerRect(rect);
    setPickerOpen(true);
  });

  // Tap the Bless button: toggle the heart reaction. If the press-and-hold
  // already opened the picker, swallow the click that follows the release.
  const handleReactClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (longPress.longPressFired()) return;
    void postReactions.toggleHeart();
  };

  // Load the member list once per session for the @mention picker.
  const loadMentionProfiles = async (): Promise<{ id: string; name: string; avatar: string }[]> => {
    if (mentionProfilesCache.current) return mentionProfilesCache.current;
    try {
      // NOTE: apiFetch already returns parsed JSON (not a Response).
      const data = await apiFetch('/api/profiles');
      const raw = (data && (data.profiles || data.items || data)) as any;
      const list = Array.isArray(raw) ? raw : [];
      const mapped = list
        .map((p: any) => ({
          id: String(p.id || p.user_id || ''),
          name: String(p.full_name || p.name || 'Orthodox Parishioner'),
          avatar: String(p.avatar_url || p.avatar || ''),
        }))
        .filter((p: any) => p.id && p.id !== currentProfile?.id);
      mentionProfilesCache.current = mapped;
      return mapped;
    } catch {
      return [];
    }
  };

  const updateMentionCandidates = async (q: string) => {
    const all = await loadMentionProfiles();
    const query = q.trim().toLowerCase();
    const filtered = (query ? all.filter((p) => p.name.toLowerCase().includes(query)) : all).slice(0, 8);
    setMentionCandidates(filtered);
    setMentionIndex(0);
  };

  const handleCommentInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setCommentInput(val);
    const cursor = e.target.selectionStart ?? val.length;
    const before = val.slice(0, cursor);
    const m = before.match(/(^|\s)@([^\s@]*)$/);
    if (m) {
      const q = m[2] || '';
      setMentionQuery(q);
      setMentionOpen(true);
      void updateMentionCandidates(q);
    } else {
      setMentionOpen(false);
      setMentionQuery('');
    }
  };

  const pickMention = (person: { id: string; name: string }) => {
    const el = commentInputRef.current;
    const cursor = el?.selectionStart ?? commentInput.length;
    const tokenLen = 1 + mentionQuery.length;
    const cutAt = Math.max(0, cursor - tokenLen);
    const newBefore = commentInput.slice(0, cutAt) + `@${person.name} `;
    const next = newBefore + commentInput.slice(cursor);
    setCommentInput(next);
    setPickedMentions((prev) => (prev.some((p) => p.id === person.id) ? prev : [...prev, { id: person.id, name: person.name }]));
    setMentionOpen(false);
    setMentionQuery('');
    requestAnimationFrame(() => {
      const input = commentInputRef.current;
      if (input) {
        input.focus();
        const pos = newBefore.length;
        try { input.setSelectionRange(pos, pos); } catch { /* noop */ }
      }
    });
  };

  const handleCommentKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!mentionOpen) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setMentionIndex((i) => (mentionCandidates.length ? (i + 1) % mentionCandidates.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setMentionIndex((i) => (mentionCandidates.length ? (i - 1 + mentionCandidates.length) % mentionCandidates.length : 0));
    } else if ((e.key === 'Enter' || e.key === 'Tab') && mentionCandidates.length > 0) {
      e.preventDefault();
      pickMention(mentionCandidates[mentionIndex] || mentionCandidates[0]);
    } else if (e.key === 'Escape') {
      setMentionOpen(false);
    }
  };

  // Highlight @mentioned names inside a posted comment. Tapping a mention
  // opens that member's profile.
  const renderCommentText = (content: string, mentionsRaw: any) => {
    let mentions: { id: string; name: string }[] = [];
    try {
      if (Array.isArray(mentionsRaw)) mentions = mentionsRaw;
      else if (typeof mentionsRaw === 'string' && mentionsRaw.trim()) {
        const parsed = JSON.parse(mentionsRaw);
        if (Array.isArray(parsed)) mentions = parsed;
      }
    } catch { /* not parseable: render plain */ }
    if (!content || mentions.length === 0) return content;
    const seen = new Set<string>();
    const names = mentions
      .map((mm) => String(mm.name || ''))
      .filter((n) => n && !seen.has(n) && (seen.add(n), true))
      .sort((a, b) => b.length - a.length);
    if (names.length === 0) return content;
    const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`(@(?:${names.map(esc).join('|')}))`, 'g');
    const byName: Record<string, string> = {};
    mentions.forEach((mm) => { byName[String(mm.name)] = String(mm.id); });
    const parts = content.split(pattern);
    return parts.map((part, i) => {
      if (part.startsWith('@') && byName[part.slice(1)]) {
        const mName = part.slice(1);
        const mId = byName[mName];
        return (
          <span
            key={i}
            className="font-bold text-[#1d6fdc] dark:text-[#7fb3f0] cursor-pointer hover:underline"
            onClick={() => onSelectUser?.({ id: mId, name: mName, avatar: '', parish: 'Orthodox Church' })}
          >
            {part}
          </span>
        );
      }
      return <React.Fragment key={i}>{part}</React.Fragment>;
    });
  };

  const handleCommentSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!commentInput.trim()) return;
    const text = commentInput.trim();
    // Keep only mentions whose @Name is still present in the final text.
    const validMentions = pickedMentions.filter((pm) => text.includes(`@${pm.name}`));
    onAddComment(post.id, text, validMentions);
    setCommentInput('');
    setPickedMentions([]);
    setMentionOpen(false);
    setMentionQuery('');
  };


  const hasAudio = Boolean(post.audio || post.audioUrl || post.audio_url);
  const audioSource = post.audio || post.audioUrl || post.audio_url;
  const hasGenericVideo = Boolean(post.broadcastUrl || post.broadcast_url);
  const genericVideoSource = post.broadcastUrl || post.broadcast_url;

  const formattedComments: PostComment[] = comments.map((c, idx) => {
    if (typeof c === 'string') {
      return {
        id: `comm-fallback-${idx}`,
        post_id: post.id,
        postId: post.id,
        author_name: language === 'ar' ? 'عضو الرعية' : 'Orthodox Parishioner',
        authorName: language === 'ar' ? 'عضو الرعية' : 'Orthodox Parishioner',
        author_avatar: 'https://orthodoxconnect.live/launchericon-512x512.png',
        authorAvatar: 'https://orthodoxconnect.live/launchericon-512x512.png',
        content: c,
        created_at: new Date().toISOString(),
        createdAt: new Date().toISOString(),
      };
    }
    return c;
  });

  return (
    <div
      id={`post-card-${post.id}`}
      ref={cardRef}
      className="p-4 sm:p-5 rounded-2xl bg-[#fffdfa] dark:bg-[#1f1914] border border-(--ln-gold)/40 shadow-md hover:shadow-lg transition-all duration-300 relative overflow-hidden"
    >
      {/* Reshare Header Banner */}
      {post.isReshared && (
        <div className="flex items-center gap-1.5 text-xs text-(--tx-soft) dark:text-(--ac-gold-tx) font-medium mb-3 pb-2 border-b border-(--ln-gold)/20 font-serif">
          <Repeat className="w-3.5 h-3.5" />
          <span>{language === 'ar' ? 'تمت إعادة المشاركة في خلاصة الرعية' : 'Reshared to the Parish Feed'}</span>
        </div>
      )}

      {/* Post Header */}
      <div className="flex items-start justify-between mb-3.5">
        <div className="flex items-center gap-3">
          <div
            className="relative cursor-pointer group shrink-0"
            onClick={() =>
              onSelectUser?.({
                id: authorId,
                name: authorName,
                avatar: authorAvatar,
                parish: authorParish,
              })
            }
          >
            <img
              src={authorAvatar}
              alt={authorName}
              className="w-10 h-10 min-w-10 rounded-full object-cover border-2 border-(--ln-gold) group-hover:scale-105 transition-transform"
            />
            <div className="absolute -bottom-1 -right-1 rtl:-right-auto rtl:-left-1 w-4 h-4 rounded-full bg-(--chip-dark) text-(--ac-gold-tx) border border-(--ln-gold) flex items-center justify-center text-[8px]">
              ☨
            </div>
          </div>

          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h4
                className="font-serif-coptic font-black text-xs sm:text-sm text-slate-900 dark:text-[#f5ebd9] uppercase tracking-wider cursor-pointer hover:underline hover:text-(--ac-gold-tx) transition-colors"
                onClick={() =>
                  onSelectUser?.({
                    id: authorId,
                    name: authorName,
                    avatar: authorAvatar,
                    parish: authorParish,
                  })
                }
              >
                {authorName}
              </h4>

              <ClergyBadge role={authorRole} />

              {currentProfile?.full_name?.toLowerCase() !== authorName.toLowerCase() && (
                <div className="flex items-center gap-1.5">
                  {onToggleFollow && (
                    <button
                      type="button"
                      onClick={() => onToggleFollow(authorName, authorId)}
                      className="px-2.5 py-0.5 rounded-full text-[10px] font-serif font-bold uppercase tracking-wider flex items-center gap-1 transition-all cursor-pointer bg-green-600 hover:bg-green-700 text-white border border-green-700 shadow-sm"
                    >
                      {isFollowed ? (
                        <>
                          <UserCheck className="w-3 h-3" />
                          <span>{t('following')}</span>
                        </>
                      ) : (
                        <>
                          <UserPlus className="w-3 h-3" />
                          <span>{t('follow')}</span>
                        </>
                      )}
                    </button>
                  )}

                  {onOpenMessengerWithUser && (
                    <button
                      type="button"
                      onClick={() => onOpenMessengerWithUser(authorId || authorName)}
                      className="px-2.5 py-0.5 rounded-full text-[10px] font-serif font-bold uppercase tracking-wider flex items-center gap-1 bg-green-600 hover:bg-green-700 text-white border border-green-700 transition-all cursor-pointer shadow-sm"
                      title={language === 'ar' ? 'إرسال رسالة خاصة' : 'Send message'}
                    >
                      <MessageSquare className="w-3 h-3" />
                      <span>{language === 'ar' ? 'رسالة' : 'Message'}</span>
                    </button>
                  )}
                </div>
              )}

              <TimeAgo
                date={post.createdAt || rawPost.created_at}
                prefix="· "
                className="text-[10px] text-(--tx-mute) dark:text-[#a89379] font-serif uppercase tracking-wider font-semibold"
              />
            </div>

            <div className="flex items-center gap-1 mt-0.5">
              <Church className="w-3 h-3 text-(--ac-gold-tx)" />
              <p className="text-[10px] text-(--tx-mute) dark:text-[#a89379] font-serif uppercase tracking-wider font-semibold">
                {authorParish}
              </p>
            </div>
          </div>
        </div>

        {/* Top Right Actions */}
        <div className="flex items-center gap-1">
          {postContent && postContent.length > 20 && (
            <button
              type="button"
              onClick={toggleTextToSpeech}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-serif font-bold transition-all cursor-pointer shadow-xs border ${
                isSpeaking
                  ? 'bg-red-700 text-white border-red-800 animate-pulse'
                  : 'bg-[#7A1C24] text-white border-[#5e141b] hover:bg-[#8f2230]'
              }`}
              title={isSpeaking ? (language === 'ar' ? 'إيقاف الصوت' : 'Stop Audio') : (language === 'ar' ? 'استمع إلى التأمل بصوت مسموع' : 'Listen to Reflection')}
            >
              {isSpeaking ? (
                <>
                  <Square className="w-3 h-3 fill-current" />
                  <span>{language === 'ar' ? 'إيقاف' : 'Stop'}</span>
                </>
              ) : (
                <>
                  <Volume2 className="w-3.5 h-3.5" />
                  <span>{language === 'ar' ? 'استمع' : 'Listen'}</span>
                </>
              )}
            </button>
          )}

          {/* (Translation is automatic now — no header button needed.) */}

          <button
            type="button"
            onClick={() => onOpenReport('post', post.id, authorName, postContent || 'Post Media Content')}
            className="p-1.5 rounded-lg text-(--tx-mute) hover:text-(--tx-strong) hover:bg-(--bg-deep) transition-colors cursor-pointer"
            title={t('report')}
          >
            <Flag className="w-3.5 h-3.5" />
          </button>

          {isSuperAdminOrAuthor && onDeletePost && (
            <button
              type="button"
              onClick={() => {
                if (confirmDeletePost) {
                  setConfirmDeletePost(false);
                  onDeletePost(post.id);
                } else {
                  // Two-tap inline confirm (no native window.confirm — it can
                  // be blocked in webviews, and admin delete must always work).
                  setConfirmDeletePost(true);
                  window.setTimeout(() => setConfirmDeletePost(false), 5000);
                }
              }}
              className={confirmDeletePost
                ? "px-2 py-1.5 rounded-lg bg-red-600 text-white text-[11px] font-bold transition-colors cursor-pointer"
                : "p-1.5 rounded-lg text-red-500 hover:text-white hover:bg-red-600 transition-colors cursor-pointer"}
              title={t('delete')}
            >
              {confirmDeletePost ? (language === 'ar' ? 'تأكيد؟' : 'Sure?') : <Trash2 className="w-4 h-4" />}
            </button>
          )}
        </div>
      </div>

      {/* Content Text */}
      {postContent && (
        <div className="mb-3.5">
          <p
            className={`text-xs sm:text-sm font-serif leading-relaxed whitespace-pre-wrap ${isLiveBroadcast ? 'text-blue-600 dark:text-blue-400 font-bold cursor-pointer hover:underline' : 'text-(--tx-strong) dark:text-[#f5ebd9]'}`}
            onClick={isLiveBroadcast ? () => onOpenLive?.() : undefined}
            title={isLiveBroadcast ? 'Tap to watch live' : undefined}
          >
            {renderLinkedText(shownText)}
            {isLongText && !textExpanded && (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); setTextExpanded(true); }}
                className="font-bold text-amber-700 dark:text-amber-300 cursor-pointer"
              >
                {' … '}{language === 'ar' ? 'اقرأ المزيد' : 'Read more'}
              </button>
            )}
            {isLongText && textExpanded && (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); setTextExpanded(false); }}
                className="font-bold text-amber-700 dark:text-amber-300 cursor-pointer"
              >
                {'  '}{language === 'ar' ? 'عرض أقل' : 'Show less'}
              </button>
            )}
          </p>
          {needsTranslation && (
            <div className="mt-1.5">
              {translatedText && !viewOriginal ? (
                <p className="text-[10px] text-(--tx-mute) dark:text-[#a89379] font-serif italic">
                  {language === 'ar' ? 'مُترجم تلقائيًا من الإنجليزية' : 'Auto-translated from Arabic'}
                  {' · '}
                  <button
                    type="button"
                    onClick={() => setViewOriginal(true)}
                    className="underline font-bold not-italic cursor-pointer"
                  >
                    {language === 'ar' ? 'عرض الأصل' : 'Show original'}
                  </button>
                </p>
              ) : translatedText && viewOriginal ? (
                <p className="text-[10px] text-(--tx-mute) dark:text-[#a89379] font-serif italic">
                  {language === 'ar' ? 'عرض النص الأصلي' : 'Showing original'}
                  {' · '}
                  <button
                    type="button"
                    onClick={() => setViewOriginal(false)}
                    className="underline font-bold not-italic cursor-pointer"
                  >
                    {language === 'ar' ? 'عرض الترجمة' : 'Show translation'}
                  </button>
                </p>
              ) : isTranslating ? (
                <p className="text-[10px] text-(--tx-mute) dark:text-[#a89379] font-serif italic">
                  {language === 'ar' ? 'جارٍ الترجمة…' : 'Translating…'}
                </p>
              ) : translateFailed ? (
                <button
                  type="button"
                  onClick={() => {
                    autoTranslateStarted.current = false;
                    setTranslateFailed(false);
                    doTranslate();
                  }}
                  className="text-[11px] font-serif font-bold text-(--ac-gold-tx) hover:underline cursor-pointer"
                >
                  {language === 'ar' ? 'فشلت الترجمة — حاول مجددًا' : 'Translation failed — tap to retry'}
                </button>
              ) : null}
            </div>
          )}
        </div>
      )}

      {/* Video Media */}
      {parsedEmbed ? (
        <div className="w-full aspect-video rounded-2xl overflow-hidden bg-black shadow-lg border border-(--ln-gold)/40 mb-3.5">
          {parsedEmbed.type === 'youtube' || parsedEmbed.type === 'vimeo' || parsedEmbed.type === 'facebook' ? (
            <iframe
              src={parsedEmbed.embedUrl}
              title="Video"
              className="w-full h-full border-0"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
            />
          ) : (
            <video
              src={parsedEmbed.embedUrl}
              controls
              playsInline
              className="w-full h-full object-contain bg-black"
              onPointerDown={(e) => { e.currentTarget.dataset.userInitiated = 'true'; }}
              onTouchStart={(e) => { e.currentTarget.dataset.userInitiated = 'true'; }}
            />
          )}
        </div>
      ) : cleanVideoId ? (
        <div className="relative w-full aspect-video rounded-2xl overflow-hidden bg-black shadow-lg border border-(--ln-gold)/40 mb-3.5 flex items-center justify-center">
          {videoUnavailable ? (
            <div className="absolute inset-0 bg-stone-950 flex flex-col items-center justify-center z-10 p-4 text-center">
              <p className="text-2xl mb-2">🎬</p>
              <p className="text-xs text-(--chip-light) font-serif z-10">
                {language === 'ar' ? 'هذا الفيديو غير متوفر حالياً' : 'This video is currently unavailable'}
              </p>
            </div>
          ) : (
            <>
              {!isVideoLoaded && (
                <div className="absolute inset-0 bg-stone-950 flex flex-col items-center justify-center z-10 p-4 text-center">
                  <img
                    src={`https://${cdnHost}/${cleanVideoId}/thumbnail.jpg`}
                    alt="Video thumbnail"
                    className="absolute inset-0 w-full h-full object-cover opacity-30 filter blur-xs"
                    onError={(e) => {
                      (e.target as HTMLElement).style.display = 'none';
                      setVideoThumbFailed(true);
                    }}
                  />
                  <Sparkles className="w-7 h-7 text-(--ac-gold-tx) animate-spin mb-2 z-10" />
                  <p className="text-xs text-(--chip-light) font-serif z-10">
                    {language === 'ar' ? 'جارٍ تحميل الفيديو...' : 'Loading video stream...'}
                  </p>
                </div>
              )}
              <iframe
                src={`https://iframe.mediadelivery.net/embed/${libraryId}/${cleanVideoId}?autoplay=false&loop=false&muted=false&preload=true&responsive=true`}
                onLoad={() => setIsVideoLoaded(true)}
                className="w-full h-full border-0 relative z-10"
                allow="accelerometer;gyroscope;autoplay;encrypted-media;picture-in-picture;"
                allowFullScreen={true}
                title="Bunny Stream Video"
              />
            </>
          )}
        </div>
      ) : hasGenericVideo && genericVideoSource ? (
        <div className="mb-3.5">
          <BroadcastCard
            videoUrl={genericVideoSource}
            title={postContent || (language === 'ar' ? 'بث الكنيسة' : 'Parish Broadcast')}
            authorName={authorName}
            authorParish={authorParish}
            mediaId={`post-video-${post.id}`}
          />
        </div>
      ) : null}

      {/* Image Media (single photo) */}
      {galleryUrls.length <= 1 && postImage && (!cleanVideoId && !parsedEmbed || rawPost.show_image_with_video) && (
        <div className="rounded-2xl overflow-hidden mb-3.5 border-2 border-(--ln-gold)/40 bg-(--chip-dark)/10 w-full max-h-[500px] flex items-center justify-center shadow-inner">
          <img
            src={postImage}
            alt="Post media"
            loading="lazy"
            className="w-full h-auto max-h-[500px] object-cover rounded-2xl"
            onError={(e) => {
              (e.target as HTMLElement).style.display = 'none';
            }}
          />
        </div>
      )}

      {/* Photo Gallery (multi-photo posts) */}
      {galleryUrls.length > 1 && (!cleanVideoId && !parsedEmbed || rawPost.show_image_with_video) && (
        <div className="grid grid-cols-2 gap-1.5 mb-3.5">
          {galleryUrls.slice(0, 4).map((src, i) => (
            <button
              key={i}
              type="button"
              onClick={() => setLightboxIdx(i)}
              className={`relative overflow-hidden rounded-2xl border-2 border-(--ln-gold)/40 bg-(--chip-dark)/10 cursor-pointer ${
                galleryUrls.length === 3 && i === 0 ? 'col-span-2 h-64' : 'h-44'
              }`}
            >
              <img
                src={src}
                alt="Post photo"
                loading="lazy"
                className="w-full h-full object-cover"
                onError={(e) => {
                  (e.target as HTMLElement).style.display = 'none';
                }}
              />
              {i === 3 && galleryUrls.length > 4 && (
                <span className="absolute inset-0 bg-black/60 text-white flex items-center justify-center font-serif font-bold text-3xl">
                  +{galleryUrls.length - 4}
                </span>
              )}
            </button>
          ))}
        </div>
      )}

      {/* Gallery Lightbox */}
      {lightboxIdx !== null && galleryUrls[lightboxIdx] && (
        <div
          className="fixed inset-0 z-[90] bg-black/90 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setLightboxIdx(null)}
        >
          <img
            src={galleryUrls[lightboxIdx]}
            alt="Post photo"
            className="max-w-full max-h-[85vh] object-contain rounded-xl shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          />
          <button
            type="button"
            onClick={() => setLightboxIdx(null)}
            className="absolute top-4 right-4 p-2 rounded-full bg-white/10 text-white hover:bg-white/25 transition-all cursor-pointer"
            aria-label="Close"
          >
            <X className="w-6 h-6" />
          </button>
          {lightboxIdx > 0 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setLightboxIdx(lightboxIdx - 1);
              }}
              className="absolute left-3 top-1/2 -translate-y-1/2 p-2 rounded-full bg-white/10 text-white hover:bg-white/25 transition-all cursor-pointer"
              aria-label="Previous photo"
            >
              <ChevronLeft className="w-7 h-7" />
            </button>
          )}
          {lightboxIdx < galleryUrls.length - 1 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setLightboxIdx(lightboxIdx + 1);
              }}
              className="absolute right-3 top-1/2 -translate-y-1/2 p-2 rounded-full bg-white/10 text-white hover:bg-white/25 transition-all cursor-pointer"
              aria-label="Next photo"
            >
              <ChevronRight className="w-7 h-7" />
            </button>
          )}
          <span className="absolute bottom-5 left-1/2 -translate-x-1/2 px-3 py-1 rounded-full bg-white/10 text-white font-serif text-sm">
            {lightboxIdx + 1} / {galleryUrls.length}
          </span>
        </div>
      )}

      {/* Audio Media */}
      {hasAudio && audioSource && (
        <div className="mb-3.5">
          <AudioPlayer
            audioUrl={audioSource}
            title={post.text ? post.text.slice(0, 40) + '...' : language === 'ar' ? 'ترتيلة روحية / عظة' : 'Spiritual Chant / Sermon'}
            authorName={post.authorName}
            mediaId={`post-audio-${post.id}`}
          />
        </div>
      )}

      {/* Quoted Sub-Post */}
      {post.quotedPost && (
        <div className="p-3 mb-3.5 rounded-xl bg-(--bg-inset2) dark:bg-[#282019] border border-(--ln-bright)/30 text-xs space-y-1.5 shadow-sm">
          <div
            className="flex items-center gap-2 cursor-pointer hover:opacity-80"
            onClick={() =>
              onSelectUser?.({
                name: post.quotedPost!.authorName,
                avatar: post.quotedPost!.authorAvatar,
                parish: post.quotedPost!.authorParish,
              })
            }
          >
            <img
              src={post.quotedPost.authorAvatar}
              alt={post.quotedPost.authorName}
              className="w-5 h-5 rounded-full object-cover border border-(--ln-bright)"
            />
            <span className="font-bold text-(--tx-head) dark:text-(--ac-gold-tx) hover:underline">
              {post.quotedPost.authorName}
            </span>
            <ClergyBadge role={(post.quotedPost as any)?.author_role} />
            <span className="text-[10px] text-(--tx-soft) dark:text-[#a89379]">
              • {post.quotedPost.authorParish}
            </span>
          </div>
          <p className="text-(--tx-body) dark:text-(--chip-light) italic pl-7 rtl:pl-0 rtl:pr-7">
            "{post.quotedPost.text}"
          </p>
        </div>
      )}

      {/* Likes Preview & Interaction Header */}
      <div className="flex items-center justify-between pt-2.5 pb-1 px-1 text-[11px] text-(--tx-soft) dark:text-(--ac-gold-tx) border-t border-(--ln-bright)/15">
        <ReactionSummary
          counts={postReactions.counts}
          total={postReactions.total}
          myEmoji={postReactions.myEmoji}
          language={language}
          onOpen={() => setShowReactorsModal(true)}
        />

        <div className="flex items-center gap-3 text-(--tx-soft) dark:text-[#a89379]">
          {(post.commentsCount || 0) > 0 && (
            <button
              type="button"
              onClick={onToggleComments}
              className="hover:underline cursor-pointer hover:text-(--tx-head) dark:hover:text-[#e6d5b8] transition-colors"
            >
              {post.commentsCount} {language === 'ar' ? 'تعليق' : post.commentsCount === 1 ? 'comment' : 'comments'}
            </button>
          )}
          {(post.resharesCount || 0) > 0 && (
            <span className="hidden sm:inline">
              {post.resharesCount} {language === 'ar' ? 'مشاركة' : post.resharesCount === 1 ? 'reshare' : 'reshares'}
            </span>
          )}
        </div>
      </div>

      {/* Action Toolbar */}
      <div className="flex items-center justify-between pt-2 border-t border-(--ln-bright)/20 text-xs">
        <button
          type="button"
          onClick={handleReactClick}
          onMouseDown={longPress.onMouseDown}
          onMouseUp={longPress.onMouseUp}
          onMouseLeave={longPress.onMouseLeave}
          onTouchStart={longPress.onTouchStart}
          onTouchEnd={longPress.onTouchEnd}
          onTouchMove={longPress.onTouchMove}
          onContextMenu={(e) => e.preventDefault()}
          style={{ WebkitTouchCallout: 'none' } as React.CSSProperties}
          className={`relative flex-1 flex items-center justify-center gap-1.5 py-2 px-2 rounded-xl transition-all cursor-pointer select-none active:scale-95 ${
            postReactions.myEmoji
              ? 'bg-rose-50 dark:bg-rose-950/30 text-red-600 font-bold border border-rose-200 dark:border-rose-900/40 shadow-xs'
              : 'text-(--tx-soft) hover:text-red-600 hover:bg-(--bg-inset) dark:hover:bg-[#282019]'
          }`}
          title={language === 'ar' ? 'اضغط مطولاً لاختيار تفاعل' : 'Press and hold to pick a reaction'}
        >
          {postReactions.myEmoji ? (
            <span className="text-base leading-none">{postReactions.myEmoji}</span>
          ) : (
            <Heart className="w-4 h-4 transition-transform group-hover:scale-110" />
          )}
          <span className="font-serif font-semibold">
            {postReactions.myEmoji
              ? reactionLabel(postReactions.myEmoji, language)
              : language === 'ar' ? 'تبارك' : 'Bless'}
          </span>
          {postReactions.total > 0 && (
            <span className="text-[11px] font-bold opacity-90">({postReactions.total})</span>
          )}
        </button>
        {pickerOpen && (
          <ReactionPopup
            myEmoji={postReactions.myEmoji}
            language={language}
            anchorRect={pickerRect}
            onPick={(e) => void postReactions.pickEmoji(e)}
            onClose={() => setPickerOpen(false)}
          />
        )}

        <button
          type="button"
          onClick={onToggleComments}
          className={`flex-1 flex items-center justify-center gap-1.5 py-2 px-2 rounded-xl transition-colors cursor-pointer select-none ${
            isCommentsOpen
              ? 'bg-(--bg-inset) dark:bg-[#282019] text-(--tx-strong) dark:text-[#f5ebd9] font-bold'
              : 'text-(--tx-soft) hover:text-(--tx-head) hover:bg-(--bg-inset) dark:hover:bg-[#282019]'
          }`}
          title={language === 'ar' ? 'التأملات والتعليقات' : 'Reflections & Comments'}
        >
          <MessageCircle className="w-4 h-4 text-(--ac-bright-tx)" />
          <span className="font-serif font-semibold">{language === 'ar' ? 'تعليق' : 'Comment'}</span>
          {(post.commentsCount || 0) > 0 && (
            <span className="text-[11px] opacity-80">({post.commentsCount})</span>
          )}
        </button>

        <button
          type="button"
          onClick={() => onReshare(post)}
          className="flex-1 flex items-center justify-center gap-1.5 py-2 px-2 rounded-xl text-(--tx-soft) hover:text-(--tx-head) hover:bg-(--bg-inset) dark:hover:bg-[#282019] transition-colors cursor-pointer select-none"
          title={language === 'ar' ? 'إعادة مشاركة في الخلاصة' : 'Reshare to Feed'}
        >
          <Repeat className="w-4 h-4 text-(--ac-bright-tx)" />
          <span className="font-serif font-semibold hidden sm:inline">
            {language === 'ar' ? 'مشاركة' : 'Reshare'}
          </span>
          {(post.resharesCount || 0) > 0 && (
            <span className="text-[11px] opacity-80">({post.resharesCount})</span>
          )}
        </button>

        {onOpenMessengerWithUser && (
          <button
            type="button"
            onClick={() => onOpenMessengerWithUser(post.authorId || post.authorName)}
            className="p-2 rounded-xl text-(--tx-soft) hover:text-(--tx-strong) hover:bg-(--bg-inset) dark:hover:bg-[#282019] transition-colors cursor-pointer"
            title={language === 'ar' ? 'رسالة خاصة' : 'Direct Message'}
          >
            <MessageSquare className="w-4 h-4 text-(--ac-bronze-tx)" />
          </button>
        )}

        <button
          type="button"
          onClick={async () => {
            const shareUrl = `https://orthodoxconnect.live/post/${post.id}`;
            const shareText = post.content ? String(post.content).slice(0, 280) : 'OrthodoxConnect';
            // One share path for web + native (utils/share): inside the app
            // the WebView has no navigator.share, so the old inline code
            // silently fell back to copying the link — Hany only ever saw
            // "Copied." instead of the Android share sheet. shareContent
            // uses the Capacitor Share plugin on native (native sheet),
            // keeps the picture-card navigator.share on the web, and only
            // copies as the last resort.
            let shareImg: Blob | null = null;
            try {
              shareImg = await buildPostShareImage(post);
            } catch { /* text-only share */ }
            await shareContent({ title: 'OrthodoxConnect', text: shareText, url: shareUrl, imageBlob: shareImg });
          }}
          className="p-2 text-(--tx-soft) hover:text-(--tx-head) hover:bg-(--bg-inset) dark:hover:bg-[#282019] rounded-xl transition-colors cursor-pointer"
          title={language === 'ar' ? 'مشاركة المنشور' : 'Share post'}
        >
          <Share2 className="w-4 h-4" />
        </button>
      </div>

      {/* Comments Section */}
      {isCommentsOpen && (
        <div className="mt-3.5 pt-3.5 border-t border-(--ln-bright)/20 space-y-3">
          <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
            {formattedComments.length === 0 ? (
              <div className="text-center py-4 text-(--tx-soft) dark:text-[#a89379] italic text-xs">
                {language === 'ar'
                  ? 'لم تتم مشاركة أي تأملات بعد. كن أول من يشارك أفكاره!'
                  : 'No reflections shared yet. Be the first to share your thoughts!'}
              </div>
            ) : (
              formattedComments.map((comm) => {
                const isCommentAuthor =
                  Boolean(currentProfile?.id && comm.user_id && currentProfile.id === comm.user_id) ||
                  Boolean(currentProfile?.full_name && comm.author_name === currentProfile.full_name);
                const canDelete = isCommentAuthor || isSuperAdminOrAuthor;

                return (
                  <div key={comm.id} className="flex items-start gap-2.5 group">
                    <img
                      src={comm.author_avatar || comm.authorAvatar || 'https://orthodoxconnect.live/launchericon-512x512.png'}
                      alt={comm.author_name || comm.authorName || 'User'}
                      className="w-8 h-8 rounded-full object-cover border border-(--ln-gold)/40 mt-0.5 shrink-0 cursor-pointer"
                      onClick={() =>
                        onSelectUser?.({
                          id: comm.user_id || comm.userId,
                          name: comm.author_name || comm.authorName || 'Parishioner',
                          avatar: comm.author_avatar || comm.authorAvatar || '',
                          parish: 'Orthodox Church',
                        })
                      }
                    />
                    <div className="flex-1 min-w-0">
                      <div className="p-3 rounded-2xl bg-(--bg-inset2) dark:bg-[#282019] border border-(--ln-bright)/20 shadow-xs inline-block max-w-full">
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <span
                            className="font-black text-xs text-slate-900 dark:text-[#f5ebd9] hover:underline cursor-pointer font-serif"
                            onClick={() =>
                              onSelectUser?.({
                                id: comm.user_id || comm.userId,
                                name: comm.author_name || comm.authorName || 'Parishioner',
                                avatar: comm.author_avatar || comm.authorAvatar || '',
                                parish: 'Orthodox Church',
                              })
                            }
                          >
                            {comm.author_name || comm.authorName || (language === 'ar' ? 'عضو الرعية' : 'Orthodox Parishioner')}
                          </span>
                          <ClergyBadge role={(comm as any).author_role} />
                          <span className="text-[10px] text-(--tx-soft) dark:text-[#a89379]">
                            <TimeAgo dateString={comm.created_at || comm.createdAt || ''} />
                          </span>
                        </div>
                        <p className="text-xs text-(--tx-body) dark:text-(--chip-light) whitespace-pre-line break-words">
                          {renderCommentText(comm.content, (comm as any).mentions)}
                        </p>
                      </div>

                      <div className="flex items-center gap-3 pl-2 rtl:pl-0 rtl:pr-2 pt-1 text-[10px] text-(--tx-soft) dark:text-[#a89379]">
                        {!String(comm.id).startsWith('temp-') && !String(comm.id).startsWith('comm-fallback-') && (
                          <CommentReactions
                            targetId={String(comm.id)}
                            initialCounts={(comm as any).reaction_counts}
                            initialMyEmoji={(comm as any).my_emoji}
                            profile={currentProfile}
                            language={language}
                          />
                        )}
                        {canDelete && onDeleteComment && (
                          <button
                            type="button"
                            onClick={() => onDeleteComment(post.id, comm.id)}
                            className="hover:text-red-600 transition-colors flex items-center gap-1 cursor-pointer font-medium"
                            title={t('delete')}
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>{t('delete')}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            onOpenReport('comment', comm.id, comm.author_name || 'Member', comm.content)
                          }
                          className="hover:text-amber-700 transition-colors flex items-center gap-1 cursor-pointer opacity-0 group-hover:opacity-100"
                          title={t('report')}
                        >
                          <Flag className="w-3 h-3" />
                          <span>{t('report')}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <form onSubmit={handleCommentSubmit} className="flex items-center gap-2 pt-1.5">
            <img
              src={currentProfile?.avatar_url || 'https://orthodoxconnect.live/launchericon-512x512.png'}
              alt="You"
              className="w-8 h-8 rounded-full object-cover border border-(--ln-gold) shrink-0"
            />
            <div className="flex-1 relative flex items-center">
              {mentionOpen && mentionCandidates.length > 0 && (
                <div className="absolute bottom-full mb-1.5 left-0 right-0 bg-[#fffdfa] dark:bg-[#241c14] border border-(--ln-gold)/40 rounded-xl shadow-xl z-30 max-h-56 overflow-y-auto">
                  {mentionCandidates.map((person, idx) => (
                    <button
                      key={person.id}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        pickMention(person);
                      }}
                      onMouseEnter={() => setMentionIndex(idx)}
                      className={`w-full flex items-center gap-2 px-3 py-2 text-left rtl:text-right cursor-pointer ${
                        idx === mentionIndex ? 'bg-(--bg-inset2) dark:bg-[#2e2418]' : ''
                      }`}
                    >
                      <img
                        src={person.avatar || 'https://orthodoxconnect.live/launchericon-512x512.png'}
                        alt=""
                        className="w-6 h-6 rounded-full object-cover border border-(--ln-gold)/40 shrink-0"
                      />
                      <span className="text-xs font-semibold text-(--tx-body) dark:text-[#f5ebd9] truncate">
                        {person.name}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              <input
                ref={commentInputRef}
                type="text"
                value={commentInput}
                onChange={handleCommentInputChange}
                onKeyDown={handleCommentKeyDown}
                placeholder={
                  language === 'ar'
                    ? 'اكتب تأملاً... (@ لذكر شخص)'
                    : 'Write a reflection... (@ to mention someone)'
                }
                className="w-full pl-3 pr-10 rtl:pl-10 rtl:pr-3 py-2 rounded-xl bg-(--bg-inset2) dark:bg-[#282019] border border-(--ln-bright)/30 text-xs text-(--tx-body) dark:text-[#f5ebd9] placeholder-(--tx-soft)/60 focus:outline-none focus:border-(--ln-bright) focus:ring-1 focus:ring-(--ac-bright)/50"
              />
              <button
                type="submit"
                disabled={!commentInput.trim()}
                className="absolute right-1.5 rtl:right-auto rtl:left-1.5 p-1.5 rounded-lg bg-gradient-to-r from-(--ac-gold) to-(--ac-bronze-dk) hover:from-(--bg-deep) hover:to-(--ac-gold) disabled:opacity-30 disabled:cursor-not-allowed text-(--tx-ink) cursor-pointer shadow-xs transition-all rtl:rotate-180"
                title={t('send')}
              >
                <Send className="w-3.5 h-3.5" />
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Reactions Modal — who reacted, with their emoji */}
      {showReactorsModal && (
        <ReactorsModal
          targetType="post"
          targetId={post.id}
          total={postReactions.total}
          language={language}
          onClose={() => setShowReactorsModal(false)}
          onSelectUser={onSelectUser}
        />
      )}
    </div>
  );
};
