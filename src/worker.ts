/**
 * Cloudflare Worker API for OrthodoxConnect
 * 100% Cloudflare Workers + Cloudflare D1 SQLite Engine
 * Handles Authentication, Posts, Profiles, Messages, Stories, Events,
 * Live Streams, Moderation Reports, Notifications, Bunny Stream, and Books Library.
 */

import {
  getTodayCommemoration,
  getFastingInfo,
  getUpcomingFeastsFrom,
  getCopticDate,
} from './utils/liturgicalEngine';
import { SYNAX_TITLES } from './synaxTitles';

export interface D1PreparedStatement {
  bind(...values: any[]): D1PreparedStatement;
  first<T = unknown>(colName?: string): Promise<T | null>;
  run<T = unknown>(): Promise<{ success: boolean; results?: T[]; meta: any }>;
  all<T = unknown>(): Promise<{ results: T[]; success: boolean; meta: any }>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  dump(): Promise<ArrayBuffer>;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<{ results: T[] }[]>;
  exec(query: string): Promise<{ count: number; duration: number }>;
}

export interface ExecutionContext {
  waitUntil(promise: Promise<any>): void;
  passThroughOnException(): void;
}

export interface ScheduledEvent {
  cron: string;
  scheduledTime: number;
}

export interface Env {
  DB: D1Database;
  AI?: { run(model: string, input: any): Promise<any> };
  BUNNY_LIBRARY_ID?: string;
  BUNNY_API_KEY?: string;
  BUNNY_STREAM_API_KEY?: string;
  BUNNY_CDN_HOST?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  GEMINI_API_KEY?: string;
  // Service key letting the daily-verse mailer read member emails after the
  // public profile endpoints stop exposing them. Set in the Worker dashboard.
  MEMBER_LIST_KEY?: string;
}

// Built-in fallback for the member-list service key (2026-10-22): the
// dashboard variable exists but the deployed Worker does not receive it, so
// the mailer key is also carried in code. The dashboard value wins when set.
const MEMBER_LIST_KEY_FALLBACK = '7d98d212ef52ddbf63acec650353fd029cdc326951ae7a2a';

function memberListKeyMatches(env: Env, provided: string | null): boolean {
  const expected =
    typeof env.MEMBER_LIST_KEY === 'string' && env.MEMBER_LIST_KEY.length > 0
      ? env.MEMBER_LIST_KEY
      : MEMBER_LIST_KEY_FALLBACK;
  return !!provided && provided === expected;
}

export interface D1PostRow {
  id: string;
  content: string;
  video_id: string | null;
  author_id: string | null;
  author_name: string | null;
  author_parish: string | null;
  author_avatar: string | null;
  image_url: string | null;
  images?: string | null;
  image_urls?: string[];
  group_id: string | null;
  likes_count: number;
  comments_count: number;
  reshares_count: number;
  created_at: string;
}

export interface D1ProfileRow {
  id: string;
  email: string | null;
  password_hash: string | null;
  full_name: string;
  parish: string;
  bio: string | null;
  avatar_url: string | null;
  role: string;
  is_banned: number;
  created_at: string;
  updated_at: string;
  last_seen?: string | null;
}

export interface D1SessionRow {
  id: string;
  user_id: string;
  token: string;
  expires_at: string;
  created_at: string;
}

export interface D1NotificationRow {
  id: string;
  recipient_id: string | null;
  actor_id: string | null;
  actor_name: string | null;
  actor_avatar: string | null;
  type: string;
  title: string | null;
  body: string | null;
  post_id: string | null;
  link: string | null;
  is_read: number;
  created_at: string;
}

export interface D1BookRow {
  id: string;
  title_ar: string;
  title_en: string | null;
  author_ar: string;
  author_en: string | null;
  category: string;
  cover_image_url: string | null;
  file_url: string;
  description: string | null;
  created_at: string;
}

// Pope Shenouda III readable book collection — 82 books with verified HTTP 200 URLs.
// Generated 2026-09-30. Sources: library.awtar-alsama.com (A), st-takla.org (T), frantoniosfahmy.com (F).
// IDs: shenouda-001 .. shenouda-082. INSERT OR IGNORE makes seeding idempotent.
const SHENOUDA_BOOKS: Array<[string, string, string, string]> = [
  // [id, title_ar, title_en, file_url] — author/category/description are fixed below
  ["shenouda-001", "آدم وحواء، قايين وهابيل", "Adam and Eve, Cain and Abel", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D8%AF%D9%85%20%D9%88%D8%AD%D9%88%D8%A7%D8%A1.pdf"],
  ["shenouda-002", "الوجود مع الله", "Being with God", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D9%88%D8%AC%D9%88%D8%AF%20%D9%85%D8%B9%20%D8%A7%D9%84%D9%84%D9%87%202.pdf"],
  ["shenouda-003", "الهدوء", "Calmness", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D9%87%D8%AF%D9%88%D8%A1%20-%20%D8%A7%D9%84%D8%A8%D8%A7%D8%A8%D8%A7%20%D8%B4%D9%86%D9%88%D8%AF%D8%A9%20%D8%A7%D9%84%D8%AB%D8%A7%D9%84%D8%AB.pdf"],
  ["shenouda-004", "معالم الطريق الروحي", "Characteristics of the Spiritual Path", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%83%D8%AA%D8%A7%D8%A8-%D9%85%D8%B9%D8%A7%D9%84%D9%85-%D8%A7%D9%84%D8%B7%D8%B1%D9%8A%D9%82-%D8%A7%D9%84%D8%B1%D9%88%D8%AD%D9%8A.pdf"],
  ["shenouda-005", "منهج روحي متكامل في رومية 12", "A Complete Spiritual Curriculum (Romans 12)", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%B1%D9%88%D9%85%D9%8A%D8%A9-12.pdf"],
  ["shenouda-006", "تأملات في الميلاد", "Contemplations on Christmas", "https://archive.org/download/20250611_20250611_0747/%D8%AA%D8%A7%D9%85%D9%84%D8%A7%D8%AA%20%D9%81%D9%89%20%D8%A7%D9%84%D9%85%D9%8A%D9%84%D8%A7%D8%AF.pdf"],
  ["shenouda-007", "تأملات في مزامير وقطع النوم", "Contemplations on the Prayer Before Sleeping", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%AA%D8%A3%D9%85%D9%84%D8%A7%D8%AA-%D9%81%D9%8A-%D9%85%D8%B2%D8%A7%D9%85%D9%8A%D8%B1-%D9%88%D9%82%D8%B7%D8%B9-%D8%A7%D9%84%D9%86%D9%88%D9%85.pdf"],
  ["shenouda-008", "تأملات في صلاة الشكر والمزمور الخمسين", "Contemplations on the Prayer of Thanksgiving and Psalm 50", "https://archive.org/download/20250611_20250611_0747/%D8%B5%D9%84%D8%A7%D8%A9-%D8%A7%D9%84%D8%B4%D9%83%D8%B1-%D9%88%D8%A7%D9%84%D9%85%D8%B2%D9%85%D9%88%D8%B1-%D8%A7%D9%84%D8%AE%D9%85%D8%B3%D9%8A%D9%86.pdf"],
  ["shenouda-009", "تأملات في القيامة", "Contemplations on the Resurrection", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%AA%D8%A3%D9%85%D9%84%D8%A7%D8%AA-%D9%81%D9%8A-%D8%A7%D9%84%D9%82%D9%8A%D8%A7%D9%85%D8%A9.pdf"],
  ["shenouda-010", "الوصايا العشر ج1", "Contemplations on the Ten Commandments, Vol. I", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%A7%D9%84%D9%88%D8%B5%D8%A7%D9%8A%D8%A7-%D8%A7%D9%84%D8%B9%D8%B4%D8%B1-%D8%A7%D9%84%D8%A3%D8%B1%D8%A8%D8%B9-%D9%88%D8%B5%D8%A7%D9%8A%D8%A7-%D8%A7%D9%84%D8%A3%D9%88%D9%84%D9%89.pdf"],
  ["shenouda-011", "الوصايا العشر ج2", "Contemplations on the Ten Commandments, Vol. II", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%A7%D9%84%D9%88%D8%B5%D8%A7%D9%8A%D8%A7-%D8%A7%D9%84%D8%B9%D8%B4%D8%B1-%D8%A3%D9%83%D8%B1%D9%85-%D8%A3%D8%A8%D8%A7%D9%83-%D9%88%D8%A3%D9%85%D9%83.pdf"],
  ["shenouda-012", "الوصايا العشر ج3", "Contemplations on the Ten Commandments, Vol. III", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%A7%D9%84%D9%88%D8%B5%D8%A7%D9%8A%D8%A7-%D8%A7%D9%84%D8%B9%D8%B4%D8%B1-%D9%84%D8%A7-%D8%AA%D9%82%D8%AA%D9%84.pdf"],
  ["shenouda-013", "الوصايا العشر ج4", "Contemplations on the Ten Commandments, Vol. IV", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%A7%D9%84%D9%88%D8%B5%D8%A7%D9%8A%D8%A7-%D8%A7%D9%84%D8%B9%D8%B4%D8%B1-%D8%A7%D9%84%D9%88%D8%B5%D8%A7%D9%8A%D8%A7-%D8%A7%D9%84%D8%A3%D8%B1%D8%A8%D8%B9%D8%A9-%D8%A7%D9%84%D8%A3%D8%AE%D9%8A%D8%B1%D8%A9.pdf"],
  ["shenouda-014", "قانون الإيمان", "The Creed", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%82%D8%A7%D9%86%D9%88%D9%86-%D8%A7%D9%84%D8%A5%D9%8A%D9%85%D8%A7%D9%86.pdf"],
  ["shenouda-015", "حروب الشياطين", "Diabolic Warfare", "https://archive.org/download/20250611_20250611_0747/%D8%AD%D8%B1%D9%88%D8%A8%20%D8%A7%D9%84%D8%B4%D9%8A%D8%B7%D8%A7%D9%86%20%D8%AC1.pdf"],
  ["shenouda-016", "التلمذة", "Discipleship", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D8%AA%D9%84%D9%85%D8%B0%D8%A9.pdf"],
  ["shenouda-017", "خبرات في الحياة ج1", "Experiences in Life, Vol. I", "https://archive.org/download/20250611_20250611_0747/%D8%AE%D8%A8%D8%B1%D8%A7%D8%AA%20%D9%81%D9%89%20%D8%A7%D9%84%D8%AD%D9%8A%D8%A7%D8%A9.pdf"],
  ["shenouda-018", "خبرات في الحياة ج2", "Experiences in Life, Vol. II", "https://archive.org/download/20250611_20250611_0747/%D8%AE%D8%A8%D8%B1%D8%A7%D8%AA%20%D9%81%D9%89%20%D8%A7%D9%84%D8%AD%D9%8A%D8%A7%D8%A9%20%D8%A7%D9%84%D8%B1%D9%88%D8%AD%D9%8A%D8%A9%20%D8%AC2.pdf"],
  ["shenouda-019", "القمص ميخائيل إبراهيم", "Father Michael Ibrahim", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D9%82%D9%85%D8%B5%20%D9%85%D9%8A%D8%AE%D8%A7%D8%A6%D9%8A%D9%84%20%D8%A7%D8%A8%D8%B1%D8%A7%D9%87%D9%8A%D9%85.pdf"],
  ["shenouda-020", "مخافة الله", "The Fear of God", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%85%D8%AE%D8%A7%D9%81%D8%A9-%D8%A7%D9%84%D9%84%D9%87.pdf"],
  ["shenouda-021", "النعمة", "Grace", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D9%86%D8%B9%D9%85%D8%A9.pdf"],
  ["shenouda-022", "الجمعة العظيمة", "Good Friday", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%AA%D8%A3%D9%85%D9%84%D8%A7%D8%AA-%D9%81%D9%8A-%D8%A7%D9%84%D8%AC%D9%85%D8%B9%D8%A9-%D8%A7%D9%84%D8%B9%D8%B8%D9%8A%D9%85%D8%A9.pdf"],
  ["shenouda-023", "الأسرة الروحية السعيدة", "The Happy Spiritual Family", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D8%A7%D8%B3%D8%B1%D8%A9%20%D8%A7%D9%84%D8%B1%D9%88%D8%AD%D9%8A%D8%A9%20%D8%A7%D9%84%D8%B3%D8%B9%D9%8A%D8%AF%D8%A9.pdf"],
  ["shenouda-024", "بدعة الخلاص في لحظة", "The Heresy of Salvation in a Moment", "https://archive.org/download/20250611_20250611_0747/%D8%A8%D8%AF%D8%B9%D8%A9%20%D8%A7%D9%84%D8%AE%D9%84%D8%A7%D8%B5%20%D9%81%D9%89%20%D9%84%D8%AD%D8%B8%D8%A9.pdf"],
  ["shenouda-025", "خميس العهد", "Holy Thursday", "https://archive.org/download/20250611_20250611_0747/%D8%AE%D9%85%D9%8A%D8%B3%20%D8%A7%D9%84%D8%B9%D9%87%D8%AF.pdf"],
  ["shenouda-026", "أسبوع الآلام", "Holy Week", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%AA%D8%A3%D9%85%D9%84%D8%A7%D8%AA-%D9%81%D9%8A-%D8%A3%D8%B3%D8%A8%D9%88%D8%B9-%D8%A7%D9%84%D8%A7%D9%84%D8%A7%D9%85.pdf"],
  ["shenouda-027", "الغيرة المقدسة", "The Holy Zeal", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%A7%D9%84%D8%BA%D9%8A%D8%B1%D8%A9-%D8%A7%D9%84%D9%85%D9%82%D8%AF%D8%B3%D8%A9-%D8%A7%D9%84%D8%A8%D8%A7%D8%A8%D8%A7-%D8%B4%D9%86%D9%88%D8%AF%D8%A9-%D8%A7%D9%84%D8%AB%D8%A7%D9%84%D8%AB.pdf"],
  ["shenouda-028", "كيف نعامل الأطفال", "How to Deal with Children", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%83%D9%8A%D9%81-%D9%86%D8%B9%D8%A7%D9%85%D9%84-%D8%A7%D9%84%D8%A3%D8%B7%D9%81%D8%A7%D9%84.pdf"],
  ["shenouda-029", "كيف نبدأ عامًا جديدًا", "How to Start a New Year", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%83%D9%8A%D9%81-%D9%86%D8%A8%D8%AF%D8%A3-%D8%B9%D8%A7%D9%85%D8%A7%D9%8B-%D8%AC%D8%AF%D9%8A%D8%AF%D8%A7%D9%8B.pdf"],
  ["shenouda-030", "يعقوب ويوسف", "Jacob and Joseph", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%AA%D8%A3%D9%85%D9%84%D8%A7%D8%AA-%D9%81%D9%8A-%D8%AD%D9%8A%D8%A7%D8%A9-%D8%A7%D9%84%D9%82%D8%AF%D9%8A%D8%B3%D9%8A%D9%86-%D9%8A%D8%B9%D9%82%D9%88%D8%A8-%D9%88%D9%8A%D9%88%D8%B3%D9%81.pdf"],
  ["shenouda-031", "يونان النبي", "Jonah the Prophet", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%AA%D8%A3%D9%85%D9%84%D8%A7%D8%AA-%D9%81%D9%8A-%D8%B3%D9%81%D8%B1-%D9%8A%D9%88%D9%86%D8%A7%D9%86-%D8%A7%D9%84%D9%86%D8%A8%D9%8A.pdf"],
  ["shenouda-032", "إدانة الآخرين", "Judging Others", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%83%D8%AA%D8%A7%D8%A8-%D8%A5%D8%AF%D8%A7%D9%86%D8%A9-%D8%A7%D9%84%D8%A7%D8%AE%D8%B1%D9%8A%D9%86.pdf"],
  ["shenouda-033", "حياة الإيمان", "The Life of Faith", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%AD%D9%8A%D8%A7%D8%A9-%D8%A7%D9%84%D8%A5%D9%8A%D9%85%D8%A7%D9%86.pdf"],
  ["shenouda-034", "حياة الرجاء", "The Life of Hope", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D8%B1%D8%AC%D8%A7%D8%A1.pdf"],
  ["shenouda-035", "حياة داود", "The Life of David", "https://archive.org/download/20250611_20250611_0747/%D8%AA%D8%A3%D9%85%D9%84%D8%A7%D8%AA-%D9%81%D9%89-%D8%AD%D9%8A%D8%A7%D8%A9-%D8%AF%D8%A7%D9%88%D8%AF-%D8%A7%D9%84%D9%86%D8%A8%D9%89.pdf"],
  ["shenouda-036", "حياة التواضع والوداعة", "The Life of Humility and Meekness", "https://archive.org/download/20250611_20250611_0747/%D8%AD%D9%8A%D8%A7%D8%A9%20%D8%A7%D9%84%D8%AA%D9%88%D8%A7%D8%B6%D8%B9%20%D8%A7%D9%84%D9%88%D8%AF%D8%A7%D8%B9%D8%A9.pdf"],
  ["shenouda-037", "حياة التوبة والنقاوة", "The Life of Repentance and Purity", "https://archive.org/download/20250611_20250611_0747/%D8%AD%D9%8A%D8%A7%D8%A9%20%D8%A7%D9%84%D8%AA%D9%88%D8%A8%D8%A9%20%D9%88%D8%A7%D9%84%D9%86%D9%82%D8%A7%D9%88%D8%A9.pdf"],
  ["shenouda-038", "حياة الشكر", "The Life of Thanksgiving", "https://archive.org/download/20250611_20250611_0747/%D8%AD%D9%8A%D8%A7%D8%A9%20%D8%A7%D9%84%D8%B4%D9%83%D8%B1.pdf"],
  ["shenouda-039", "حياة الفضيلة والبر", "The Life of Virtues and Righteousness", "https://archive.org/download/20250611_20250611_0747/%D8%AD%D9%8A%D8%A7%D8%A9%20%D8%A7%D9%84%D9%81%D8%B6%D9%8A%D9%84%D8%A9%20%D9%88%D8%A7%D9%84%D8%A8%D8%B1.pdf"],
  ["shenouda-040", "المحبة قمة الفضائل", "Love: Summit of Virtues", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D9%85%D8%AD%D8%A8%D8%A9.pdf"],
  ["shenouda-041", "سنوات مع أسئلة الناس ج1", "Many Years With the Questions of People, Part I", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D8%B3%D8%A6%D9%84%D8%A9%20%D8%A7%D9%84%D9%86%D8%A7%D8%B3%20%D8%AC1.pdf"],
  ["shenouda-042", "سنوات مع أسئلة الناس ج2", "Many Years With the Questions of People, Part II", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D8%B3%D8%A6%D9%84%D8%A9%20%D8%A7%D9%84%D9%86%D8%A7%D8%B3%20%D8%AC2.pdf"],
  ["shenouda-043", "سنوات مع أسئلة الناس ج3", "Many Years With the Questions of People, Part III", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D8%B3%D8%A6%D9%84%D8%A9%20%D8%A7%D9%84%D9%86%D8%A7%D8%B3%20%D8%AC3.pdf"],
  ["shenouda-044", "سنوات مع أسئلة الناس ج4", "Many Years With the Questions of People, Part IV", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D8%B3%D8%A6%D9%84%D8%A9%20%D8%A7%D9%84%D9%86%D8%A7%D8%B3%20%D8%AC4.pdf"],
  ["shenouda-045", "سنوات مع أسئلة الناس ج5", "Many Years With the Questions of People, Part V", "https://archive.org/download/AAlexandrina-176588/176588_%D8%B3%D9%86%D9%88%D8%A7%D8%AA_%D9%85%D8%B9_%D8%A7%D8%B3%D8%A6%D9%84%D8%A9_%D8%A7%D9%84%D9%86%D8%A7%D8%B3_%3D_So_many_years_with_the_p_people.pdf"],
  ["shenouda-046", "سنوات مع أسئلة الناس ج6", "Many Years With the Questions of People, Part VI", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D8%B3%D8%A6%D9%84%D8%A9%20%D8%A7%D9%84%D9%86%D8%A7%D8%B3%20%D8%AC6.pdf"],
  ["shenouda-047", "سنوات مع أسئلة الناس ج7", "Many Years With the Questions of People, Part VII", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D8%B3%D8%A6%D9%84%D8%A9%20%D8%A7%D9%84%D9%86%D8%A7%D8%B3%20%D8%AC7.pdf"],
  ["shenouda-048", "سنوات مع أسئلة الناس ج8", "Many Years With the Questions of People, Part VIII", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D8%B3%D8%A6%D9%84%D8%A9%20%D8%A7%D9%84%D9%86%D8%A7%D8%B3%20%D8%AC8.pdf"],
  ["shenouda-049", "سنوات مع أسئلة الناس ج9", "Many Years With the Questions of People, Part IX", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D8%B3%D8%A6%D9%84%D8%A9%20%D8%A7%D9%84%D9%86%D8%A7%D8%B3%20%D8%AC9.pdf"],
  ["shenouda-050", "سنوات مع أسئلة الناس ج10", "Many Years With the Questions of People, Part X", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D8%B3%D8%A6%D9%84%D8%A9%20%D8%A7%D9%84%D9%86%D8%A7%D8%B3%2010.pdf"],
  ["shenouda-053", "الزوجة الواحدة", "Monogamy", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%B4%D8%B1%D9%8A%D8%B9%D8%A9-%D8%A7%D9%84%D8%B2%D9%88%D8%AC%D8%A9-%D8%A7%D9%84%D9%88%D8%A7%D8%AD%D8%AF%D8%A9.pdf"],
  ["shenouda-054", "موسى وفرعون", "Moses and Pharaoh", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%88%D9%81%D8%B1%D8%B9%D9%88%D9%86.pdf"],
  ["shenouda-055", "الكهنوت", "The Priesthood", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%A7%D9%84%D9%83%D9%87%D9%86%D9%88%D8%AA.pdf"],
  ["shenouda-056", "المطهر", "Purgatory", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%84%D9%85%D8%A7%D8%B0%D8%A7-%D9%86%D8%B1%D9%81%D8%B6-%D8%A7%D9%84%D9%85%D8%B7%D9%87%D8%B1.pdf"],
  ["shenouda-057", "الرجوع إلى الله", "Return to God", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D8%B1%D8%AC%D9%88%D8%B9%20%D8%A7%D9%84%D9%89%20%D8%A7%D9%84%D9%84%D9%87.pdf"],
  ["shenouda-058", "انطلاق الروح", "The Release of the Spirit", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%86%D8%B7%D9%84%D8%A7%D9%82%20%D8%A7%D9%84%D8%B1%D9%88%D8%AD.pdf"],
  ["shenouda-059", "أيوب الصديق", "The Righteous Job", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%8A%D9%88%D8%A8%20%D8%A7%D9%84%D8%B5%D8%AF%D9%8A%D9%82.pdf"],
  ["shenouda-060", "القديس أنطونيوس", "Saint Anthony", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D9%82%D8%AF%D9%8A%D8%B3%20%D8%A7%D9%86%D8%B7%D9%88%D9%86%D9%8A%D9%88%D8%B3.pdf"],
  ["shenouda-061", "مار مرقس", "Saint Mark", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D9%82%D8%AF%D9%8A%D8%B3%20%D9%85%D8%B1%D9%82%D8%B3%20%D8%A7%D9%84%D8%B1%D8%B3%D9%88%D9%84.pdf"],
  ["shenouda-062", "العظة على الجبل", "The Sermon on the Mountain", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D8%B9%D8%B8%D8%A9%20%D8%B9%D9%84%D9%89%20%D8%A7%D9%84%D8%AC%D8%A8%D9%84.pdf"],
  ["shenouda-063", "كلمات السيد المسيح على الصليب", "The Seven Words of Our Lord on the Cross", "https://archive.org/download/20250611_20250611_0747/%D9%83%D9%84%D9%85%D8%A7%D8%AA%20%D8%A7%D9%84%D8%B3%D9%8A%D8%AF%20%D8%A7%D9%84%D9%85%D8%B3%D9%8A%D8%AD%20%D8%B9%D9%84%D9%89%20%D8%A7%D9%84%D8%B5%D9%84%D9%8A%D8%A8.pdf"],
  ["shenouda-064", "روحانية الصوم", "The Spirituality of Fasting", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%83%D8%AA%D8%A7%D8%A8-%D8%B1%D9%88%D8%AD%D8%A7%D9%86%D9%8A%D8%A9-%D8%A7%D9%84%D8%B5%D9%88%D9%85.pdf"],
  ["shenouda-065", "روحانية الصلاة بالأجبية", "Spirituality of Prayer with the Agbia", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%85%D8%AB%D8%A7%D9%84%D9%8A%D8%A9-%D9%88%D8%B1%D9%88%D8%AD%D8%A7%D9%86%D9%8A%D8%A9-%D8%A7%D9%84%D8%B5%D9%84%D8%A7%D8%A9-%D8%A8%D8%A7%D9%84%D8%A3%D8%AC%D8%A8%D9%8A%D8%A9.pdf"],
  ["shenouda-066", "الوسائط الروحية", "The Spiritual Means", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D9%88%D8%B3%D8%A7%D8%A6%D8%B7%20%D8%A7%D9%84%D8%B1%D9%88%D8%AD%D9%8A%D8%A9%201.pdf"],
  ["shenouda-067", "الإنسان الروحي", "The Spiritual Person", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%A7%D9%84%D8%A5%D9%86%D8%B3%D8%A7%D9%86-%D8%A7%D9%84%D8%B1%D9%88%D8%AD%D9%8A.pdf"],
  ["shenouda-068", "الخدمة الروحية والخادم الروحي ج1", "Spiritual Service and the Spiritual Servant, Vol. I", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D8%AE%D8%AF%D9%85%D8%A9%20%D8%A7%D9%84%D8%B1%D9%88%D8%AD%D9%8A%D8%A9%20%D9%88%D8%A7%D9%84%D8%AE%D8%A7%D8%AF%D9%85%20%D8%A7%D9%84%D8%B1%D9%88%D8%AD%D9%89%20%D8%AC1.pdf"],
  ["shenouda-069", "الخدمة الروحية والخادم الروحي ج3", "Spiritual Service and the Spiritual Servant, Vol. III", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D8%AE%D8%AF%D9%85%D8%A9%20%D8%A7%D9%84%D8%B1%D9%88%D8%AD%D9%8A%D8%A9%20%D9%88%D8%A7%D9%84%D8%AE%D8%A7%D8%AF%D9%85%20%D8%A7%D9%84%D8%B1%D9%88%D8%AD%D9%89%20%D8%AC3.pdf"],
  ["shenouda-070", "السهر الروحي", "Spiritual Vigilance", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%A7%D9%84%D8%B3%D9%87%D8%B1-%D8%A7%D9%84%D8%B1%D9%88%D8%AD%D9%8A.pdf"],
  ["shenouda-071", "الحروب الروحية", "Spiritual Warfare", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%A7%D9%84%D8%AD%D8%B1%D9%88%D8%A8-%D8%A7%D9%84%D8%B1%D9%88%D8%AD%D9%8A%D8%A9.pdf"],
  ["shenouda-072", "الدموع في الحياة الروحية", "Tears", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%A7%D9%84%D8%AF%D9%85%D9%88%D8%B9-%D9%81%D9%8A-%D8%A7%D9%84%D8%AD%D9%8A%D8%A7%D8%A9-%D8%A7%D9%84%D8%B1%D9%88%D8%AD%D9%8A%D8%A9.pdf"],
  ["shenouda-073", "التجربة على الجبل", "Temptation on the Mountain", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D8%AA%D8%AC%D8%B1%D8%A8%D8%A9%20%D8%B9%D9%84%D9%89%20%D8%A7%D9%84%D8%AC%D8%A8%D9%84.pdf"],
  ["shenouda-074", "عشرة مفاهيم", "Ten Concepts", "https://archive.org/download/AAlexandrina-102495/102495_%D8%B9%D8%B4%D8%B1%D8%A9_%D9%85%D9%81%D8%A7%D9%87%D9%8A%D9%85_=_How_to_understand_ten_definitions.pdf"],
  ["shenouda-075", "لك القوة والمجد", "Thine Is the Power and the Glory", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%84%D9%83-%D8%A7%D9%84%D9%82%D9%88%D8%A9-%D9%88%D8%A7%D9%84%D9%85%D8%AC%D8%AF.pdf"],
  ["shenouda-076", "الغضب", "Wrath", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D8%BA%D8%B6%D8%A8.pdf"],
  ["shenouda-077", "ليستجيب لك الرب (مزمور 20)", "Psalm 20: May the Lord Answer You", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%84%D9%8A%D8%B3%D8%AA%D8%AC%D9%8A%D8%A8-%D9%84%D9%83-%D8%A7%D9%84%D8%B1%D8%A8.pdf"],
  ["shenouda-078", "يا رب لماذا (مزمور 3)", "Psalm 3: Lord, How?", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%8A%D8%A7-%D8%B1%D8%A8-%D9%84%D9%85%D8%A7%D8%B0%D8%A7%D8%9F.pdf"],
  ["shenouda-079", "كلمة منفعة ج1", "Words of Spiritual Benefit, Vol. I", "https://archive.org/download/20250611_20250611_0747/%D9%83%D9%84%D9%85%D8%A9%20%D9%85%D9%86%D9%81%D8%B9%D8%A9%201.pdf"],
  ["shenouda-080", "كلمة منفعة ج2", "Words of Spiritual Benefit, Vol. II", "https://archive.org/download/20250611_20250611_0747/%D9%83%D9%84%D9%85%D8%A9%20%D9%85%D9%86%D9%81%D8%B9%D8%A9%202.pdf"],
  ["shenouda-081", "كلمة منفعة ج3", "Words of Spiritual Benefit, Vol. III", "https://archive.org/download/20250611_20250611_0747/%D9%83%D9%84%D9%85%D8%A9%20%D9%85%D9%86%D9%81%D8%B9%D8%A9%203.pdf"],
  ["shenouda-082", "كلمة منفعة ج4", "Words of Spiritual Benefit, Vol. IV", "https://archive.org/download/20250611_20250611_0747/%D9%83%D9%84%D9%85%D8%A9%20%D9%85%D9%86%D9%81%D8%B9%D8%A9%204.pdf"],
];
const SHENOUDA_BOOK_CATEGORIES: Record<string, string> = {
  "shenouda-001": "bible_study", "shenouda-002": "spiritual", "shenouda-003": "spiritual", "shenouda-004": "spiritual",
  "shenouda-005": "bible_study", "shenouda-006": "spiritual", "shenouda-007": "liturgy", "shenouda-008": "liturgy",
  "shenouda-009": "spiritual", "shenouda-010": "bible_study", "shenouda-011": "bible_study", "shenouda-012": "bible_study",
  "shenouda-013": "bible_study", "shenouda-014": "dogmatics", "shenouda-015": "spiritual", "shenouda-016": "spiritual",
  "shenouda-017": "spiritual", "shenouda-018": "spiritual", "shenouda-019": "patristics", "shenouda-020": "spiritual",
  "shenouda-021": "spiritual", "shenouda-022": "liturgy", "shenouda-023": "spiritual", "shenouda-024": "dogmatics",
  "shenouda-025": "liturgy", "shenouda-026": "liturgy", "shenouda-027": "spiritual", "shenouda-028": "spiritual",
  "shenouda-029": "spiritual", "shenouda-030": "bible_study", "shenouda-031": "bible_study", "shenouda-032": "spiritual",
  "shenouda-033": "spiritual", "shenouda-034": "spiritual", "shenouda-035": "bible_study", "shenouda-036": "spiritual",
  "shenouda-037": "spiritual", "shenouda-038": "spiritual", "shenouda-039": "spiritual", "shenouda-040": "spiritual",
  "shenouda-041": "spiritual", "shenouda-042": "spiritual", "shenouda-043": "spiritual", "shenouda-044": "spiritual",
  "shenouda-045": "spiritual", "shenouda-046": "spiritual", "shenouda-047": "spiritual", "shenouda-048": "spiritual",
  "shenouda-049": "spiritual", "shenouda-050": "spiritual", "shenouda-051": "spiritual", "shenouda-052": "spiritual",
  "shenouda-053": "dogmatics", "shenouda-054": "bible_study", "shenouda-055": "dogmatics", "shenouda-056": "dogmatics",
  "shenouda-057": "spiritual", "shenouda-058": "spiritual", "shenouda-059": "bible_study", "shenouda-060": "patristics",
  "shenouda-061": "patristics", "shenouda-062": "bible_study", "shenouda-063": "bible_study", "shenouda-064": "spiritual",
  "shenouda-065": "liturgy", "shenouda-066": "spiritual", "shenouda-067": "spiritual", "shenouda-068": "spiritual",
  "shenouda-069": "spiritual", "shenouda-070": "spiritual", "shenouda-071": "spiritual", "shenouda-072": "spiritual",
  "shenouda-073": "bible_study", "shenouda-074": "spiritual", "shenouda-075": "liturgy", "shenouda-076": "spiritual",
  "shenouda-077": "bible_study", "shenouda-078": "bible_study", "shenouda-079": "spiritual", "shenouda-080": "spiritual",
  "shenouda-081": "spiritual", "shenouda-082": "spiritual",
};
async function seedShenoudaBooks(db: D1Database): Promise<void> {
  try {
    // Cold-start speed (2026-10-02): the 80-book seed plus 4 follow-up
    // batches are one-time work. If the first book exists, all of it
    // already ran — skip the 5 round trips.
    try {
      const chk: any = await db.prepare(`SELECT 1 AS one FROM books WHERE id = 'shenouda-001' LIMIT 1`).all();
      if ((((chk && chk.results) || [])[0] || {}).one) return;
    } catch (e) { /* books table missing: fall through and seed */ }
    const stmts = SHENOUDA_BOOKS.map(([id, titleAr, titleEn, fileUrl]) =>
      db.prepare(`INSERT OR IGNORE INTO books (id, title_ar, title_en, author_ar, author_en, category, file_url, description) VALUES (?, ?, ?, 'البابا شنودة الثالث', 'Pope Shenouda III', 'shenouda', ?, '')`).bind(id, titleAr, titleEn, fileUrl)
    );
    await db.batch(stmts);
    // 2026-09-30: direct PDF URLs replace external library pages (per Hany: PDFs only).
    const SHENOUDA_PDF_URLS: Array<[string, string]> = [
      ["shenouda-001", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D8%AF%D9%85%20%D9%88%D8%AD%D9%88%D8%A7%D8%A1.pdf"],
      ["shenouda-002", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D9%88%D8%AC%D9%88%D8%AF%20%D9%85%D8%B9%20%D8%A7%D9%84%D9%84%D9%87%202.pdf"],
      ["shenouda-003", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D9%87%D8%AF%D9%88%D8%A1%20-%20%D8%A7%D9%84%D8%A8%D8%A7%D8%A8%D8%A7%20%D8%B4%D9%86%D9%88%D8%AF%D8%A9%20%D8%A7%D9%84%D8%AB%D8%A7%D9%84%D8%AB.pdf"],
      ["shenouda-004", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%83%D8%AA%D8%A7%D8%A8-%D9%85%D8%B9%D8%A7%D9%84%D9%85-%D8%A7%D9%84%D8%B7%D8%B1%D9%8A%D9%82-%D8%A7%D9%84%D8%B1%D9%88%D8%AD%D9%8A.pdf"],
      ["shenouda-005", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%B1%D9%88%D9%85%D9%8A%D8%A9-12.pdf"],
      ["shenouda-006", "https://archive.org/download/20250611_20250611_0747/%D8%AA%D8%A7%D9%85%D9%84%D8%A7%D8%AA%20%D9%81%D9%89%20%D8%A7%D9%84%D9%85%D9%8A%D9%84%D8%A7%D8%AF.pdf"],
      ["shenouda-007", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%AA%D8%A3%D9%85%D9%84%D8%A7%D8%AA-%D9%81%D9%8A-%D9%85%D8%B2%D8%A7%D9%85%D9%8A%D8%B1-%D9%88%D9%82%D8%B7%D8%B9-%D8%A7%D9%84%D9%86%D9%88%D9%85.pdf"],
      ["shenouda-008", "https://archive.org/download/20250611_20250611_0747/%D8%B5%D9%84%D8%A7%D8%A9-%D8%A7%D9%84%D8%B4%D9%83%D8%B1-%D9%88%D8%A7%D9%84%D9%85%D8%B2%D9%85%D9%88%D8%B1-%D8%A7%D9%84%D8%AE%D9%85%D8%B3%D9%8A%D9%86.pdf"],
      ["shenouda-009", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%AA%D8%A3%D9%85%D9%84%D8%A7%D8%AA-%D9%81%D9%8A-%D8%A7%D9%84%D9%82%D9%8A%D8%A7%D9%85%D8%A9.pdf"],
      ["shenouda-010", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%A7%D9%84%D9%88%D8%B5%D8%A7%D9%8A%D8%A7-%D8%A7%D9%84%D8%B9%D8%B4%D8%B1-%D8%A7%D9%84%D8%A3%D8%B1%D8%A8%D8%B9-%D9%88%D8%B5%D8%A7%D9%8A%D8%A7-%D8%A7%D9%84%D8%A3%D9%88%D9%84%D9%89.pdf"],
      ["shenouda-011", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%A7%D9%84%D9%88%D8%B5%D8%A7%D9%8A%D8%A7-%D8%A7%D9%84%D8%B9%D8%B4%D8%B1-%D8%A3%D9%83%D8%B1%D9%85-%D8%A3%D8%A8%D8%A7%D9%83-%D9%88%D8%A3%D9%85%D9%83.pdf"],
      ["shenouda-012", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%A7%D9%84%D9%88%D8%B5%D8%A7%D9%8A%D8%A7-%D8%A7%D9%84%D8%B9%D8%B4%D8%B1-%D9%84%D8%A7-%D8%AA%D9%82%D8%AA%D9%84.pdf"],
      ["shenouda-013", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%A7%D9%84%D9%88%D8%B5%D8%A7%D9%8A%D8%A7-%D8%A7%D9%84%D8%B9%D8%B4%D8%B1-%D8%A7%D9%84%D9%88%D8%B5%D8%A7%D9%8A%D8%A7-%D8%A7%D9%84%D8%A3%D8%B1%D8%A8%D8%B9%D8%A9-%D8%A7%D9%84%D8%A3%D8%AE%D9%8A%D8%B1%D8%A9.pdf"],
      ["shenouda-014", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%82%D8%A7%D9%86%D9%88%D9%86-%D8%A7%D9%84%D8%A5%D9%8A%D9%85%D8%A7%D9%86.pdf"],
      ["shenouda-015", "https://archive.org/download/20250611_20250611_0747/%D8%AD%D8%B1%D9%88%D8%A8%20%D8%A7%D9%84%D8%B4%D9%8A%D8%B7%D8%A7%D9%86%20%D8%AC1.pdf"],
      ["shenouda-016", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D8%AA%D9%84%D9%85%D8%B0%D8%A9.pdf"],
      ["shenouda-017", "https://archive.org/download/20250611_20250611_0747/%D8%AE%D8%A8%D8%B1%D8%A7%D8%AA%20%D9%81%D9%89%20%D8%A7%D9%84%D8%AD%D9%8A%D8%A7%D8%A9.pdf"],
      ["shenouda-018", "https://archive.org/download/20250611_20250611_0747/%D8%AE%D8%A8%D8%B1%D8%A7%D8%AA%20%D9%81%D9%89%20%D8%A7%D9%84%D8%AD%D9%8A%D8%A7%D8%A9%20%D8%A7%D9%84%D8%B1%D9%88%D8%AD%D9%8A%D8%A9%20%D8%AC2.pdf"],
      ["shenouda-019", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D9%82%D9%85%D8%B5%20%D9%85%D9%8A%D8%AE%D8%A7%D8%A6%D9%8A%D9%84%20%D8%A7%D8%A8%D8%B1%D8%A7%D9%87%D9%8A%D9%85.pdf"],
      ["shenouda-020", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%85%D8%AE%D8%A7%D9%81%D8%A9-%D8%A7%D9%84%D9%84%D9%87.pdf"],
      ["shenouda-021", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D9%86%D8%B9%D9%85%D8%A9.pdf"],
      ["shenouda-022", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%AA%D8%A3%D9%85%D9%84%D8%A7%D8%AA-%D9%81%D9%8A-%D8%A7%D9%84%D8%AC%D9%85%D8%B9%D8%A9-%D8%A7%D9%84%D8%B9%D8%B8%D9%8A%D9%85%D8%A9.pdf"],
      ["shenouda-023", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D8%A7%D8%B3%D8%B1%D8%A9%20%D8%A7%D9%84%D8%B1%D9%88%D8%AD%D9%8A%D8%A9%20%D8%A7%D9%84%D8%B3%D8%B9%D9%8A%D8%AF%D8%A9.pdf"],
      ["shenouda-024", "https://archive.org/download/20250611_20250611_0747/%D8%A8%D8%AF%D8%B9%D8%A9%20%D8%A7%D9%84%D8%AE%D9%84%D8%A7%D8%B5%20%D9%81%D9%89%20%D9%84%D8%AD%D8%B8%D8%A9.pdf"],
      ["shenouda-025", "https://archive.org/download/20250611_20250611_0747/%D8%AE%D9%85%D9%8A%D8%B3%20%D8%A7%D9%84%D8%B9%D9%87%D8%AF.pdf"],
      ["shenouda-026", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%AA%D8%A3%D9%85%D9%84%D8%A7%D8%AA-%D9%81%D9%8A-%D8%A3%D8%B3%D8%A8%D9%88%D8%B9-%D8%A7%D9%84%D8%A7%D9%84%D8%A7%D9%85.pdf"],
      ["shenouda-027", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%A7%D9%84%D8%BA%D9%8A%D8%B1%D8%A9-%D8%A7%D9%84%D9%85%D9%82%D8%AF%D8%B3%D8%A9-%D8%A7%D9%84%D8%A8%D8%A7%D8%A8%D8%A7-%D8%B4%D9%86%D9%88%D8%AF%D8%A9-%D8%A7%D9%84%D8%AB%D8%A7%D9%84%D8%AB.pdf"],
      ["shenouda-028", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%83%D9%8A%D9%81-%D9%86%D8%B9%D8%A7%D9%85%D9%84-%D8%A7%D9%84%D8%A3%D8%B7%D9%81%D8%A7%D9%84.pdf"],
      ["shenouda-029", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%83%D9%8A%D9%81-%D9%86%D8%A8%D8%AF%D8%A3-%D8%B9%D8%A7%D9%85%D8%A7%D9%8B-%D8%AC%D8%AF%D9%8A%D8%AF%D8%A7%D9%8B.pdf"],
      ["shenouda-030", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%AA%D8%A3%D9%85%D9%84%D8%A7%D8%AA-%D9%81%D9%8A-%D8%AD%D9%8A%D8%A7%D8%A9-%D8%A7%D9%84%D9%82%D8%AF%D9%8A%D8%B3%D9%8A%D9%86-%D9%8A%D8%B9%D9%82%D9%88%D8%A8-%D9%88%D9%8A%D9%88%D8%B3%D9%81.pdf"],
      ["shenouda-031", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%AA%D8%A3%D9%85%D9%84%D8%A7%D8%AA-%D9%81%D9%8A-%D8%B3%D9%81%D8%B1-%D9%8A%D9%88%D9%86%D8%A7%D9%86-%D8%A7%D9%84%D9%86%D8%A8%D9%8A.pdf"],
      ["shenouda-032", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%83%D8%AA%D8%A7%D8%A8-%D8%A5%D8%AF%D8%A7%D9%86%D8%A9-%D8%A7%D9%84%D8%A7%D8%AE%D8%B1%D9%8A%D9%86.pdf"],
      ["shenouda-033", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%AD%D9%8A%D8%A7%D8%A9-%D8%A7%D9%84%D8%A5%D9%8A%D9%85%D8%A7%D9%86.pdf"],
      ["shenouda-034", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D8%B1%D8%AC%D8%A7%D8%A1.pdf"],
      ["shenouda-035", "https://archive.org/download/20250611_20250611_0747/%D8%AA%D8%A3%D9%85%D9%84%D8%A7%D8%AA-%D9%81%D9%89-%D8%AD%D9%8A%D8%A7%D8%A9-%D8%AF%D8%A7%D9%88%D8%AF-%D8%A7%D9%84%D9%86%D8%A8%D9%89.pdf"],
      ["shenouda-036", "https://archive.org/download/20250611_20250611_0747/%D8%AD%D9%8A%D8%A7%D8%A9%20%D8%A7%D9%84%D8%AA%D9%88%D8%A7%D8%B6%D8%B9%20%D8%A7%D9%84%D9%88%D8%AF%D8%A7%D8%B9%D8%A9.pdf"],
      ["shenouda-037", "https://archive.org/download/20250611_20250611_0747/%D8%AD%D9%8A%D8%A7%D8%A9%20%D8%A7%D9%84%D8%AA%D9%88%D8%A8%D8%A9%20%D9%88%D8%A7%D9%84%D9%86%D9%82%D8%A7%D9%88%D8%A9.pdf"],
      ["shenouda-038", "https://archive.org/download/20250611_20250611_0747/%D8%AD%D9%8A%D8%A7%D8%A9%20%D8%A7%D9%84%D8%B4%D9%83%D8%B1.pdf"],
      ["shenouda-039", "https://archive.org/download/20250611_20250611_0747/%D8%AD%D9%8A%D8%A7%D8%A9%20%D8%A7%D9%84%D9%81%D8%B6%D9%8A%D9%84%D8%A9%20%D9%88%D8%A7%D9%84%D8%A8%D8%B1.pdf"],
      ["shenouda-040", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D9%85%D8%AD%D8%A8%D8%A9.pdf"],
      ["shenouda-041", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D8%B3%D8%A6%D9%84%D8%A9%20%D8%A7%D9%84%D9%86%D8%A7%D8%B3%20%D8%AC1.pdf"],
      ["shenouda-042", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D8%B3%D8%A6%D9%84%D8%A9%20%D8%A7%D9%84%D9%86%D8%A7%D8%B3%20%D8%AC2.pdf"],
      ["shenouda-043", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D8%B3%D8%A6%D9%84%D8%A9%20%D8%A7%D9%84%D9%86%D8%A7%D8%B3%20%D8%AC3.pdf"],
      ["shenouda-044", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D8%B3%D8%A6%D9%84%D8%A9%20%D8%A7%D9%84%D9%86%D8%A7%D8%B3%20%D8%AC4.pdf"],
      ["shenouda-045", "https://archive.org/download/AAlexandrina-176588/176588_%D8%B3%D9%86%D9%88%D8%A7%D8%AA_%D9%85%D8%B9_%D8%A7%D8%B3%D8%A6%D9%84%D8%A9_%D8%A7%D9%84%D9%86%D8%A7%D8%B3_%3D_So_many_years_with_the_p_people.pdf"],
      ["shenouda-046", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D8%B3%D8%A6%D9%84%D8%A9%20%D8%A7%D9%84%D9%86%D8%A7%D8%B3%20%D8%AC6.pdf"],
      ["shenouda-047", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D8%B3%D8%A6%D9%84%D8%A9%20%D8%A7%D9%84%D9%86%D8%A7%D8%B3%20%D8%AC7.pdf"],
      ["shenouda-048", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D8%B3%D8%A6%D9%84%D8%A9%20%D8%A7%D9%84%D9%86%D8%A7%D8%B3%20%D8%AC8.pdf"],
      ["shenouda-049", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D8%B3%D8%A6%D9%84%D8%A9%20%D8%A7%D9%84%D9%86%D8%A7%D8%B3%20%D8%AC9.pdf"],
      ["shenouda-050", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D8%B3%D8%A6%D9%84%D8%A9%20%D8%A7%D9%84%D9%86%D8%A7%D8%B3%2010.pdf"],
      ["shenouda-053", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%B4%D8%B1%D9%8A%D8%B9%D8%A9-%D8%A7%D9%84%D8%B2%D9%88%D8%AC%D8%A9-%D8%A7%D9%84%D9%88%D8%A7%D8%AD%D8%AF%D8%A9.pdf"],
      ["shenouda-054", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%88%D9%81%D8%B1%D8%B9%D9%88%D9%86.pdf"],
      ["shenouda-055", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%A7%D9%84%D9%83%D9%87%D9%86%D9%88%D8%AA.pdf"],
      ["shenouda-056", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%84%D9%85%D8%A7%D8%B0%D8%A7-%D9%86%D8%B1%D9%81%D8%B6-%D8%A7%D9%84%D9%85%D8%B7%D9%87%D8%B1.pdf"],
      ["shenouda-057", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D8%B1%D8%AC%D9%88%D8%B9%20%D8%A7%D9%84%D9%89%20%D8%A7%D9%84%D9%84%D9%87.pdf"],
      ["shenouda-058", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%86%D8%B7%D9%84%D8%A7%D9%82%20%D8%A7%D9%84%D8%B1%D9%88%D8%AD.pdf"],
      ["shenouda-059", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%8A%D9%88%D8%A8%20%D8%A7%D9%84%D8%B5%D8%AF%D9%8A%D9%82.pdf"],
      ["shenouda-060", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D9%82%D8%AF%D9%8A%D8%B3%20%D8%A7%D9%86%D8%B7%D9%88%D9%86%D9%8A%D9%88%D8%B3.pdf"],
      ["shenouda-061", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D9%82%D8%AF%D9%8A%D8%B3%20%D9%85%D8%B1%D9%82%D8%B3%20%D8%A7%D9%84%D8%B1%D8%B3%D9%88%D9%84.pdf"],
      ["shenouda-062", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D8%B9%D8%B8%D8%A9%20%D8%B9%D9%84%D9%89%20%D8%A7%D9%84%D8%AC%D8%A8%D9%84.pdf"],
      ["shenouda-063", "https://archive.org/download/20250611_20250611_0747/%D9%83%D9%84%D9%85%D8%A7%D8%AA%20%D8%A7%D9%84%D8%B3%D9%8A%D8%AF%20%D8%A7%D9%84%D9%85%D8%B3%D9%8A%D8%AD%20%D8%B9%D9%84%D9%89%20%D8%A7%D9%84%D8%B5%D9%84%D9%8A%D8%A8.pdf"],
      ["shenouda-064", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%83%D8%AA%D8%A7%D8%A8-%D8%B1%D9%88%D8%AD%D8%A7%D9%86%D9%8A%D8%A9-%D8%A7%D9%84%D8%B5%D9%88%D9%85.pdf"],
      ["shenouda-065", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%85%D8%AB%D8%A7%D9%84%D9%8A%D8%A9-%D9%88%D8%B1%D9%88%D8%AD%D8%A7%D9%86%D9%8A%D8%A9-%D8%A7%D9%84%D8%B5%D9%84%D8%A7%D8%A9-%D8%A8%D8%A7%D9%84%D8%A3%D8%AC%D8%A8%D9%8A%D8%A9.pdf"],
      ["shenouda-066", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D9%88%D8%B3%D8%A7%D8%A6%D8%B7%20%D8%A7%D9%84%D8%B1%D9%88%D8%AD%D9%8A%D8%A9%201.pdf"],
      ["shenouda-067", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%A7%D9%84%D8%A5%D9%86%D8%B3%D8%A7%D9%86-%D8%A7%D9%84%D8%B1%D9%88%D8%AD%D9%8A.pdf"],
      ["shenouda-068", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D8%AE%D8%AF%D9%85%D8%A9%20%D8%A7%D9%84%D8%B1%D9%88%D8%AD%D9%8A%D8%A9%20%D9%88%D8%A7%D9%84%D8%AE%D8%A7%D8%AF%D9%85%20%D8%A7%D9%84%D8%B1%D9%88%D8%AD%D9%89%20%D8%AC1.pdf"],
      ["shenouda-069", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D8%AE%D8%AF%D9%85%D8%A9%20%D8%A7%D9%84%D8%B1%D9%88%D8%AD%D9%8A%D8%A9%20%D9%88%D8%A7%D9%84%D8%AE%D8%A7%D8%AF%D9%85%20%D8%A7%D9%84%D8%B1%D9%88%D8%AD%D9%89%20%D8%AC3.pdf"],
      ["shenouda-070", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%A7%D9%84%D8%B3%D9%87%D8%B1-%D8%A7%D9%84%D8%B1%D9%88%D8%AD%D9%8A.pdf"],
      ["shenouda-071", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%A7%D9%84%D8%AD%D8%B1%D9%88%D8%A8-%D8%A7%D9%84%D8%B1%D9%88%D8%AD%D9%8A%D8%A9.pdf"],
      ["shenouda-072", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D8%A7%D9%84%D8%AF%D9%85%D9%88%D8%B9-%D9%81%D9%8A-%D8%A7%D9%84%D8%AD%D9%8A%D8%A7%D8%A9-%D8%A7%D9%84%D8%B1%D9%88%D8%AD%D9%8A%D8%A9.pdf"],
      ["shenouda-073", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D8%AA%D8%AC%D8%B1%D8%A8%D8%A9%20%D8%B9%D9%84%D9%89%20%D8%A7%D9%84%D8%AC%D8%A8%D9%84.pdf"],
      ["shenouda-074", "https://archive.org/download/AAlexandrina-102495/102495_%D8%B9%D8%B4%D8%B1%D8%A9_%D9%85%D9%81%D8%A7%D9%87%D9%8A%D9%85_=_How_to_understand_ten_definitions.pdf"],
      ["shenouda-075", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%84%D9%83-%D8%A7%D9%84%D9%82%D9%88%D8%A9-%D9%88%D8%A7%D9%84%D9%85%D8%AC%D8%AF.pdf"],
      ["shenouda-076", "https://archive.org/download/20250611_20250611_0747/%D8%A7%D9%84%D8%BA%D8%B6%D8%A8.pdf"],
      ["shenouda-077", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%84%D9%8A%D8%B3%D8%AA%D8%AC%D9%8A%D8%A8-%D9%84%D9%83-%D8%A7%D9%84%D8%B1%D8%A8.pdf"],
      ["shenouda-078", "https://library.awtar-alsama.com/wp-content/uploads/2023/10/%D9%8A%D8%A7-%D8%B1%D8%A8-%D9%84%D9%85%D8%A7%D8%B0%D8%A7%D8%9F.pdf"],
      ["shenouda-079", "https://archive.org/download/20250611_20250611_0747/%D9%83%D9%84%D9%85%D8%A9%20%D9%85%D9%86%D9%81%D8%B9%D8%A9%201.pdf"],
      ["shenouda-080", "https://archive.org/download/20250611_20250611_0747/%D9%83%D9%84%D9%85%D8%A9%20%D9%85%D9%86%D9%81%D8%B9%D8%A9%202.pdf"],
      ["shenouda-081", "https://archive.org/download/20250611_20250611_0747/%D9%83%D9%84%D9%85%D8%A9%20%D9%85%D9%86%D9%81%D8%B9%D8%A9%203.pdf"],
      ["shenouda-082", "https://archive.org/download/20250611_20250611_0747/%D9%83%D9%84%D9%85%D8%A9%20%D9%85%D9%86%D9%81%D8%B9%D8%A9%204.pdf"]
    ];
    const updStmts = SHENOUDA_PDF_URLS.map(([id, url]) =>
      db.prepare(`UPDATE books SET file_url = ? WHERE id = ?`).bind(url, id)
    );
    await db.batch(updStmts);
    await db.prepare(`DELETE FROM books WHERE id IN ('shenouda-051', 'shenouda-052')`).run();
    await db.prepare(`UPDATE books SET cover_image_url = ? WHERE id LIKE 'shenouda-%' AND (cover_image_url IS NULL OR cover_image_url = '')`).bind('https://orthodoxconnect.live/pope-shenouda-iii-cover.jpg').run();
    await db.prepare(`UPDATE books SET category = 'shenouda' WHERE id LIKE 'shenouda-%' AND category != 'shenouda'`).run();
  } catch (seedErr) {
    console.warn('[seedShenoudaBooks] notice:', seedErr);
  }
}

// 2026-09-30: Hany-provided booklet — علم الآباء (الباترولوجي), author-approved for the library.
// Real PDF + cover hosted on orthodoxconnect.live/public. INSERT OR IGNORE = idempotent.
async function seedSaintsBook(db: D1Database): Promise<void> {
  try {
    // Cold-start speed (2026-10-02): one-time seed + data fix; skip when present.
    try {
      const chk: any = await db.prepare(`SELECT 1 AS one FROM books WHERE id = 'saints-001' LIMIT 1`).all();
      if ((((chk && chk.results) || [])[0] || {}).one) return;
    } catch (e) { /* books table missing: fall through and seed */ }
    await db.prepare(`INSERT OR IGNORE INTO books (id, title_ar, title_en, author_ar, author_en, category, file_url, cover_image_url, description) VALUES ('saints-001', 'علم الآباء (الباترولوجي)', 'Patrology: The Science of the Fathers', 'إيبوذياكون حنا جاب الله أبوسيف', 'Deacon Hanna Gaballa Abouseif', 'patristics', 'https://orthodoxconnect.live/saints-biographies-ar.pdf', 'https://orthodoxconnect.live/saints-biographies-ar-cover.jpg', 'علم الآباء (الباترولوجي): دراسة في حياة آباء الكنيسة وتعاليمهم — البابا ديسقورس الأول، والقديس يوحنا ذهبي الفم، والقديس أثناسيوس الرسولي، والقديس ساويرس الأنطاكي. إعداد كنيسة السيدة العذراء مريم، الاجتماع العام، تحت إشراف القمص إبراهيم مجدي.')`).run();
    await db.prepare(`UPDATE books SET title_ar = 'علم الآباء (الباترولوجي)', title_en = 'Patrology: The Science of the Fathers', author_ar = 'إيبوذياكون حنا جاب الله أبوسيف', author_en = 'Deacon Hanna Gaballa Abouseif', category = 'patristics', cover_image_url = 'https://orthodoxconnect.live/saints-biographies-ar-cover.jpg' WHERE id = 'saints-001'`).run();
  } catch (seedErr) {
    console.warn('[seedSaintsBook] notice:', seedErr);
  }
}


async function seedKholagyBook(db: D1Database): Promise<void> {
  try {
    // Kholagy (2026-10-03): trilingual Holy Euchologion (Coptic/Arabic/English); skip when present.
    try {
      const chk: any = await db.prepare(`SELECT 1 AS one FROM books WHERE id = 'kholagy-001' LIMIT 1`).all();
      if ((((chk && chk.results) || [])[0] || {}).one) return;
    } catch (e) { /* books table missing: fall through and seed */ }
    await db.prepare(`INSERT OR IGNORE INTO books (id, title_ar, title_en, author_ar, author_en, category, file_url, cover_image_url, description) VALUES ('kholagy-001', 'الخولاجي المقدس', 'The Holy Kholagy (Euchologion) — Trilingual', 'الكنيسة القبطية الأرثوذكسية', 'Coptic Orthodox Church', 'liturgy', 'https://orthodoxconnect.live/kholagy-trilingual.pdf', 'https://orthodoxconnect.live/kholagy-trilingual-cover.png', 'الخولاجي المقدس بثلاث لغات — قبطي وعربي وإنجليزي: صلوات القداسات الإلهية للقديس باسليوس والقديس غريغوريوس والقديس كيرلس (344 صفحة). The Holy Euchologion in Coptic, Arabic and English — the Divine Liturgies of St. Basil, St. Gregory and St. Cyril (344 pages).')`).run();
  } catch (seedErr) {
    console.warn('[seedKholagyBook] notice:', seedErr);
  }
}
// 2026-10-24: Anba Gregorios (Bishop of Scientific Research) collection —
// his Theological Encyclopedia, Dogmatic Theology Part 2: Incarnation &
// Redemption, direct PDF from archive.org (verified fetchable). INSERT OR
// IGNORE = idempotent; more volumes can be added to this seed later.
async function seedGregoriosBooks(db: D1Database): Promise<void> {
  try {
    try {
      const chk: any = await db.prepare(`SELECT 1 AS one FROM books WHERE id = 'gregorios-001' LIMIT 1`).all();
      if ((((chk && chk.results) || [])[0] || {}).one) return;
    } catch (e) { /* books table missing: fall through and seed */ }
    await db.prepare(`INSERT OR IGNORE INTO books (id, title_ar, title_en, author_ar, author_en, category, file_url, cover_image_url, description) VALUES ('gregorios-001', 'موسوعة الأنبا غريغوريوس — اللاهوت العقيدي (الجزء الثاني): سرا التجسد والفداء', 'Anba Gregorios Encyclopedia — Dogmatic Theology (Part 2): The Incarnation and Redemption', 'الأنبا غريغوريوس أسقف البحث العلمي', 'Anba Gregorios', 'gregorios', 'https://archive.org/download/20200905_20200905_1335/%D9%85%D9%88%D8%B3%D9%88%D8%B9%D8%A9%20%D8%A7%D9%84%D8%A3%D9%86%D8%A8%D8%A7%20%D8%BA%D9%88%D8%B1%D9%8A%D8%BA%D9%88%D8%B1%D9%8A%D9%88%D8%B3%20%D8%A3%D8%B3%D9%82%D9%81%20%D8%A7%D9%84%D8%A8%D8%AD%D8%AB%20%D8%A7%D9%84%D8%B9%D9%84%D9%85%D9%8A%20%2C%20%D8%A7%D9%84%D9%84%D8%A7%D9%87%D9%88%D8%AA%20%D8%A7%D9%84%D8%B9%D9%82%D9%8A%D8%AF%D9%8A%20%28%D8%A7%D9%84%D8%AC%D8%B2%D8%A1%20%D8%A7%D9%84%D8%AB%D8%A7%D9%86%D9%8A%29%20%D8%B3%D8%B1%D9%8A%20%D8%A7%D9%84%D8%AA%D8%AC%D8%B3%D8%AF%20%D9%88%20%D8%A7%D9%84%D9%81%D8%AF%D8%A7%D8%A1.pdf', 'https://orthodoxconnect.live/gregorios-cover.jpg', 'الموسوعة اللاهوتية للأنبا غريغوريوس أسقف البحث العلمي — اللاهوت العقيدي، الجزء الثاني: سرا التجسد والفداء. The Theological Encyclopedia of Anba Gregorios, Bishop of Scientific Research — Dogmatic Theology, Part 2: The Incarnation and Redemption.')`).run();
  } catch (seedErr) {
    console.warn('[seedGregoriosBooks] notice:', seedErr);
  }
}


let d1TablesInitialized = false;
// Unified emoji reactions (2026-10-01): one reactions table for posts,
// books, stories and comments. Old single-emoji likes are backfilled as
// heart reactions (idempotent INSERT OR IGNORE; one reaction per user
// per item, tapping another emoji switches it).
// Called from BOTH the fast path and the slow path of ensureD1Tables:
// the fast path returns early on fully-migrated databases, so a migration
// placed only in the slow path would never run in production.
async function ensureReactionsTable(db: any) {
  try {
    await db.exec(`CREATE TABLE IF NOT EXISTS reactions ( target_type TEXT NOT NULL, target_id TEXT NOT NULL, user_id TEXT NOT NULL, user_name TEXT, user_avatar TEXT, emoji TEXT NOT NULL DEFAULT '\u2764\uFE0F', created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (target_type, target_id, user_id) )`);
    await db.exec(`CREATE INDEX IF NOT EXISTS idx_reactions_target ON reactions (target_type, target_id)`);
    await db.exec(`CREATE INDEX IF NOT EXISTS idx_posts_created_at ON posts (created_at)`);
    // Cold-start speed (2026-10-02): the old-likes backfill is one-time
    // work. If the table already holds rows, it ran — skip the full scans.
    let needBackfill = true;
    try {
      const chk: any = await db.prepare(`SELECT 1 AS one FROM reactions LIMIT 1`).all();
      needBackfill = !((((chk && chk.results) || [])[0] || {}).one);
    } catch (e) { /* table just created: backfill below */ }
    if (needBackfill) {
      try { await db.exec(`INSERT OR IGNORE INTO reactions (target_type, target_id, user_id, user_name, user_avatar, emoji, created_at) SELECT 'post', post_id, user_id, user_name, user_avatar, '\u2764\uFE0F', created_at FROM post_likes`); } catch (e) { /* post_likes missing on fresh DBs */ }
      try { await db.exec(`INSERT OR IGNORE INTO reactions (target_type, target_id, user_id, emoji, created_at) SELECT 'book', book_id, user_id, '\u2764\uFE0F', created_at FROM book_likes`); } catch (e) { /* book_likes missing on fresh DBs */ }
    }
  } catch (e) { console.warn('[ensureReactionsTable] notice:', (e as any)?.message || e); }
}
// Prayer candle lights (2026-10-05): records who lit the virtual candle and
// when, so the app can show a total count + recent names. One lighting per
// user per day (UNIQUE on user_id + lit_day). Called from BOTH the fast path
// and the slow path of ensureD1Tables: the fast path returns early on
// fully-migrated databases, so a migration placed only in the slow path would
// never run in production.
async function ensureCandleLightsTable(db: any) {
  try {
    await db.exec(`CREATE TABLE IF NOT EXISTS candle_lights ( id TEXT PRIMARY KEY, user_id TEXT NOT NULL, user_name TEXT DEFAULT '', lit_day TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')) )`);
    await db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_candle_lights_user_day ON candle_lights ( user_id, lit_day )`);
    await db.exec(`CREATE INDEX IF NOT EXISTS idx_candle_lights_created ON candle_lights ( created_at DESC )`);
  } catch (e) { console.warn('[ensureCandleLightsTable] notice:', (e as any)?.message || e); }
}
// Book read/download counter (2026-10-02): reads_count on books. PRAGMA-gated
// so the ALTER runs once. Called from BOTH the fast path and the slow path of
// ensureD1Tables: the fast path returns early on fully-migrated databases, so a
// migration placed only in the slow path would never run in production.
async function ensureBooksReadsCount(db: any) {
  try {
    const info: any = await db.prepare(`PRAGMA table_info(books)`).all();
    const cols = new Set((((info && info.results) || []) as any[]).map((r: any) => r.name));
    if (!cols.has('reads_count')) { await db.exec(`ALTER TABLE books ADD COLUMN reads_count INTEGER NOT NULL DEFAULT 0`); }
  } catch (e) { console.warn('[ensureBooksReadsCount] notice:', (e as any)?.message || e); }
}

async function ensurePostsImagesColumn(db: any) {
  try {
    const info: any = await db.prepare(`PRAGMA table_info(posts)`).all();
    const cols = new Set((((info && info.results) || []) as any[]).map((r: any) => r.name));
    if (!cols.has('images')) { await db.exec(`ALTER TABLE posts ADD COLUMN images TEXT`); }
  } catch (e) { console.warn('[ensurePostsImagesColumn] notice:', (e as any)?.message || e); }
}

async function ensureBooksAddedBy(db: any) {
  try {
    const info: any = await db.prepare(`PRAGMA table_info(books)`).all();
    const cols = new Set((((info && info.results) || []) as any[]).map((r: any) => r.name));
    if (!cols.has('added_by_user_id')) { await db.exec(`ALTER TABLE books ADD COLUMN added_by_user_id TEXT`); }
    if (!cols.has('added_by_name')) { await db.exec(`ALTER TABLE books ADD COLUMN added_by_name TEXT`); }
  } catch (e) { console.warn('[ensureBooksAddedBy] notice:', (e as any)?.message || e); }
}

async function ensureSermonsTable(db: any) {
  try {
    await db.exec(`CREATE TABLE IF NOT EXISTS sermons (id TEXT PRIMARY KEY, title TEXT NOT NULL, speaker TEXT NOT NULL DEFAULT '', topic TEXT NOT NULL DEFAULT '', description TEXT DEFAULT '', media_url TEXT NOT NULL, media_type TEXT NOT NULL DEFAULT 'youtube', thumbnail_url TEXT DEFAULT '', duration TEXT DEFAULT '', added_by_user_id TEXT DEFAULT '', added_by_name TEXT DEFAULT '', created_at TEXT NOT NULL)`);
  } catch (e) { console.warn('[ensureSermonsTable] notice:', (e as any)?.message || e); }
}
async function ensureJobsTable(db: any) {
  try {
    await db.exec(`CREATE TABLE IF NOT EXISTS jobs ( id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT DEFAULT '', address TEXT DEFAULT '', salary TEXT DEFAULT '', contact TEXT DEFAULT '', posted_by TEXT DEFAULT '', posted_by_name TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')) )`);
  } catch (e) { console.warn('[ensureJobsTable] notice:', (e as any)?.message || e); }
}
// Family Cases (2026-11-13): private husband/wife dispute cases for the
// church. A case is visible ONLY to its two spouses, its assigned counselor
// (clergy/admin) and admins — enforced server-side in the endpoint, never
// by the client. Called from the fast path like ensureJobsTable AND
// self-healed inside the endpoint, so it exists on fully-migrated DBs too.
async function ensureFamilyCasesTables(db: any) {
  try {
    await db.exec(`CREATE TABLE IF NOT EXISTS family_cases ( id TEXT PRIMARY KEY, case_number INTEGER, title TEXT NOT NULL, husband_id TEXT NOT NULL DEFAULT '', husband_name TEXT DEFAULT '', husband_phone TEXT DEFAULT '', wife_id TEXT NOT NULL DEFAULT '', wife_name TEXT DEFAULT '', wife_phone TEXT DEFAULT '', counselor_id TEXT DEFAULT '', counselor_name TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')) )`);
    await db.exec(`CREATE INDEX IF NOT EXISTS idx_family_cases_husband ON family_cases ( husband_id )`);
    await db.exec(`CREATE INDEX IF NOT EXISTS idx_family_cases_wife ON family_cases ( wife_id )`);
    await db.exec(`CREATE INDEX IF NOT EXISTS idx_family_cases_counselor ON family_cases ( counselor_id )`);
    await db.exec(`CREATE TABLE IF NOT EXISTS family_case_entries ( id TEXT PRIMARY KEY, case_id TEXT NOT NULL, author_id TEXT NOT NULL, author_name TEXT DEFAULT '', author_role TEXT NOT NULL DEFAULT 'spouse', body TEXT NOT NULL DEFAULT '', photo_url TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')) )`);
    await db.exec(`CREATE INDEX IF NOT EXISTS idx_family_case_entries_case ON family_case_entries ( case_id )`);
    // Case numbers (2026-11-13): every case gets a short public number
    // (Case #0001, #0002, ...) — the ONLY thing non-parties ever see.
    try { await db.exec(`ALTER TABLE family_cases ADD COLUMN case_number INTEGER`); } catch (e) { /* column already exists */ }
    try {
      const unnumbered: any = await db.prepare(`SELECT id FROM family_cases WHERE case_number IS NULL ORDER BY created_at ASC, id ASC`).all();
      const rows = (unnumbered?.results || []) as any[];
      if (rows.length > 0) {
        const maxRow: any = await db.prepare(`SELECT COALESCE(MAX(case_number), 0) AS m FROM family_cases`).first();
        let n = Number((maxRow as any)?.m || 0);
        for (const r of rows) { n += 1; await db.prepare(`UPDATE family_cases SET case_number = ? WHERE id = ?`).bind(n, r.id).run(); }
      }
    } catch (e) { console.warn('[ensureFamilyCasesTables] case_number backfill notice:', (e as any)?.message || e); }
  } catch (e) { console.warn('[ensureFamilyCasesTables] notice:', (e as any)?.message || e); }
}

export async function ensureD1Tables(db?: D1Database) {
  if (!db || d1TablesInitialized) return;
  // Speed (2026-09-20, pass 2): the ~35 sequential ALTER TABLE migrations
  // below each cost a full D1 round trip on EVERY cold Worker isolate, adding
  // 2-4s to API calls on wake-up. Fast path: one cheap probe for the newest
  // migration marker column (bunny_stream_id is added by the LAST migration
  // block). If it exists, the full migration pass already completed on this
  // database, so every table and column exists — skip all DDL and mark
  // initialized. (1 round trip instead of ~40.)
  try {
    // Cold-start speed (2026-10-23): the probe + 9 helper calls that used to
    // follow it cost ~16 SEQUENTIAL D1 round trips on every cold isolate
    // (measured: a 16.6s first /api/posts right after a deploy, while warm
    // calls answer in 1-2s). Now ONE db.batch verifies every late migration
    // marker + the three seed rows in a single round trip. A missing
    // table/column fails its statement (batch rejects -> slow path below,
    // unchanged); missing seed rows run just the idempotent helpers.
    const probe: any[] = await db.batch([
      db.prepare(`SELECT bunny_stream_id FROM live_streams LIMIT 0`),
      db.prepare(`SELECT reads_count, added_by_user_id, added_by_name FROM books LIMIT 0`),
      db.prepare(`SELECT images FROM posts LIMIT 0`),
      db.prepare(`SELECT 1 FROM reactions LIMIT 0`),
      db.prepare(`SELECT 1 FROM sermons LIMIT 0`),
      db.prepare(`SELECT 1 FROM jobs LIMIT 0`),
      db.prepare(`SELECT 1 FROM candle_lights LIMIT 0`),
      db.prepare(`SELECT id FROM books WHERE id IN ('shenouda-001', 'saints-001', 'kholagy-001')`),
    ]);
    const seedRows = (((probe[7] && probe[7].results) || []) as any[]).length;
    // Gregorios seed is NOT in the probe — it self-skips when gregorios-001 exists.
    await seedGregoriosBooks(db);
    if (seedRows >= 3) {
      d1TablesInitialized = true;
      return;
    }
    await seedShenoudaBooks(db);
    await seedSaintsBook(db);
    await seedKholagyBook(db);
    await seedGregoriosBooks(db);
    await ensureReactionsTable(db);
    await ensureBooksReadsCount(db);
    await ensureBooksAddedBy(db);
    await ensurePostsImagesColumn(db);
    await ensureSermonsTable(db);
    await ensureJobsTable(db);
    await ensureCandleLightsTable(db);
    await ensureFamilyCasesTables(db);
    d1TablesInitialized = true;
    return;
  } catch (probeErr) {
    // Schema not fully migrated yet (or fresh DB) — fall through to slow path.
  }
  // Speed (2026-09-20): all idempotent CREATE TABLE / CREATE INDEX statements
  // go out in ONE D1 batch = one round trip, instead of ~12 sequential exec()
  // calls. Each D1 round trip costs 100-400ms and isolates recycle often on a
  // quiet site, so the sequential version added 2-5s to API calls on wake-up.
  try {
    await db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS churches ( id TEXT PRIMARY KEY, name TEXT NOT NULL, avatar TEXT DEFAULT '', cover TEXT DEFAULT '', description TEXT DEFAULT '', address TEXT DEFAULT '', city TEXT DEFAULT '', country TEXT DEFAULT '', priest_name TEXT DEFAULT '', phone TEXT DEFAULT '', website TEXT DEFAULT '', service_times TEXT DEFAULT '', owner_id TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')) )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS follows ( follower_id TEXT NOT NULL, following_id TEXT NOT NULL, following_name TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (follower_id, following_id) )`),
      db.prepare(`CREATE INDEX IF NOT EXISTS idx_follows_following ON follows ( following_id )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS book_likes ( book_id TEXT NOT NULL, user_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (book_id, user_id) )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS book_comments ( id TEXT PRIMARY KEY, book_id TEXT NOT NULL, user_id TEXT NOT NULL, author_name TEXT, author_avatar TEXT, content TEXT NOT NULL, created_at TEXT NOT NULL )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS referral_codes ( code TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')) )`),
      db.prepare(`CREATE INDEX IF NOT EXISTS idx_referral_codes_user ON referral_codes ( user_id )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS synax_likes ( synax_key TEXT NOT NULL, user_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (synax_key, user_id) )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS synax_comments ( id TEXT PRIMARY KEY, synax_key TEXT NOT NULL, user_id TEXT NOT NULL, author_name TEXT, author_avatar TEXT, content TEXT NOT NULL, created_at TEXT NOT NULL )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS push_receipts ( push_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, sent_at TEXT NOT NULL DEFAULT (datetime('now')), received_at TEXT )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS post_translations ( post_id TEXT NOT NULL, lang TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (post_id, lang) )`),
      db.prepare(`CREATE INDEX IF NOT EXISTS idx_events_date ON events ( date )`),
    ]);
  } catch (schemaBatchErr) {
    console.warn('[ensureD1Tables] schema batch notice:', schemaBatchErr);
  }

    // Native FCM tokens (2026-11-01, restored 2026-11-15): device tokens for
    // the native app's Firebase Cloud Messaging push. Standalone block BEFORE
    // the giant batch below (which throws and skips everything after it if
    // its SQL is invalid). Single-line DDL: db.exec only reads the first line.
    try {
      await db.exec(`CREATE TABLE IF NOT EXISTS fcm_tokens ( user_id TEXT NOT NULL, token TEXT PRIMARY KEY, platform TEXT DEFAULT 'android', created_at TEXT NOT NULL DEFAULT (datetime('now')) )`);
      await db.exec(`CREATE INDEX IF NOT EXISTS idx_fcm_tokens_user ON fcm_tokens ( user_id )`);
    } catch (fcmTokensErr) {
      console.warn('[ensureD1Tables] fcm_tokens migration notice:', fcmTokensErr);
    }

    // Stories columns: older D1 databases were created before newer columns
    // existed, and CREATE TABLE IF NOT EXISTS never alters an existing table.
    // Must run BEFORE the giant batch below (which throws and skips everything
    // after it if its SQL is invalid).
    try {
      const requiredStoryCols: Array<[string, string]> = [
        ['author_id', 'TEXT'],
        ['author_name', "TEXT NOT NULL DEFAULT 'Orthodox Parishioner'"],
        ['author_avatar', "TEXT DEFAULT 'https://orthodoxconnect.live/launchericon-512x512.png'"],
        ['author_parish', "TEXT DEFAULT 'Orthodox Church'"],
        ['image_url', 'TEXT'],
        ['media_url', 'TEXT'],
        ['media_type', "TEXT DEFAULT 'image'"],
        ['caption', "TEXT DEFAULT ''"],
        ['expires_at', 'TEXT'],
        ['created_at', "TEXT NOT NULL DEFAULT (datetime('now'))"],
      ];
      // Speed (2026-09-20): one PRAGMA round trip instead of up to 10 failing
      // ALTERs — only add columns that are actually missing.
      let existingStoryCols = new Set<string>();
      try {
        const ti: any = await db.prepare(`PRAGMA table_info(stories)`).all();
        existingStoryCols = new Set(((ti && ti.results) || []).map((r: any) => r.name));
      } catch (e) { /* table missing: created by the batch below; ALTERs will no-op */ }
      for (const [colName, colDef] of requiredStoryCols) {
        if (existingStoryCols.has(colName)) continue;
        try {
          await db.exec(`ALTER TABLE stories ADD COLUMN ${colName} ${colDef}`);
        } catch (colErr: any) {
          const colMsg = String((colErr && colErr.message) || colErr || '');
          if (!/duplicate column/i.test(colMsg) && !/no such table/i.test(colMsg)) {
            throw colErr;
          }
        }
      }
    } catch (storyMigErr) {
      console.warn('[ensureD1Tables] stories migration notice:', storyMigErr);
    }
    try {
      // Self-healing: some production databases have a stories table with a
      // bogus FOREIGN KEY (author_id) REFERENCES users(id). There is no users
      // table (the app uses profiles), so every story insert fails the FK
      // check. Rebuild the table without the FK, preserving existing rows.
      let fkRows: any[] = [];
      try {
        const r = await db.prepare('PRAGMA foreign_key_list(stories)').all();
        fkRows = (r && (r as any).results) || [];
      } catch (e) { fkRows = []; }
      const hasBogusFk = fkRows.some((r: any) => r && r.table === 'users');
      if (hasBogusFk) {
        await db.exec(`CREATE TABLE stories_fixed (id TEXT PRIMARY KEY, author_id TEXT NOT NULL, author_name TEXT NOT NULL, author_avatar TEXT, author_parish TEXT DEFAULT 'Orthodox Church', image_url TEXT, media_url TEXT NOT NULL, media_type TEXT DEFAULT 'image', caption TEXT DEFAULT '', expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
        await db.exec(`INSERT INTO stories_fixed (id, author_id, author_name, author_avatar, author_parish, image_url, media_url, media_type, caption, expires_at, created_at) SELECT id, author_id, author_name, author_avatar, author_parish, image_url, media_url, media_type, caption, expires_at, created_at FROM stories`);
        await db.exec(`DROP TABLE stories`);
        await db.exec(`ALTER TABLE stories_fixed RENAME TO stories`);
      }
    } catch (storyFkFixErr) {
      console.warn('[ensureD1Tables] stories FK fix notice:', storyFkFixErr);
    }
    // call_signals newer columns (kept out of the giant batch as standalone
    // statements so one bad statement cannot break the whole batch).
    // Speed (2026-09-20): PRAGMA-gated — skip ALTERs for columns that exist.
    let existingSignalCols = new Set<string>();
    try {
      const ti: any = await db.prepare(`PRAGMA table_info(call_signals)`).all();
      existingSignalCols = new Set(((ti && ti.results) || []).map((r: any) => r.name));
    } catch (e) { /* table missing: created by the batch below */ }
    for (const colSql of [
      'ALTER TABLE call_signals ADD COLUMN sdp TEXT',
      'ALTER TABLE call_signals ADD COLUMN candidate TEXT',
      'ALTER TABLE call_signals ADD COLUMN meta TEXT',
    ]) {
      const colName = colSql.split(' ')[5];
      if (existingSignalCols.has(colName)) continue;
      try {
        await db.exec(colSql);
      } catch (sigColErr: any) {
        const m = String((sigColErr && sigColErr.message) || sigColErr || '');
        if (!/duplicate column/i.test(m) && !/no such table/i.test(m)) {
          console.warn('[ensureD1Tables] call_signals column notice:', m);
        }
      }
    }
    // Comment @mentions (2026-10-01): PRAGMA-gated so the ALTER is skipped when the column already exists.
    try {
      const mcInfo: any = await db.prepare(`PRAGMA table_info(post_comments)`).all();
      const mcCols = new Set(((mcInfo && mcInfo.results) || []).map((r: any) => r.name));
      if (!mcCols.has('mentions')) { await db.exec(`ALTER TABLE post_comments ADD COLUMN mentions TEXT DEFAULT '[]'`); }
    } catch (e) { /* table missing: created by the batch below */ }
    await ensureReactionsTable(db);
    await ensureBooksReadsCount(db);
    await ensureBooksAddedBy(db);
    await ensurePostsImagesColumn(db);
    await ensureSermonsTable(db);
  try {
    await db.exec(`CREATE TABLE IF NOT EXISTS profiles ( id TEXT PRIMARY KEY, email TEXT UNIQUE, password_hash TEXT, full_name TEXT NOT NULL DEFAULT 'Orthodox Parishioner', parish TEXT NOT NULL DEFAULT 'Orthodox Church', bio TEXT DEFAULT 'Orthodox Christian seeking fellowship and spiritual growth.', avatar_url TEXT DEFAULT 'https://orthodoxconnect.live/launchericon-512x512.png', role TEXT NOT NULL DEFAULT 'user', is_banned INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')) ); CREATE TABLE IF NOT EXISTS sessions ( id TEXT PRIMARY KEY, user_id TEXT NOT NULL, token TEXT UNIQUE NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')) ); CREATE TABLE IF NOT EXISTS posts ( id TEXT PRIMARY KEY, content TEXT NOT NULL DEFAULT '', video_id TEXT, author_id TEXT, author_name TEXT DEFAULT 'Orthodox Parishioner', author_parish TEXT DEFAULT 'Orthodox Church', author_avatar TEXT DEFAULT 'https://orthodoxconnect.live/launchericon-512x512.png', image_url TEXT, group_id TEXT, likes_count INTEGER DEFAULT 0, comments_count INTEGER DEFAULT 0, reshares_count INTEGER DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')) ); CREATE TABLE IF NOT EXISTS post_likes ( post_id TEXT NOT NULL, user_id TEXT NOT NULL, user_name TEXT, user_avatar TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (post_id, user_id) ); CREATE TABLE IF NOT EXISTS post_comments ( id TEXT PRIMARY KEY, post_id TEXT NOT NULL, user_id TEXT, author_name TEXT DEFAULT 'Orthodox Parishioner', author_avatar TEXT DEFAULT 'https://orthodoxconnect.live/launchericon-512x512.png', content TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')) ); CREATE TABLE IF NOT EXISTS messages ( id TEXT PRIMARY KEY, sender_id TEXT NOT NULL, sender_name TEXT, receiver_id TEXT NOT NULL, content TEXT NOT NULL DEFAULT '', image_url TEXT, video_url TEXT, audio_url TEXT, is_read INTEGER DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')) ); CREATE TABLE IF NOT EXISTS stories ( id TEXT PRIMARY KEY, author_id TEXT, author_name TEXT NOT NULL DEFAULT 'Orthodox Parishioner', author_avatar TEXT DEFAULT 'https://orthodoxconnect.live/launchericon-512x512.png', author_parish TEXT DEFAULT 'Orthodox Church', image_url TEXT NOT NULL, media_type TEXT DEFAULT 'image', caption TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')) ); CREATE TABLE IF NOT EXISTS churches ( id TEXT PRIMARY KEY, name TEXT NOT NULL, avatar TEXT DEFAULT '', cover TEXT DEFAULT '', description TEXT DEFAULT '', address TEXT DEFAULT '', city TEXT DEFAULT '', country TEXT DEFAULT '', priest_name TEXT DEFAULT '', phone TEXT DEFAULT '', website TEXT DEFAULT '', service_times TEXT DEFAULT '', owner_id TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')) ); CREATE TABLE IF NOT EXISTS events ( id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT DEFAULT '', date TEXT NOT NULL, time TEXT DEFAULT '10:00 AM', location_type TEXT DEFAULT 'physical', location_address TEXT, virtual_link TEXT, category TEXT DEFAULT 'liturgy', parish TEXT DEFAULT 'Orthodox Parish', host_name TEXT DEFAULT 'Priest / Host', host_avatar TEXT, host_id TEXT, image_url TEXT, going_count INTEGER DEFAULT 1, interested_count INTEGER DEFAULT 0, rsvps TEXT DEFAULT '[]', created_at TEXT NOT NULL DEFAULT (datetime('now')) ); CREATE TABLE IF NOT EXISTS live_streams ( id TEXT PRIMARY KEY, title TEXT NOT NULL, host_parish TEXT DEFAULT 'Orthodox Church', priest_name TEXT DEFAULT 'Priest / Host', media_url TEXT NOT NULL, is_live INTEGER DEFAULT 1, viewers_count INTEGER DEFAULT 1, ended_at TEXT, replay_guid TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')) ); CREATE TABLE IF NOT EXISTS content_reports ( id TEXT PRIMARY KEY, target_type TEXT NOT NULL, target_id TEXT NOT NULL, target_content_preview TEXT, target_author_name TEXT, target_author_id TEXT, reporter_id TEXT, reporter_name TEXT, reason TEXT DEFAULT 'inappropriate', details TEXT, status TEXT DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT (datetime('now')) ); CREATE TABLE IF NOT EXISTS notifications ( id TEXT PRIMARY KEY, recipient_id TEXT, actor_id TEXT, actor_name TEXT DEFAULT 'Orthodox Parishioner', actor_avatar TEXT, type TEXT NOT NULL DEFAULT 'system', title TEXT, body TEXT, post_id TEXT, link TEXT, is_read INTEGER DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')) ); CREATE TABLE IF NOT EXISTS call_signals ( id TEXT PRIMARY KEY, call_id TEXT, sig_type TEXT, caller_id TEXT, caller_name TEXT, caller_avatar TEXT, target_user_id TEXT, call_type TEXT, sdp TEXT, candidate TEXT, meta TEXT, created_at INTEGER ); CREATE INDEX IF NOT EXISTS idx_call_signals_target ON call_signals(target_user_id, created_at); CREATE TABLE IF NOT EXISTS group_calls ( id TEXT PRIMARY KEY, room_id TEXT, room_name TEXT, host_id TEXT, host_name TEXT, started_at TEXT ); CREATE INDEX IF NOT EXISTS idx_group_calls_room ON group_calls(room_id, started_at); CREATE TABLE IF NOT EXISTS push_subscriptions ( user_id TEXT, endpoint TEXT PRIMARY KEY, p256dh TEXT, auth TEXT, created_at TEXT DEFAULT (datetime('now')) ); CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id); CREATE TABLE IF NOT EXISTS books ( id TEXT PRIMARY KEY, title_ar TEXT NOT NULL, title_en TEXT, author_ar TEXT NOT NULL, author_en TEXT, category TEXT NOT NULL DEFAULT 'patristics', cover_image_url TEXT, file_url TEXT NOT NULL, description TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')) );`);
    // Self-healing migration: older D1 databases were created before newer
    // columns existed, and CREATE TABLE IF NOT EXISTS never alters an
    // existing table. Add any missing notifications columns automatically.
    // (No PRAGMA check: just attempt ADD COLUMN and ignore "duplicate column".)
    try {
      const requiredNotifCols: Array<[string, string]> = [
        ['recipient_id', 'TEXT'],
        ['actor_id', 'TEXT'],
        ['actor_name', "TEXT DEFAULT 'Orthodox Parishioner'"],
        ['actor_avatar', 'TEXT'],
        ['type', "TEXT NOT NULL DEFAULT 'system'"],
        ['title', 'TEXT'],
        ['body', 'TEXT'],
        ['post_id', 'TEXT'],
        ['link', 'TEXT'],
        ['is_read', 'INTEGER DEFAULT 0'],
        ['created_at', "TEXT NOT NULL DEFAULT (datetime('now'))"],
        ['media_url', 'TEXT'],
        ['media_type', 'TEXT'],
      ];
      // Speed (2026-09-20): one PRAGMA round trip instead of up to 11 failing
      // ALTERs — only add columns that are actually missing.
      let existingNotifCols = new Set<string>();
      try {
        const ti: any = await db.prepare(`PRAGMA table_info(notifications)`).all();
        existingNotifCols = new Set(((ti && ti.results) || []).map((r: any) => r.name));
      } catch (e) { /* table missing: created by the batch above; ALTERs will no-op */ }
      for (const [colName, colDef] of requiredNotifCols) {
        if (existingNotifCols.has(colName)) continue;
        try {
          await db.exec(`ALTER TABLE notifications ADD COLUMN ${colName} ${colDef}`);
        } catch (colErr: any) {
          const colMsg = String((colErr && colErr.message) || colErr || '');
          if (!/duplicate column/i.test(colMsg)) {
            throw colErr;
          }
          // Column already exists - nothing to do.
        }
      }
    } catch (notifMigErr) {
      console.warn('[ensureD1Tables] notifications migration notice:', notifMigErr);
    }
    // Speed (2026-09-20): one shared PRAGMA for both live_streams migration
    // blocks below — only ALTER columns that are actually missing.
    let existingStreamCols = new Set<string>();
    try {
      const ti: any = await db.prepare(`PRAGMA table_info(live_streams)`).all();
      existingStreamCols = new Set(((ti && ti.results) || []).map((r: any) => r.name));
    } catch (e) { /* table missing: created by the batch above; ALTERs will no-op */ }
    try {
      // Live stream replay columns (ended_at, replay_guid)
      const requiredStreamCols: Array<[string, string]> = [
        ['ended_at', 'TEXT'],
        ['replay_guid', 'TEXT'],
      ];
      for (const [colName, colDef] of requiredStreamCols) {
        if (existingStreamCols.has(colName)) continue;
        try {
          await db.exec(`ALTER TABLE live_streams ADD COLUMN ${colName} ${colDef}`);
        } catch (colErr: any) {
          const colMsg = String((colErr && colErr.message) || colErr || '');
          if (!/duplicate column/i.test(colMsg)) {
            throw colErr;
          }
          // Column already exists - nothing to do.
        }
      }
    } catch (streamMigErr) {
      console.warn('[ensureD1Tables] live_streams migration notice:', streamMigErr);
    }
    try {
      // Bunny Stream Live columns (true live streaming via Bunny Stream Live API)
      const requiredBunnyLiveCols: Array<[string, string]> = [
        ['bunny_stream_id', 'TEXT'],
        ['bunny_stream_key', 'TEXT'],
        ['playback_url_hls', 'TEXT'],
        ['status', "TEXT DEFAULT 'scheduled'"],
        ['description', 'TEXT'],
        ['scheduled_start_time', 'TEXT'],
        ['viewer_count', 'INTEGER DEFAULT 0'],
        ['started_at', 'TEXT'],
      ];
      for (const [colName, colDef] of requiredBunnyLiveCols) {
        if (existingStreamCols.has(colName)) continue;
        try {
          await db.exec(`ALTER TABLE live_streams ADD COLUMN ${colName} ${colDef}`);
        } catch (colErr: any) {
          const colMsg = String((colErr && colErr.message) || colErr || '');
          if (!/duplicate column/i.test(colMsg)) {
            throw colErr;
          }
          // Column already exists - nothing to do.
        }
      }
    } catch (bunnyLiveMigErr) {
      console.warn('[ensureD1Tables] live_streams bunny-live migration notice:', bunnyLiveMigErr);
    }
    await seedShenoudaBooks(db);
    await seedSaintsBook(db);
    await seedKholagyBook(db);
    await seedGregoriosBooks(db);
    d1TablesInitialized = true;
  } catch (e) {
    // Non-fatal if tables already exist
  }
}

const DEFAULT_BUNNY_LIBRARY_ID = '713265';
const DEFAULT_BUNNY_API_KEY = '615dab8d-4588-4669-934446d0dc3f-a0a1-4dfd';

const CORS_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, Accept, X-User-Email, X-User-Role, X-User-Id, x-user-email, x-user-role, x-user-id, x-target-email, x-target-role',
  'Access-Control-Max-Age': '86400',
  'Content-Type': 'application/json',
};

export const SUPER_ADMIN_EMAIL = 'orthodoxconnect.live@gmail.com';
// All emails the server recognizes as admin (kept in sync with the app's admin
// email fallback, so the buttons the app shows always work when tapped).
export const ADMIN_EMAILS = ['orthodoxconnect.live@gmail.com', 'hsyz9625@gmail.com'];
// Emails allowed to see the full member directory and member counts.
// Admin accounts NOT on this list see clergy profiles only (no member list, no member counts).
const FULL_DIRECTORY_EMAILS = ['orthodoxconnect.live@gmail.com', 'hanysabdo83@gmail.com', 'videokid.live@gmail.com', 'lucasautocode@gmail.com', 'rania.samir.@orthodoxconnect.live'];

/**
 * Edge-compatible password hashing using Web Crypto API SHA-256.
 */
export async function hashPassword(password: string): Promise<string> {
  const enc = new TextEncoder();
  const data = enc.encode('orthodox_edge_salt_v1_' + password);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------------------
// Web Push (incoming calls even when the app is closed)
// RFC 8291 (aes128gcm payload encryption) + RFC 8292 (VAPID auth), WebCrypto.
// ---------------------------------------------------------------------------
function b64uEncode(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64uDecode(s: string): Uint8Array {
  let b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, part) => n + part.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const part of parts) { out.set(part, off); off += part.length; }
  return out;
}

async function hmacSha256(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, data));
}

async function hkdfExpand(prk: Uint8Array, info: Uint8Array, len: number): Promise<Uint8Array> {
  const out = new Uint8Array(len);
  let t = new Uint8Array(0);
  let pos = 0;
  let counter = 1;
  while (pos < len) {
    const input = new Uint8Array(t.length + info.length + 1);
    input.set(t, 0);
    input.set(info, t.length);
    input[input.length - 1] = counter;
    t = await hmacSha256(prk, input);
    const take = Math.min(t.length, len - pos);
    out.set(t.subarray(0, take), pos);
    pos += take;
    counter++;
  }
  return out;
}

async function createVapidAuthHeader(endpoint: string, subject: string, vapidPublic: string, vapidPrivate: string): Promise<string> {
  const url = new URL(endpoint);
  const aud = url.protocol + '//' + url.host;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const enc = new TextEncoder();
  const headerB64 = b64uEncode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payloadB64 = b64uEncode(enc.encode(JSON.stringify({ aud, exp, sub: subject })));
  const pubRaw = b64uDecode(vapidPublic);
  const jwk: any = {
    kty: 'EC', crv: 'P-256',
    x: b64uEncode(pubRaw.slice(1, 33)),
    y: b64uEncode(pubRaw.slice(33, 65)),
    d: vapidPrivate,
  };
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(headerB64 + '.' + payloadB64)));
  // RFC 8292 format: the push service needs the public key (k=) to verify the JWT.
  return 'vapid t=' + headerB64 + '.' + payloadB64 + '.' + b64uEncode(sig) + ', k=' + vapidPublic;
}

async function encryptPushPayload(p256dhB64: string, authB64: string, plaintext: Uint8Array): Promise<{ body: Uint8Array; saltB64: string; dhB64: string }> {
  const uaPublic = b64uDecode(p256dhB64);
  const authSecret = b64uDecode(authB64);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const ephKeyPair: any = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', ephKeyPair.publicKey));
  const clientPubKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: clientPubKey }, ephKeyPair.privateKey, 256));
  const prk = await hmacSha256(authSecret, ecdhSecret);
  const enc = new TextEncoder();
  const keyInfo = concatBytes(enc.encode('WebPush: info'), new Uint8Array([0]), uaPublic, asPublic);
  const nonceInfo = concatBytes(enc.encode('Content-Encoding: nonce'), new Uint8Array([0]), uaPublic, asPublic);
  const cek = await hkdfExpand(prk, keyInfo, 32);
  const nonce = await hkdfExpand(prk, nonceInfo, 12);
  const padded = new Uint8Array(plaintext.length + 1);
  padded.set(plaintext, 0);
  padded[plaintext.length] = 2;
  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, padded));
  const rs = new Uint8Array([0, 0, 0x10, 0x00]);
  // RFC 8188 header: salt(16) || rs(4) || idlen(1)=65 || keyid(65B ephemeral key) || ciphertext.
  // (A stray extra byte here once made every push undecryptable — browsers dropped them silently.)
  const body = concatBytes(salt, rs, new Uint8Array([asPublic.length]), asPublic, ciphertext);
  return { body, saltB64: b64uEncode(salt), dhB64: b64uEncode(asPublic) };
}

async function vapidPairValid(pub: string, priv: string): Promise<boolean> {
  try {
    const pubRaw = b64uDecode(pub);
    if (pubRaw.length !== 65 || pubRaw[0] !== 0x04 || !priv) return false;
    const x = b64uEncode(pubRaw.slice(1, 33));
    const y = b64uEncode(pubRaw.slice(33, 65));
    const privKey = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x, y, d: priv } as any, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const msg = new TextEncoder().encode('vapid-pair-check');
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privKey, msg);
    const pubKey = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x, y } as any, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pubKey, sig, msg);
  } catch (e) { return false; }
}

async function getVapidKeys(env: Env): Promise<{ publicKey: string; privateKey: string; subject: string }> {
  const subject = (env.VAPID_SUBJECT || 'mailto:admin@orthodoxconnect.live').trim();
  const envPub = (env.VAPID_PUBLIC_KEY || '').trim();
  const envPriv = (env.VAPID_PRIVATE_KEY || '').trim();
  let d1Pub = '';
  let d1Priv = '';
  if (env.DB) {
    try {
      const pubRow: any = await env.DB.prepare("SELECT value FROM app_settings WHERE key = 'vapid_public'").first();
      const privRow: any = await env.DB.prepare("SELECT value FROM app_settings WHERE key = 'vapid_private'").first();
      if (pubRow?.value) d1Pub = String(pubRow.value).trim();
      if (privRow?.value) d1Priv = String(privRow.value).trim();
    } catch (e) {}
  }
  // A mixed public/private pair makes FCM answer 403 to every push, so only a
  // cryptographically valid pair is ever used. Env first, then D1.
  const candidates = [{ pub: envPub, priv: envPriv }, { pub: d1Pub, priv: d1Priv }];
  for (const c of candidates) {
    if (c.pub && c.priv && await vapidPairValid(c.pub, c.priv)) {
      return { publicKey: c.pub, privateKey: c.priv, subject };
    }
  }
  // Self-heal: no valid pair anywhere — generate a fresh one, store it in D1,
  // and use it. Clients fetch the current public key from
  // /api/push/vapid-public-key and resubscribe when it changes.
  try {
    const kp: any = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const pubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
    const privJwk: any = await crypto.subtle.exportKey('jwk', kp.privateKey);
    const pub = b64uEncode(pubRaw);
    const priv = String(privJwk.d || '');
    if (pub && priv && env.DB) {
      try { await env.DB.prepare('CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)').run(); } catch (e) {}
      const now = new Date().toISOString();
      await env.DB.prepare("INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES ('vapid_public', ?, ?)").bind(pub, now).run();
      await env.DB.prepare("INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES ('vapid_private', ?, ?)").bind(priv, now).run();
    }
    if (pub && priv) return { publicKey: pub, privateKey: priv, subject };
  } catch (e) { console.warn('[push] vapid self-heal failed:', (e as any)?.message || e); }
  return { publicKey: envPub || d1Pub, privateKey: envPriv || d1Priv, subject };
}

async function sendWebPush(env: Env, sub: { endpoint: string; p256dh: string; auth: string }, payload: any, opts?: { urgency?: string }): Promise<boolean> {
  try {
    const { publicKey: vapidPublic, privateKey: vapidPrivate, subject } = await getVapidKeys(env);
    if (!vapidPublic || !vapidPrivate) {
      console.warn('[push] VAPID keys not configured; skipping push');
      (globalThis as any).__lastPushStatus = 'no-vapid-keys';
      return false;
    }
    const enc = await encryptPushPayload(sub.p256dh, sub.auth, new TextEncoder().encode(JSON.stringify(payload)));
    const authHeader = await createVapidAuthHeader(sub.endpoint, subject, vapidPublic, vapidPrivate);
    // Bound the push-service fetch: a hung FCM must not hang the worker (or the caller's connection).
    const pushCtrl = new AbortController();
    const pushTimer = setTimeout(() => pushCtrl.abort(), 15000);
    let res: Response;
    try {
      res = await fetch(sub.endpoint, {
        method: 'POST',
        headers: {
          'TTL': '120',
          'Content-Type': 'application/octet-stream',
          // RFC 8291 aes128gcm: the browser needs the salt + ephemeral key as headers to decrypt.
          'Content-Encoding': 'aes128gcm',
          'Encryption': 'salt=' + enc.saltB64,
          'Crypto-Key': 'dh=' + enc.dhB64,
          'Authorization': authHeader,
          // Calls must wake the phone immediately; everything else stays normal priority.
          'Urgency': (opts && opts.urgency) || 'normal',
        },
        body: enc.body as any,
        signal: pushCtrl.signal,
      });
    } finally {
      clearTimeout(pushTimer);
    }
    (globalThis as any).__lastPushStatus = res.status;
    try { (globalThis as any).__lastPushBody = (await res.text()).slice(0, 300); } catch (e) { (globalThis as any).__lastPushBody = ''; }
    if (!res.ok && (res.status === 404 || res.status === 410)) {
      // 404/410 = subscription gone. Those are dead — remove so they can't linger.
      // NOTE: never delete on 400 — that's OUR request that's malformed
      // (e.g. oversized payload), not a dead subscription. Deleting on 400
      // once wiped good subscriptions so the next call found zero devices.
      try { await env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(sub.endpoint).run(); } catch (e) {}
    }
    return res.ok;
  } catch (e) {
    console.warn('[push] send failed:', (e as any)?.message || e);
    (globalThis as any).__lastPushStatus = 'exception: ' + ((e as any)?.message || e);
    return false;
  }
}

// ---- Native FCM push (Facebook-style, 2026-11-01) ----
// Web Push delivery to the browser registration was declared failed
// 2026-10-31, so the native app uses Firebase Cloud Messaging directly:
// FCM talks straight to the app even when it is closed, no browser SW.
// Gated on env.FCM_SERVICE_ACCOUNT_JSON (a Firebase service-account JSON,
// supplied via Secure Vault, never in the repo). Without it, this returns
// false and message sending is unaffected (Web Push still runs first).
// FCM HTTP v1: OAuth2 JWT (RS256) -> access token -> messages:send.
let fcmAccessTokenCache: { token: string; exp: number } | null = null;
async function sendFcmPush(env: Env, fcmToken: string, payload: any): Promise<boolean> {
  try {
    const saRaw = String((env as any).FCM_SERVICE_ACCOUNT_JSON || '').trim();
    if (!saRaw || !fcmToken) return false;
    let sa: any;
    try { sa = JSON.parse(saRaw); } catch (e) { console.warn('[fcm] bad service account JSON'); return false; }
    if (!sa.project_id || !sa.client_email || !sa.private_key) return false;
    const now = Math.floor(Date.now() / 1000);
    const enc = new TextEncoder();
    const headerB64 = b64uEncode(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
    const claimsB64 = b64uEncode(enc.encode(JSON.stringify({ iss: sa.client_email, sub: sa.client_email, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600, scope: 'https://www.googleapis.com/auth/firebase.messaging' })));
    const pem = String(sa.private_key).replace(/-----BEGIN PRIVATE KEY-----/g, '').replace(/-----END PRIVATE KEY-----/g, '').replace(/\s+/g, '');
    const keyBytes = b64uDecode(pem);
    const privKey = await crypto.subtle.importKey('pkcs8', keyBytes as any, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
    const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privKey, enc.encode(headerB64 + '.' + claimsB64)));
    const jwt = headerB64 + '.' + claimsB64 + '.' + b64uEncode(sig);
    let accessToken = '';
    if (fcmAccessTokenCache && fcmAccessTokenCache.exp > now + 60) {
      accessToken = fcmAccessTokenCache.token;
    } else {
      const tokRes = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + encodeURIComponent(jwt) });
      if (!tokRes.ok) { console.warn('[fcm] token exchange failed:', tokRes.status); return false; }
      const tokJson: any = await tokRes.json().catch(() => ({}));
      if (!tokJson.access_token) return false;
      accessToken = tokJson.access_token;
      fcmAccessTokenCache = { token: accessToken, exp: now + 3500 };
    }
    const msgRes = await fetch('https://fcm.googleapis.com/v1/projects/' + encodeURIComponent(sa.project_id) + '/messages:send', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + accessToken }, body: JSON.stringify({ message: { token: fcmToken, notification: { title: payload.title || 'OrthodoxConnect', body: payload.body || '' }, data: { url: String((payload.data && payload.data.url) || '/'), type: 'message', senderId: String((payload.data && payload.data.senderId) || '') } } }) });
    if (!msgRes.ok) {
      const body = await msgRes.text().catch(() => '');
      console.warn('[fcm] send failed:', msgRes.status, body.slice(0, 200));
      if (msgRes.status === 404) { try { await env.DB.prepare('DELETE FROM fcm_tokens WHERE token = ?').bind(fcmToken).run(); } catch (e) {} }
      return false;
    }
    return true;
  } catch (e) {
    console.warn('[fcm] send failed:', (e as any)?.message || e);
    return false;
  }
}

// ---- Real presence tracking (2026-09-28) ----
// profiles.last_seen = last time the user made an authenticated API call.
// Self-healing one-time ALTER (idempotent). It lives here instead of
// ensureD1Tables because that function's fast-path probe skips ALL
// migrations on fully-migrated databases.
let lastSeenColumnReady = false;
async function ensureLastSeenColumn(db: D1Database): Promise<void> {
  if (lastSeenColumnReady || !db) return;
  // Each migration independent — one failing must not block the other
  try {
    await db.prepare('ALTER TABLE profiles ADD COLUMN last_seen TEXT').run();
  } catch (e) {
    // duplicate column = already exists, fine
  }
  try {
    await db.prepare('ALTER TABLE profiles ADD COLUMN parish_id TEXT').run();
  } catch (e) {
    // duplicate column = already exists, fine
  }
  try {
    await db.prepare('ALTER TABLE profiles ADD COLUMN my_church_number INTEGER').run();
  } catch (e) {
    // duplicate column = already exists, fine
  }
  try {
    await db.prepare('ALTER TABLE churches ADD COLUMN church_number INTEGER').run();
  } catch (e) {
    // duplicate column = already exists, fine
  }
  lastSeenColumnReady = true;
}
// Throttle map: user id -> last touch timestamp (per Worker isolate).
// Keeps presence writes to ~1 per user per 5 minutes.
const presenceTouchedAt = new Map<string, number>();
// Holds the ExecutionContext of the current fetch invocation so the
// last_seen touch below can use ctx.waitUntil() — without it the runtime
// may freeze the isolate after the response and the write silently dies.
// Set on every fetch; cleared on scheduled (no ctx there).
let activeCtx: ExecutionContext | null = null;

// Verified identity: the ONLY trusted source of "who is calling".
// Resolves the session token (query ?token= or Authorization: Bearer header)
// against the D1 sessions table and loads the user's verified id/email/role.
// Client-supplied x-user-* headers are NEVER trusted: they are trivially
// spoofable and previously allowed full account impersonation.
export async function getAuthIdentity(request: Request, env: Env) {
  const anon = { email: '', role: '', id: '', bearerToken: '', isSuperAdmin: false, isAdmin: false, verifyError: false };
  // Server-side verification failed (D1 hiccup, missing binding, unexpected
  // exception). This is NOT "invalid token" — callers must NOT answer 401 for
  // it, or a transient server error logs the user out.
  const verifyFailed = { ...anon, verifyError: true };
  try {
    const url = new URL(request.url);
    let token = (url.searchParams.get('token') || '').trim();
    if (!token) {
      const h = request.headers.get('Authorization') || request.headers.get('authorization') || '';
      if (h.startsWith('Bearer ')) token = h.substring(7).trim();
    }
    if (!token) return anon;
    if (!env || !env.DB) return verifyFailed;
    let sess: { user_id: string; expires_at: string | null } | null = null;
    try {
      sess = await env.DB.prepare(
        'SELECT user_id, expires_at FROM sessions WHERE token = ?'
      ).bind(token).first<{ user_id: string; expires_at: string | null }>();
    } catch (e) {
      return verifyFailed;
    }
    if (!sess || !sess.user_id) return anon;
    // Long-lived login: sessions last a year and silently renew while the app
    // is used, so the app "just opens". A token expired up to 30 days ago is
    // still accepted once (grace) and then renewed.
    const nowMs = Date.now();
    const GRACE_MS = 30 * 24 * 3600 * 1000;
    const expMs = sess.expires_at ? Date.parse(sess.expires_at) : NaN;
    const stillValid = !sess.expires_at || isNaN(expMs) || expMs > nowMs - GRACE_MS;
    if (!stillValid) return anon;
    if (!sess.expires_at || isNaN(expMs) || expMs < nowMs + GRACE_MS) {
      const newExp = new Date(nowMs + 365 * 24 * 3600 * 1000).toISOString();
      try {
        await env.DB.prepare('UPDATE sessions SET expires_at = ? WHERE token = ?').bind(newExp, token).run();
      } catch (e) {}
    }
    let p: { id: string; email: string | null; role: string | null } | null = null;
    try {
      p = await env.DB.prepare('SELECT id, email, role FROM profiles WHERE id = ?')
        .bind(sess.user_id)
        .first<{ id: string; email: string | null; role: string | null }>();
    } catch (e) {
      return verifyFailed;
    }
    if (!p || !p.id) return anon;
    const email = (p.email || '').trim().toLowerCase();
    const role = (p.role || '').trim().toLowerCase();
    const isSuperAdmin = email === SUPER_ADMIN_EMAIL || role === 'super_admin';
    const isAdmin = isSuperAdmin || role === 'admin' || role === 'owner' || ADMIN_EMAILS.includes(email);
    // Real presence: last_seen touch, throttled to one write per user
    // per 5 minutes per isolate. Runs through ctx.waitUntil() so the write
    // is guaranteed to finish after the response — never fire-and-forget,
    // which the runtime could silently drop (the cause of "Never" showing
    // for genuinely active users).
    try {
      const nowMs = Date.now();
      if (nowMs - (presenceTouchedAt.get(p.id) || 0) > 5 * 60 * 1000) {
        presenceTouchedAt.set(p.id, nowMs);
        const touch = ensureLastSeenColumn(env.DB).then(() =>
          env.DB.prepare('UPDATE profiles SET last_seen = ? WHERE id = ?')
            .bind(new Date(nowMs).toISOString(), p.id).run()
        ).catch(() => {});
        if (activeCtx) activeCtx.waitUntil(touch);
      }
    } catch (e) {}
    return { email, role, id: p.id, bearerToken: token, isSuperAdmin, isAdmin, verifyError: false };
  } catch (e) {
    return verifyFailed;
  }
}

function jsonResponse(data: any, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: CORS_HEADERS,
  });
}

// Unified emoji reactions (2026-10-01). One reaction per user per item;
// tapping another emoji switches it. HEART is the canonical "bless".
const REACTION_EMOJIS = ['\u2764\uFE0F', '\u{1F64F}', '\u{1F54A}\uFE0F', '\u{1F62E}', '\u{1F622}', '\u{1F44F}'];
const REACTION_HEART = '\u2764\uFE0F';

function isReactionEmoji(e: string): boolean { return REACTION_EMOJIS.indexOf(e) >= 0; }

interface ReactionSummary { counts: Record<string, number>; total: number; myEmoji: string | null; }

// Batched reaction summaries for a page of items: 2 queries total per chunk
// of 50 ids (counts grouped by emoji + the viewer's own reaction).
async function getReactionSummaries(db: any, targetType: string, targetIds: string[], userId: string): Promise<Map<string, ReactionSummary>> {
  const out = new Map<string, ReactionSummary>();
  for (const tid of targetIds) out.set(String(tid), { counts: {}, total: 0, myEmoji: null });
  if (!db || targetIds.length === 0) return out;
  try {
    for (let i = 0; i < targetIds.length; i += 50) {
      const chunk = targetIds.slice(i, i + 50).map(String);
      const placeholders = chunk.map(() => '?').join(',');
      // The two per-chunk queries are independent: run them concurrently
      // instead of as sequential D1 round-trips.
      const [countRows, myRows] = await Promise.all([
        db.prepare(
          `SELECT target_id, emoji, COUNT(*) as cnt FROM reactions WHERE target_type = ? AND target_id IN (${placeholders}) GROUP BY target_id, emoji`
        ).bind(targetType, ...chunk).all<any>(),
        userId
          ? db.prepare(
              `SELECT target_id, emoji FROM reactions WHERE target_type = ? AND target_id IN (${placeholders}) AND user_id = ?`
            ).bind(targetType, ...chunk, userId).all<any>()
          : Promise.resolve(null),
      ]);
      for (const r of (countRows?.results || [])) {
        const key = String(r.target_id);
        const s = out.get(key) || { counts: {}, total: 0, myEmoji: null };
        const n = Number(r.cnt) || 0;
        s.counts[String(r.emoji)] = n;
        s.total += n;
        out.set(key, s);
      }
      for (const r of (myRows?.results || [])) {
        const key = String(r.target_id);
        const s = out.get(key) || { counts: {}, total: 0, myEmoji: null };
        s.myEmoji = String(r.emoji);
        out.set(key, s);
      }
    }
  } catch (e) { /* reactions table missing: summaries stay empty */ }
  return out;
}

// Slim avatar helper shared by reaction/liker payloads: never ship megabytes
// of inline base64; point data-URI avatars at the lazy per-profile URL.
function slimReactionAvatar(userId: string, rawAvatar: string): string {
  const av = String(rawAvatar || '');
  if (/^data:image\//i.test(av)) {
    return 'https://orthodoxconnect.live/profile-avatar/' + encodeURIComponent(String(userId || ''));
  }
  return av;
}

// --- Post translation cache (per Worker isolate) ---
const translateCache = new Map<string, { text: string; src: string | null }>();

function hashStr(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

// Translate one chunk of text. Primary: Cloudflare Workers AI (Llama 3.1 8B instruct)
// (official, no key). Backup: Google's free endpoint. Returns the
// translated text and the detected source language.
// Collapse degenerate repetition loops (same sentence 3+ times in a row)
// that small translation models sometimes produce on long inputs.
function collapseRepeats(s: string): string {
  const parts = s.split(/(?<=[.!?؟…])\s+/);
  const out: string[] = [];
  for (const p of parts) {
    const t = p.trim();
    if (!t) continue;
    const n = out.length;
    if (n >= 2 && out[n - 1] === t && out[n - 2] === t) continue;
    out.push(t);
  }
  return out.join(' ');
}

async function translateChunk(chunk: string, target: string, env: any): Promise<{ text: string; src: string | null }> {
  const arabicChars = (chunk.match(/[\u0600-\u06FF]/g) || []).length;
  const looksArabic = chunk.length > 0 && arabicChars > chunk.length * 0.3;
  const srcName = looksArabic ? 'Arabic' : 'English';
  const tgtName = target === 'ar' ? 'Arabic' : 'English';
  try {
    if (env && env.AI) {
      const out: any = await env.AI.run('@cf/meta/llama-3.1-8b-instruct', {
        messages: [
          {
            role: 'system',
            content:
              'You are a professional ' + srcName + '-to-' + tgtName + ' translator. ' +
              'Output ONLY the translation — no explanations, no preamble, no quotation marks around it. ' +
              'Translate faithfully and naturally; do not repeat sentences.',
          },
          { role: 'user', content: chunk },
        ],
      });
      let t = String((out && out.response) || '').trim();
      t = collapseRepeats(t);
      if (t) return { text: t, src: looksArabic ? 'ar' : 'en' };
    }
  } catch (e) {
    /* fall through to backup */
  }
  const upstream =
    'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=' +
    encodeURIComponent(target) +
    '&dt=t&q=' +
    encodeURIComponent(chunk);
  const resp = await fetch(upstream, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!resp.ok) throw new Error('translate upstream ' + resp.status);
  const data: any = await resp.json();
  const sentences = Array.isArray(data) && Array.isArray(data[0]) ? data[0] : [];
  const text = sentences.map((s: any) => (s && typeof s[0] === 'string' ? s[0] : '')).join('');
  const src = typeof data[2] === 'string' ? data[2] : null;
  return { text, src };
}

// Translate a full post text: splits into small sentence packs (translation
// models can degenerate — repeat one sentence — when fed long inputs), then
// reassembles with paragraph breaks restored.
async function translateTextFull(text: string, target: 'ar' | 'en', env: any): Promise<{ text: string; src: string | null }> {
  const chunks: string[] = [];
  const paraEnds: number[] = [];
  for (const para of text.split(/\n\s*\n/)) {
    const sentences = para.match(/[^.!?؟…\n]+[.!?؟…\n]*/g) || [para];
    let cur = '';
    const flush = () => {
      if (cur) {
        chunks.push(cur);
        cur = '';
      }
    };
    for (const s of sentences) {
      let piece = s.trim();
      if (!piece) continue;
      // Hard-split any single overlong sentence into 500-char slices.
      while (piece.length > 500) {
        const slice = piece.slice(0, 500);
        const cand = cur ? cur + ' ' + slice : slice;
        if (cand.length > 500 && cur) {
          flush();
          cur = slice;
        } else {
          cur = cand;
        }
        piece = piece.slice(500).trim();
      }
      if (!piece) continue;
      const cand = cur ? cur + ' ' + piece : piece;
      if (cand.length > 500 && cur) {
        flush();
        cur = piece;
      } else {
        cur = cand;
      }
    }
    flush();
    paraEnds.push(chunks.length);
  }
  if (!chunks.length) throw new Error('nothing to translate');

  const translatedChunks: string[] = [];
  let detectedSource: string | null = null;
  for (const chunk of chunks) {
    const r = await translateChunk(chunk, target, env);
    translatedChunks.push(r.text);
    if (!detectedSource && r.src) detectedSource = r.src;
  }
  // Reassemble: packs within a paragraph join with spaces, paragraphs
  // join with blank lines.
  const paragraphs: string[] = [];
  let start = 0;
  for (const end of paraEnds) {
    const parts = translatedChunks.slice(start, end).filter((p) => p.trim());
    if (parts.length) paragraphs.push(parts.join(' '));
    start = end;
  }
  const translatedText = paragraphs.join('\n\n').trim();
  if (!translatedText) throw new Error('empty translation');
  return { text: translatedText, src: detectedSource };
}

// Detect a text's dominant language: 'ar', 'en', or null (mixed/unknown).
function detectDominantLang(text: string): 'ar' | 'en' | null {
  const t = (text || '').trim();
  if (t.length < 3) return null;
  const arabicChars = (t.match(/[\u0600-\u06FF]/g) || []).length;
  if (arabicChars > t.length * 0.3) return 'ar';
  if (/[A-Za-z]/.test(t)) return 'en';
  return null;
}

// Background job: translate a new post into the other language once and
// store it in post_translations, so every reader gets it instantly.
async function pretranslatePost(postId: string, content: string, env: any): Promise<void> {
  try {
    if (!postId || !env || !env.DB) return;
    const text = (content || '').trim();
    const src = detectDominantLang(text);
    if (!src) return;
    const target = src === 'ar' ? 'en' : 'ar';
    const existing = await env.DB.prepare(
      'SELECT post_id FROM post_translations WHERE post_id = ? AND lang = ?'
    ).bind(postId, target).first();
    if (existing) return;
    const { text: translated } = await translateTextFull(text, target, env);
    if (translated && translated.trim()) {
      await env.DB.prepare(
        'INSERT OR REPLACE INTO post_translations (post_id, lang, content) VALUES (?, ?, ?)'
      ).bind(postId, target, translated).run();
    }
  } catch (e) {
    console.warn('[pretranslatePost] notice:', e);
  }
}

// Extract a YouTube video id from youtu.be / youtube.com URLs, or null.
function extractYouTubeId(input: any): string | null {
  if (!input || typeof input !== 'string') return null;
  const s = input.trim();
  let m = s.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?[^#]*v=|shorts\/|embed\/|live\/))([A-Za-z0-9_-]{11})/);
  if (m) return m[1];
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  return null;
}

// Check a YouTube video is real and publicly playable (oEmbed 200).
// Used before saving radio live links / tracks so Hany gets an instant
// "this link is dead" instead of a broken embed in the player.
// IMPORTANT: only a 404 blocks the save. Any check failure (network hiccup,
// YouTube throttling the server) fails OPEN so a good link always saves.
async function youTubeVideoPlayable(videoId: string): Promise<boolean> {
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) return false;
  try {
    const r = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent('https://www.youtube.com/watch?v=' + videoId)}&format=json`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36' },
      signal: AbortSignal.timeout(8000),
    });
    if (r.status === 404) return false; // video is gone -> block
    return true; // 200 or unverifiable -> allow
  } catch (e) {
    return true; // check failed -> allow, never block a good link
  }
}

// Use an image URL only if it is a real remote URL (never inline data: URIs,
// which can be hundreds of KB of base64 and break link-preview scrapers).
function safeImgUrl(input: any, fallback: string): string {
  const s = String(input || '').trim();
  if (/^https?:\/\//i.test(s) && s.length < 2000) return s;
  return fallback;
}

function escHtml(s: any): string {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Public share page for a post, live stream, book, or synaxarium day:
// /post/:id, /live/:id, /book/:id, /synax/:MM-DD.
// Crawlers (WhatsApp, Facebook) read the OG tags; humans see a preview
// with a CTA that opens it in the app. No login required.
const COPTIC_MONTHS_EN = [
  'Tout', 'Baba', 'Hator', 'Kiahk', 'Toba', 'Amshir',
  'Baramhat', 'Baramouda', 'Bashans', 'Paona', 'Epep', 'Mesra', 'Nasie',
];
// Cache of the static synaxarium month JSON files, fetched on demand so the
// public /synax/MM-DD share pages can show the day's full story text.
const synaxMonthCache: Record<string, any> = {};
async function getSynaxMonthJson(mm: string): Promise<any | null> {
  if (synaxMonthCache[mm]) return synaxMonthCache[mm];
  try {
    const r = await fetch('https://orthodoxconnect.live/synaxarium/' + mm + '.json');
    if (!r.ok) return null;
    const j = await r.json();
    synaxMonthCache[mm] = j;
    return j;
  } catch (e) { return null; }
}
async function renderSharePage(db: D1Database, kind: string, id: string): Promise<Response> {
  const APP_URL = 'https://orthodoxconnect.live';
  const PLAY_URL = 'https://play.google.com/store/apps/details?id=orthodoxconnect.live';
  const DEFAULT_IMG = APP_URL + '/launchericon-512x512.png';

  let title = 'OrthodoxConnect';
  let desc = 'Faith · Fellowship · Community';
  let image = DEFAULT_IMG;
  let imageW = '512';
  let imageH = '512';
  let bodyHtml = '';
  let appLink = APP_URL + '/';
  let found = false;

  try {
    if (kind === 'live') {
      const s = await db.prepare(
        'SELECT id, title, host_parish, priest_name, is_live, viewers_count, created_at FROM live_streams WHERE id = ?'
      ).bind(id).first<any>();
      if (s) {
        found = true;
        const live = Number(s.is_live) === 1;
        title = String(s.title || 'Live broadcast') + ' — OrthodoxConnect';
        desc = `${s.priest_name || 'Orthodox Church'} · ${s.host_parish || ''}`.trim();
        appLink = APP_URL + '/?live=' + encodeURIComponent(String(s.id));
        bodyHtml = `
          <div class="badge ${live ? 'live' : ''}">${live ? '● LIVE' : 'Broadcast'}</div>
          <h1>${escHtml(s.title || 'Live broadcast')}</h1>
          <p class="meta">${escHtml(s.priest_name || '')} · ${escHtml(s.host_parish || 'Orthodox Church')}</p>
          ${live ? `<p class="meta">🔴 ${escHtml(String(s.viewers_count || 1))} watching now</p>` : ''}`;
      }
    } else if (kind === 'radio') {
      // Radio share: id 'live' = the live broadcast, otherwise a radio_tracks row id.
      // Table reads are best-effort: if the radio tables are missing we still
      // render a generic (found) radio page instead of a 404.
      const radioImg = APP_URL + '/radio-share.png';
      try {
        if (id === 'live') {
          let isLive = false, ytId = '', liveTitle = '';
          try {
            const rs = await db.prepare(`SELECT key, value FROM radio_state WHERE key IN ('is_live','live_youtube_id','live_title')`).all();
            const m: Record<string, string> = {};
            for (const r of ((rs as any).results || [])) m[String((r as any).key)] = String((r as any).value || '');
            isLive = m['is_live'] === '1';
            ytId = m['live_youtube_id'] || '';
            liveTitle = m['live_title'] || '';
          } catch (e) {}
          found = true;
          title = isLive ? `🔴 ${liveTitle || 'Live broadcast'} — OrthodoxConnect Radio` : 'OrthodoxConnect Radio 📻';
          desc = isLive ? 'Tune in now — live on OrthodoxConnect Radio.' : 'Liturgy, hymns and songs — OrthodoxConnect Radio.';
          image = ytId ? `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg` : radioImg;
          if (ytId) { imageW = '480'; imageH = '360'; } else { imageW = '1200'; imageH = '630'; }
          appLink = APP_URL + '/?radioLive=1';
          bodyHtml = `
          <div class="badge ${isLive ? 'live' : ''}">${isLive ? '● LIVE' : '📻 Radio'}</div>
          <h1>${escHtml(liveTitle || 'OrthodoxConnect Radio')}</h1>
          <p class="meta">${isLive ? 'Live now on OrthodoxConnect Radio' : 'Liturgy · Hymns · Songs'}</p>
          ${ytId ? `<a href="${escHtml(appLink)}"><img class="media" src="${escHtml(image)}" alt="Live broadcast" onerror="this.style.display='none'"/></a>` : ''}`;
        } else {
          const t = await db.prepare('SELECT id, title, youtube_id, category FROM radio_tracks WHERE id = ?').bind(id).first<any>();
          if (t) {
            found = true;
            const tTitle = String(t.title || 'Radio track');
            const tYt = String(t.youtube_id || '');
            title = `${tTitle} — OrthodoxConnect Radio`;
            desc = 'On OrthodoxConnect Radio 📻 — liturgy, hymns and songs.';
            image = tYt ? `https://i.ytimg.com/vi/${tYt}/hqdefault.jpg` : radioImg;
            if (tYt) { imageW = '480'; imageH = '360'; } else { imageW = '1200'; imageH = '630'; }
            appLink = APP_URL + '/?track=' + encodeURIComponent(String(t.id));
            bodyHtml = `
          <div class="badge">📻 Radio</div>
          <h1>${escHtml(tTitle)}</h1>
          <p class="meta">OrthodoxConnect Radio</p>
          ${tYt ? `<a href="${escHtml(appLink)}"><img class="media" src="${escHtml(image)}" alt="Track" onerror="this.style.display='none'"/></a>` : ''}`;
          }
        }
      } catch (e) {}
      if (!found) {
        // Generic radio page (e.g. track removed): still a valid share target.
        found = true;
        title = 'OrthodoxConnect Radio 📻';
        desc = 'Liturgy, hymns and songs — OrthodoxConnect Radio.';
        image = radioImg; imageW = '1200'; imageH = '630';
        appLink = APP_URL + '/?radioLive=1';
        bodyHtml = `
          <div class="badge">📻 Radio</div>
          <h1>OrthodoxConnect Radio</h1>
          <p class="meta">Liturgy · Hymns · Songs</p>`;
      }
    } else if (kind === 'event') {
      // Public event share page: no login required. Shows title, date/time,
      // location, description and image, with a CTA deep-linking into the app.
      const e = await db.prepare(
        'SELECT id, title, description, date, time, location_type, location_address, virtual_link, category, parish, host_name, image_url FROM events WHERE id = ?'
      ).bind(id).first<any>();
      if (e) {
        found = true;
        const eTitle = String(e.title || 'Parish Event');
        const eDate = String(e.date || '');
        const eTime = String(e.time || '');
        const eLoc = String(e.location_address || e.virtual_link || '');
        const eDesc = String(e.description || '');
        const eImg = safeImgUrl(e.image_url, DEFAULT_IMG);
        let dateLabel = eDate;
        try {
          const dd = new Date(eDate + 'T12:00:00');
          if (!isNaN(dd.getTime())) dateLabel = dd.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
        } catch (e2) {}
        title = `${eTitle} — OrthodoxConnect`;
        desc = [dateLabel, eTime, String(e.parish || ''), eLoc].filter(Boolean).join(' \u00b7 ');
        if (eDesc) desc = (desc ? desc + ' \u2014 ' : '') + eDesc.slice(0, 160);
        image = eImg;
        if (eImg !== DEFAULT_IMG) { imageW = '1200'; imageH = '630'; }
        appLink = APP_URL + '/?event=' + encodeURIComponent(String(e.id));
        bodyHtml = `
          <div class="badge">📅 Event</div>
          <h1>${escHtml(eTitle)}</h1>
          <p class="meta">${escHtml([dateLabel, eTime].filter(Boolean).join(' \u00b7 '))}</p>
          <p class="meta">📍 ${escHtml(eLoc || String(e.parish || 'Orthodox Church'))}</p>
          ${eImg !== DEFAULT_IMG ? `<img class="media" src="${escHtml(eImg)}" alt="Event" onerror="this.style.display='none'"/>` : ''}
          ${eDesc ? `<p class="content">${escHtml(eDesc.length > 500 ? eDesc.slice(0, 500) + '\u2026' : eDesc)}</p>` : ''}
          <p class="meta">Hosted by ${escHtml(String(e.host_name || e.parish || 'Orthodox Church'))}</p>`;
      }
    } else if (kind === 'book') {
      const b = await db.prepare(
        'SELECT id, title_ar, title_en, author_ar, author_en, category, description, cover_image_url FROM books WHERE id = ?'
      ).bind(id).first<any>();
      if (b) {
        found = true;
        const bTitle = String(b.title_ar || b.title_en || 'Book');
        const bAuthor = String(b.author_ar || b.author_en || '');
        const isAudio = b.category === 'audiobook';
        const bDesc = String(b.description || '').slice(0, 200);
        title = `${bTitle} — OrthodoxConnect Library`;
        desc = bAuthor + (bDesc ? ` · ${bDesc}` : '') || 'A book from the OrthodoxConnect library.';
        const cover = safeImgUrl(b.cover_image_url, '');
        image = cover || DEFAULT_IMG;
        if (cover) { imageW = '1200'; imageH = '630'; }
        appLink = APP_URL + '/?book=' + encodeURIComponent(String(b.id));
        bodyHtml = `
          <div class="badge">${isAudio ? '&#127911; Audiobook' : '&#128214; Book'}</div>
          <h1>${escHtml(bTitle)}</h1>
          ${bAuthor ? `<p class="meta">${escHtml(bAuthor)}</p>` : ''}
          ${cover ? `<img class="media" src="${escHtml(cover)}" alt="Book cover" onerror="this.style.display='none'"/>` : ''}
          ${bDesc ? `<p class="content">${escHtml(bDesc)}</p>` : ''}
          <div class="meta">&#128214; OrthodoxConnect Library</div>`;
      }
    } else if (kind === 'synax') {
      // Synaxarium day share: id is "MM-DD" (Coptic month/day). Uses the real
      // day titles baked in at build time (src/synaxTitles.ts).
      const m = /^(\d{2})-(\d{2})$/.exec(String(id || ''));
      if (m) {
        const mo = Number(m[1]), da = Number(m[2]);
        const valid = mo >= 1 && mo <= 13 && da >= 1 && (mo === 13 ? da <= 6 : da <= 30);
        const dayTitles = valid ? SYNAX_TITLES[String(id)] : undefined;
        if (valid && dayTitles) {
          found = true;
          const dateLabel = `${da} ${COPTIC_MONTHS_EN[mo - 1]}`;
          const arTitles = dayTitles.ar || [];
          const enTitles = dayTitles.en || [];
          const mainTitle = arTitles[0] || enTitles[0] || 'Daily Synaxarium';
          const extra = Math.max(arTitles.length, enTitles.length) - 1;
          title = `${mainTitle} — OrthodoxConnect`;
          const teaser = dayTitles.teaser_ar || dayTitles.teaser_en || '';
          const rtl = arTitles.length > 0 ? ' dir="rtl" style="text-align:right"' : '';
          desc = teaser
            || (`The saints, martyrs, and commemorations of ${dateLabel} — full text in English and Arabic.`);
          image = APP_URL + '/synax-share.png';
          imageW = '2240';
          imageH = '1120';
          appLink = APP_URL + '/?synax=' + encodeURIComponent(String(id));
          const titleList = (arTitles.length ? arTitles : enTitles)
            .map((t) => `<p class="content"${rtl}>• ${escHtml(t)}</p>`).join('');
          // Full story text: fetch the static month JSON (cached per isolate)
          // so visitors can read the whole day right on the share page.
          let storyHtml = '';
          try {
            const monthJson = await getSynaxMonthJson(m[1]);
            const entry = monthJson ? monthJson[String(da)] : null;
            const fullText = String((entry && (entry.ar_text || entry.text)) || '');
            if (fullText) {
              storyHtml = fullText.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
                .map((p) => `<p class="content"${rtl}>${escHtml(p)}</p>`).join('');
            }
          } catch (e) {}
          // Prev / next day navigation (Coptic calendar: 12x30 + 6 epagomenal days).
          const monthLen = (x: number) => (x === 13 ? 6 : 30);
          let pMo = mo, pDa = da - 1;
          if (pDa < 1) { pMo = mo === 1 ? 13 : mo - 1; pDa = monthLen(pMo); }
          let nMo = mo, nDa = da + 1;
          if (nDa > monthLen(mo)) { nMo = mo === 13 ? 1 : mo + 1; nDa = 1; }
          const pad2 = (x: number) => String(x).padStart(2, '0');
          const navHtml = `<div class="synax-nav">`
            + `<a href="/synax/${pad2(pMo)}-${pad2(pDa)}">← ${escHtml(pDa + ' ' + COPTIC_MONTHS_EN[pMo - 1])}</a>`
            + `<a href="/synax/${pad2(nMo)}-${pad2(nDa)}">${escHtml(nDa + ' ' + COPTIC_MONTHS_EN[nMo - 1])} →</a></div>`;
          bodyHtml = `
          <div class="badge">📖 Synaxarium</div>
          <h1${rtl}>${escHtml(mainTitle)}</h1>
          <p class="meta">${escHtml(dateLabel)} · Coptic calendar</p>
          ${titleList}
          ${storyHtml || (teaser ? `<p class="content"${rtl}>${escHtml(teaser)}</p>` : '')}
          ${navHtml}
          <div class="meta">📖 OrthodoxConnect Synaxarium</div>`;
        }
      }
    } else if (kind === 'marketplace') {
      // Marketplace listing share: public, no login. Shows title, price,
      // seller, description and the cover photo with OG tags.
      const l = await db.prepare(
        'SELECT id, title, description, price, category, images, seller_name, church_name FROM marketplace_listings WHERE id = ?'
      ).bind(id).first<any>();
      if (l) {
        found = true;
        const lTitle = String(l.title || 'Marketplace listing');
        const lDesc = String(l.description || '').slice(0, 200);
        const lPrice = String(l.price || '').trim();
        const priceLabel = lPrice ? (/^\$/.test(lPrice) ? lPrice : '$' + lPrice) : '';
        let lImg = '';
        try {
          const imgs = JSON.parse(String(l.images || '[]'));
          if (Array.isArray(imgs) && imgs.length) lImg = String(imgs[0] || '');
        } catch (e) {}
        const isDataImg = /^data:image\//i.test(lImg);
        const dataImgUrl = APP_URL + '/marketplace-image/' + encodeURIComponent(String(l.id));
        const cover = isDataImg ? dataImgUrl : safeImgUrl(lImg, '');
        title = `${lTitle} — OrthodoxConnect Marketplace`;
        desc = (priceLabel ? priceLabel + ' \u00b7 ' : '') + (lDesc || 'A listing on the OrthodoxConnect marketplace.');
        image = cover || DEFAULT_IMG;
        if (cover) { imageW = '1200'; imageH = '630'; }
        appLink = APP_URL + '/?listing=' + encodeURIComponent(String(l.id));
        bodyHtml = `
          <div class="badge">\uD83C\uDFF7\uFE0F Marketplace</div>
          <h1>${escHtml(lTitle)}</h1>
          ${priceLabel ? `<p class="meta" style="font-size:18px;font-weight:bold;color:#7a5c2e">${escHtml(priceLabel)}</p>` : ''}
          <p class="meta">${escHtml(String(l.seller_name || l.church_name || 'OrthodoxConnect member'))}</p>
          ${cover ? `<img class="media" src="${escHtml(cover)}" alt="Listing photo" onerror="this.style.display='none'"/>` : ''}
          ${lDesc ? `<p class="content">${escHtml(lDesc.length > 500 ? lDesc.slice(0, 500) + '\u2026' : lDesc)}</p>` : ''}
          <div class="meta">\uD83C\uDFF7\uFE0F OrthodoxConnect Marketplace</div>`;
      }
    } else {
      const p = await db.prepare(
        'SELECT id, content, video_id, author_name, author_parish, author_avatar, image_url, likes_count, comments_count, created_at FROM posts WHERE id = ?'
      ).bind(id).first<any>();
      if (p) {
        found = true;
        const text = String(p.content || '');
        const ytId = extractYouTubeId(p.video_id);
        const rawImg = String(p.image_url || '');
        const isDataImg = /^data:image\//i.test(rawImg);
        const dataImgUrl = APP_URL + '/post-image/' + encodeURIComponent(String(p.id));
        const postImg = ytId
          ? `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`
          : isDataImg
            ? dataImgUrl
            : safeImgUrl(p.image_url, DEFAULT_IMG);
        if (ytId) { imageW = '480'; imageH = '360'; }
        title = `${p.author_name || 'Orthodox Parishioner'} on OrthodoxConnect`;
        // OG description must never be a raw URL: video posts often carry
        // only the video link as their content, and Facebook would show
        // that bare link as the card's text. Use a clean line instead.
        const trimmedText = text.trim();
        const urlOnlyText = !trimmedText || /^https?:\/\/\S+$/.test(trimmedText);
        const isVideoPost = Boolean(ytId || p.video_id);
        if (!urlOnlyText) {
          desc = trimmedText.length > 200 ? trimmedText.slice(0, 200) + '…' : trimmedText;
        } else if (isVideoPost) {
          desc = 'Watch this video on OrthodoxConnect';
        } else {
          desc = 'Faith · Fellowship · Community';
        }
        image = postImg;
        if (!ytId && postImg !== DEFAULT_IMG) { imageW = '1200'; imageH = '630'; }
        appLink = APP_URL + '/?post=' + encodeURIComponent(String(p.id));
        const dateStr = p.created_at ? new Date(String(p.created_at)).toLocaleDateString() : '';
        const avatarSrc = safeImgUrl(p.author_avatar, DEFAULT_IMG);
        bodyHtml = `
          <div class="author">
            <img class="avatar" src="${escHtml(avatarSrc)}" alt="" onerror="this.style.display='none'"/>
            <div>
              <div class="author-name">${escHtml(p.author_name || 'Orthodox Parishioner')}</div>
              <div class="meta">${escHtml(p.author_parish || 'Orthodox Church')}${dateStr ? ' · ' + escHtml(dateStr) : ''}</div>
            </div>
          </div>
          ${text ? `<p class="content">${escHtml(text)}</p>` : ''}
          ${ytId ? `<a href="${escHtml(appLink)}"><img class="media" src="${escHtml(postImg)}" alt="Video thumbnail"/></a>` : ''}
          ${!ytId && (isDataImg || safeImgUrl(p.image_url, '')) ? `<img class="media" src="${escHtml(isDataImg ? dataImgUrl : safeImgUrl(p.image_url, DEFAULT_IMG))}" alt="Post image" onerror="this.style.display='none'"/>` : ''}
          <div class="meta">❤ ${escHtml(String(p.likes_count || 0))} &nbsp; 💬 ${escHtml(String(p.comments_count || 0))}</div>`;
      }
    }
  } catch (e) {}

  if (!bodyHtml) {
    bodyHtml = `<h1>OrthodoxConnect</h1><p class="meta">This post is no longer available.</p>`;
  }

  const pageUrl = APP_URL + (kind === 'live' ? '/live/' : kind === 'book' ? '/book/' : kind === 'synax' ? '/synax/' : kind === 'radio' ? '/radio/' : kind === 'event' ? '/event/' : kind === 'marketplace' ? '/marketplace/' : '/post/') + encodeURIComponent(id);
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${escHtml(title)}</title>
<meta property="og:type" content="article"/>
<meta property="og:site_name" content="OrthodoxConnect"/>
<meta property="og:title" content="${escHtml(title)}"/>
<meta property="og:description" content="${escHtml(desc)}"/>
<meta property="og:image" content="${escHtml(image)}"/>
<meta property="og:image:width" content="${imageW}"/>
<meta property="og:image:height" content="${imageH}"/>
<meta property="og:image:alt" content="${escHtml(title)}"/>
<meta property="og:url" content="${escHtml(pageUrl)}"/>
<meta name="twitter:card" content="summary_large_image"/>
<meta name="twitter:title" content="${escHtml(title)}"/>
<meta name="twitter:description" content="${escHtml(desc)}"/>
<meta name="twitter:image" content="${escHtml(image)}"/>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: Georgia, 'Times New Roman', serif; background: #f3e9d2; color: #3a2c1a; min-height: 100vh; display: flex; flex-direction: column; align-items: center; padding: 24px 16px; }
  .brand { display: flex; align-items: center; gap: 10px; margin-bottom: 20px; }
  .brand img { width: 44px; height: 44px; border-radius: 12px; }
  .brand span { font-size: 20px; font-weight: bold; color: #7a5c2e; }
  .card { width: 100%; max-width: 560px; background: #fffdf6; border: 2px solid #c9a227; border-radius: 20px; padding: 22px; box-shadow: 0 8px 30px rgba(122,92,46,.18); }
  .author { display: flex; align-items: center; gap: 12px; margin-bottom: 14px; }
  .avatar { width: 48px; height: 48px; border-radius: 50%; object-fit: cover; border: 2px solid #c9a227; }
  .author-name { font-weight: bold; font-size: 16px; }
  .meta { font-size: 13px; color: #8a6d3b; margin-top: 2px; }
  h1 { font-size: 22px; margin-bottom: 8px; color: #3a2c1a; }
  .content { font-size: 16px; line-height: 1.65; white-space: pre-wrap; word-wrap: break-word; margin: 12px 0; }
  .media { width: 100%; border-radius: 14px; margin-top: 10px; border: 1px solid #e0c987; }
  .badge { display: inline-block; font-size: 12px; font-weight: bold; letter-spacing: 1px; padding: 5px 12px; border-radius: 20px; background: #7a5c2e; color: #fff; margin-bottom: 10px; }
  .badge.live { background: #b91c1c; }
  .cta { width: 100%; max-width: 560px; margin-top: 20px; display: flex; flex-direction: column; gap: 10px; }
  .btn { display: block; text-align: center; text-decoration: none; font-weight: bold; font-size: 17px; padding: 15px; border-radius: 16px; }
  .btn-primary { background: #7a5c2e; color: #fff; box-shadow: 0 4px 14px rgba(122,92,46,.35); }
  .btn-secondary { background: transparent; color: #7a5c2e; border: 2px solid #7a5c2e; }
  .synax-nav { display: flex; justify-content: space-between; margin-top: 14px; }
  .synax-nav a { color: #7a5c2e; font-weight: bold; text-decoration: none; font-size: 15px; }
  .foot { margin-top: 18px; font-size: 12px; color: #8a6d3b; text-align: center; }
</style>
</head>
<body>
  <div class="brand"><img src="${DEFAULT_IMG}" alt="OrthodoxConnect"/><span>OrthodoxConnect</span></div>
  <div class="card">${bodyHtml}</div>
  <div class="cta">
    <a class="btn btn-primary" href="${escHtml(appLink)}">Open in OrthodoxConnect</a>
    <a class="btn btn-secondary" href="${PLAY_URL}">Get the App</a>
  </div>
  <p class="foot">Faith · Fellowship · Community</p>
</body>
</html>`;
  return new Response(html, {
    status: found ? 200 : 404,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=300' },
  });
}

export function extractBunnyVideoGuid(input?: string | null): string | null {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  const guidRegex = /([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/;
  const match = trimmed.match(guidRegex);
  if (match) return match[1];

  if (/^[0-9a-zA-Z_-]{10,}$/.test(trimmed) && !trimmed.startsWith('http')) {
    return trimmed;
  }

  return trimmed;
}

// Schema migrations are idempotent; run them once per worker isolate and
// cache the promise so every API request doesn't pay the check cost.
let schemaEnsuredPromise: Promise<void> | null = null;
function ensureD1TablesOnce(db: D1Database): Promise<void> {
  if (!schemaEnsuredPromise) {
    schemaEnsuredPromise = ensureD1Tables(db).catch((e) => {
      console.warn('[ensureD1TablesOnce] failed, will retry on next request:', e);
      schemaEnsuredPromise = null;
    });
  }
  return schemaEnsuredPromise;
}

// ---------------------------------------------------------------------------
// OrthodoxConnect Community Bots — clearly-labeled automated daily posts.
// ---------------------------------------------------------------------------
// These are OFFICIAL bots, never humans in disguise:
// - every bot profile id starts with "bot-"
// - display names carry a 🤖 and bios state "I am not a human"
// - the frontend renders a BOT badge next to the name (see PostCard.tsx)
// A daily cron trigger (wrangler.toml [triggers]) runs runCommunityBots().
// Post ids embed the date (botpost-<botid>-YYYY-MM-DD) so re-runs and
// manual seeds are idempotent.

interface CommunityBotDef {
  id: string;
  name: string;
  parish: string;
  bio: string;
  avatar: string;
}

const COMMUNITY_BOTS: CommunityBotDef[] = [
  {
    id: 'bot-daily-verse',
    name: 'Daily Verse 🤖',
    parish: 'OrthodoxConnect',
    bio: 'Official OrthodoxConnect bot 🤖 — I post one Bible verse every morning. I am not a human.',
    avatar:
      'https://images.unsplash.com/photo-1504052434569-70ad5836ab65?auto=format&fit=crop&q=80&w=200',
  },
  {
    id: 'bot-saint-of-day',
    name: 'Saint of the Day 🤖',
    parish: 'OrthodoxConnect',
    bio: 'Official OrthodoxConnect bot 🤖 — I share one saint story every morning. I am not a human.',
    avatar:
      'https://images.unsplash.com/photo-1438032005730-c779502df39b?auto=format&fit=crop&q=80&w=200',
  },
  {
    id: 'bot-church-calendar',
    name: 'Church Calendar 🤖',
    parish: 'OrthodoxConnect',
    bio: 'Official OrthodoxConnect bot 🤖 — feasts, fasts and liturgical reminders. I am not a human.',
    avatar:
      'https://images.unsplash.com/photo-1506784983877-45594efa4cbe?auto=format&fit=crop&q=80&w=200',
  },
  {
    id: 'bot-movie-of-day',
    name: 'Movie of the Day 🤖',
    parish: 'OrthodoxConnect',
    bio: 'Official OrthodoxConnect bot 🤖 — I share one film from the Coptic Cinema every morning. Press play, it plays right in the feed. I am not a human.',
    avatar:
      'https://images.unsplash.com/photo-1489599849927-2ee91cede3ba?auto=format&fit=crop&q=80&w=200',
  },
  {
    id: 'bot-sermon-of-day',
    name: 'Sermon of the Day 🤖',
    parish: 'OrthodoxConnect',
    bio: 'Official OrthodoxConnect bot 🤖 — I share one sermon from the library every morning. I am not a human.',
    avatar:
      'https://images.unsplash.com/photo-1475721027785-f74eccf877e2?auto=format&fit=crop&q=80&w=200',
  },
  {
    id: 'bot-job-of-day',
    name: 'Job of the Day 🤖',
    parish: 'OrthodoxConnect',
    bio: 'Official OrthodoxConnect bot 🤖 — I spotlight the newest opening from the Jobs board. I never post the same job twice. I am not a human.',
    avatar:
      'https://images.unsplash.com/photo-1454165804606-c3d57bc86b40?auto=format&fit=crop&q=80&w=200',
  },
  {
    id: 'bot-orthodox-news',
    name: 'Orthodox News 🤖',
    parish: 'OrthodoxConnect',
    bio: 'Official OrthodoxConnect bot 🤖 — I share the morning\'s top Orthodox headlines with links to the full stories at their sources. I am not a human.',
    avatar:
      'https://images.unsplash.com/photo-1504711434969-e33886168f5c?auto=format&fit=crop&q=80&w=200',
  },
];

interface VerseItem {
  en: string;
  ar: string;
  refEn: string;
  refAr: string;
}

const DAILY_VERSES: VerseItem[] = [
  {
    en: 'For God so loved the world that He gave His only begotten Son, that whoever believes in Him should not perish but have everlasting life.',
    ar: 'لأنه هكذا أحب الله العالم حتى بذل ابنه الوحيد، لكي لا يهلك كل من يؤمن به بل تكون له الحياة الأبدية.',
    refEn: 'John 3:16',
    refAr: 'يوحنا 3:16',
  },
  {
    en: 'I can do all things through Christ who strengthens me.',
    ar: 'أستطيع كل شيء في المسيح الذي يقويني.',
    refEn: 'Philippians 4:13',
    refAr: 'فيلبي 4:13',
  },
  {
    en: 'The Lord is my shepherd; I shall not want.',
    ar: 'الرب راعيّ فلا يعوزني شيء.',
    refEn: 'Psalm 23:1',
    refAr: 'مزمور 23:1',
  },
  {
    en: 'And we know that all things work together for good to those who love God.',
    ar: 'ونحن نعلم أن كل الأشياء تعمل معاً للخير للذين يحبون الله.',
    refEn: 'Romans 8:28',
    refAr: 'رومية 8:28',
  },
  {
    en: 'Trust in the Lord with all your heart, and lean not on your own understanding.',
    ar: 'توكل على الرب بكل قلبك، وعلى فهمك لا تعتمد.',
    refEn: 'Proverbs 3:5',
    refAr: 'أمثال 3:5',
  },
  {
    en: 'Fear not, for I am with you; be not dismayed, for I am your God.',
    ar: 'لا تخف لأني معك، لا تتلفت لأني إلهك.',
    refEn: 'Isaiah 41:10',
    refAr: 'إشعياء 41:10',
  },
  {
    en: 'Come to Me, all you who labor and are heavy laden, and I will give you rest.',
    ar: 'تعالوا إليّ يا جميع المتعبين والثقيلي الأحمال، وأنا أريحكم.',
    refEn: 'Matthew 11:28',
    refAr: 'متى 11:28',
  },
  {
    en: 'God is our refuge and strength, a very present help in trouble.',
    ar: 'الله لنا ملجأ وقوة، عوناً في الضيقات وُجد شديداً.',
    refEn: 'Psalm 46:1',
    refAr: 'مزمور 46:1',
  },
  {
    en: 'Be strong and of good courage; do not be afraid, for the Lord your God is with you wherever you go.',
    ar: 'تشدد وتشجع، لا ترهب ولا ترتعب، لأن الرب إلهك معك حيثما تذهب.',
    refEn: 'Joshua 1:9',
    refAr: 'يشوع 1:9',
  },
  {
    en: 'Now may the God of hope fill you with all joy and peace in believing.',
    ar: 'وليملأكم إله الرجاء كل فرح وسلام في الإيمان.',
    refEn: 'Romans 15:13',
    refAr: 'رومية 15:13',
  },
  {
    en: 'Your word is a lamp to my feet and a light to my path.',
    ar: 'سراج لرجلي كلامك ونور لسبيلي.',
    refEn: 'Psalm 119:105',
    refAr: 'مزمور 119:105',
  },
  {
    en: 'Let your light so shine before men, that they may see your good works and glorify your Father in heaven.',
    ar: 'فليضئ نوركم هكذا قدام الناس، لكي يروا أعمالكم الحسنة ويمجدوا أباكم الذي في السماوات.',
    refEn: 'Matthew 5:16',
    refAr: 'متى 5:16',
  },
  {
    en: 'Let all that you do be done with love.',
    ar: 'لتكن كل أموركم في محبة.',
    refEn: '1 Corinthians 16:14',
    refAr: 'كورنثوس الأولى 16:14',
  },
  {
    en: 'Delight yourself also in the Lord, and He shall give you the desires of your heart.',
    ar: 'تلذذ بالرب فيعطيك سؤل قلبك.',
    refEn: 'Psalm 37:4',
    refAr: 'مزمور 37:4',
  },
  {
    en: 'But those who wait on the Lord shall renew their strength; they shall mount up with wings like eagles.',
    ar: 'وأما منتظرو الرب فيجددون قوة، يرفعون أجنحة كالنسور.',
    refEn: 'Isaiah 40:31',
    refAr: 'إشعياء 40:31',
  },
  {
    en: 'Peace I leave with you, My peace I give to you; not as the world gives do I give to you.',
    ar: 'سلاماً أترك لكم، سلامي أعطيكم، ليس كما يعطي العالم أعطيكم أنا.',
    refEn: 'John 14:27',
    refAr: 'يوحنا 14:27',
  },
  {
    en: 'Be anxious for nothing, but in everything by prayer and supplication, with thanksgiving, let your requests be made known to God.',
    ar: 'لا تهتموا بشيء، بل في كل شيء بالصلاة والدعاء مع الشكر، لتُعلم طلباتكم لدى الله.',
    refEn: 'Philippians 4:6',
    refAr: 'فيلبي 4:6',
  },
  {
    en: 'Oh, taste and see that the Lord is good; blessed is the man who trusts in Him!',
    ar: 'ذوقوا وانظروا ما أطيب الرب! طوبى للرجل المتوكل عليه.',
    refEn: 'Psalm 34:8',
    refAr: 'مزمور 34:8',
  },
  {
    en: 'He has shown you, O man, what is good; and what does the Lord require of you but to do justly, to love mercy, and to walk humbly with your God?',
    ar: 'قد أخبرك أيها الإنسان ما هو صالح، وماذا يطلب منك الرب إلا أن تصنع الحق وتحب الرحمة وتسلك متواضعاً مع إلهك.',
    refEn: 'Micah 6:8',
    refAr: 'ميخا 6:8',
  },
  {
    en: 'But seek first the kingdom of God and His righteousness, and all these things shall be added to you.',
    ar: 'لكن اطلبوا أولاً ملكوت الله وبره، وهذه كلها تُزاد لكم.',
    refEn: 'Matthew 6:33',
    refAr: 'متى 6:33',
  },
  {
    en: 'Cast your burden on the Lord, and He shall sustain you.',
    ar: 'ألق على الرب همك فهو يعولك.',
    refEn: 'Psalm 55:22',
    refAr: 'مزمور 55:22',
  },
  {
    en: 'For God has not given us a spirit of fear, but of power and of love and of a sound mind.',
    ar: 'لأن الله لم يعطنا روح الفشل، بل روح القوة والمحبة والنصح.',
    refEn: '2 Timothy 1:7',
    refAr: 'تيموثاوس الثانية 1:7',
  },
  {
    en: 'Now faith is the substance of things hoped for, the evidence of things not seen.',
    ar: 'وأما الإيمان فهو الثقة بما يُرجى والإيقان بأمور لا تُرى.',
    refEn: 'Hebrews 11:1',
    refAr: 'عبرانيين 11:1',
  },
  {
    en: 'He who dwells in the secret place of the Most High shall abide under the shadow of the Almighty.',
    ar: 'الساكن في ستر العلي، في ظل القدير يبيت.',
    refEn: 'Psalm 91:1',
    refAr: 'مزمور 91:1',
  },
  {
    en: 'If any of you lacks wisdom, let him ask of God, who gives to all liberally.',
    ar: 'وإنما إن كان أحدكم تعوزه حكمة، فليطلب من الله الذي يعطي الجميع بسخاء.',
    refEn: 'James 1:5',
    refAr: 'يعقوب 1:5',
  },
  {
    en: 'We love Him because He first loved us.',
    ar: 'نحن نحبه لأنه هو أحبنا أولاً.',
    refEn: '1 John 4:19',
    refAr: 'يوحنا الأولى 4:19',
  },
  {
    en: 'This is the day the Lord has made; we will rejoice and be glad in it.',
    ar: 'هذا هو اليوم الذي صنعه الرب، نبتهج ونفرح فيه.',
    refEn: 'Psalm 118:24',
    refAr: 'مزمور 118:24',
  },
  {
    en: 'And whatever you do, do it heartily, as to the Lord and not to men.',
    ar: 'وكل ما فعلتم، فاعملوا من القلب، كما للرب ليس للناس.',
    refEn: 'Colossians 3:23',
    refAr: 'كولوسي 3:23',
  },
  {
    en: "Through the Lord's mercies we are not consumed, because His compassions fail not. They are new every morning; great is Your faithfulness.",
    ar: 'إنه من إحسانات الرب أننا لم نفن، لأن مراحمه لا تزول. هي جديدة في كل صباح. عظيمة أمانتك.',
    refEn: 'Lamentations 3:22-23',
    refAr: 'مراثي إرميا 3:22-23',
  },
  {
    en: 'And God will wipe away every tear from their eyes; there shall be no more death, nor sorrow, nor crying.',
    ar: 'وسيمسح الله كل دمعة من عيونهم، والموت لا يكون فيما بعد، ولا يكون حزن ولا صراخ.',
    refEn: 'Revelation 21:4',
    refAr: 'رؤيا 21:4',
  },
];

interface SaintItem {
  en: string;
  ar: string;
}

const SAINTS_OF_DAY: SaintItem[] = [
  {
    en: 'St. Mary the Theotokos — the Mother of God and our loving intercessor in heaven.',
    ar: 'السيدة العذراء مريم والدة الإله — أمنا وشفيعتنا في السماء.',
  },
  {
    en: 'St. Anthony the Great — left everything to follow Christ in the desert and became the father of monasticism.',
    ar: 'القديس أنطونيوس الكبير — ترك كل شيء وتبع المسيح في البرية، فصار أب الرهبنة.',
  },
  {
    en: 'St. Athanasius the Apostolic — the fearless defender of the faith against Arianism.',
    ar: 'القديس أثناسيوس الرسولي — المدافع الشجاع عن الإيمان ضد الأريوسية.',
  },
  {
    en: 'St. Cyril of Alexandria — the Pillar of Faith who defended the Theotokos at Ephesus.',
    ar: 'القديس كيرلس عمود الدين — حامي لقب والدة الإله في مجمع أفسس.',
  },
  {
    en: 'St. Mark the Apostle — who brought the Gospel to Egypt and founded our Coptic Church.',
    ar: 'القديس مرقس الرسول — كاروز الديار المصرية ومؤسس كنيستنا القبطية.',
  },
  {
    en: 'St. Mina the Wonder-Worker — whose miracles are countless and whose monastery draws millions.',
    ar: 'القديس مارمينا العجائبي — عجائبه لا تُحصى وديره يقصده الملايين.',
  },
  {
    en: 'St. George the Great Martyr — the brave soldier of Christ.',
    ar: 'القديس مارجرجس الشهيد العظيم — الجندي الشجاع للمسيح.',
  },
  {
    en: 'St. Demiana — the pure virgin martyr who chose Christ above all.',
    ar: 'القديسة دميانة — الشهيدة العفيفة التي اختارت المسيح فوق كل شيء.',
  },
  {
    en: 'St. Moses the Black — from a life of sin to a giant of repentance and sainthood.',
    ar: 'القديس موسى الأسود — من حياة الخطية إلى عملاق التوبة والقداسة.',
  },
  {
    en: 'St. Pachomius — founder of communal monastic life.',
    ar: 'القديس باخوميوس — مؤسس حياة الشركة الرهبانية.',
  },
  {
    en: 'St. Macarius the Great — the lamp of the desert of Scetis.',
    ar: 'القديس مقاريوس الكبير — مصباح برية شيهيت.',
  },
  {
    en: 'St. Shenouda the Archimandrite — the great leader of the White Monastery.',
    ar: 'القديس شنودة رئيس المتوحدين — القائد العظيم للدير الأبيض.',
  },
  {
    en: 'St. Pope Kyrillos VI — the man of prayer whose miracles continue to this day.',
    ar: 'البابا كيرلس السادس — رجل الصلاة الذي ما زالت عجائبه حتى اليوم.',
  },
  {
    en: 'St. Abanoub — the child martyr who confessed Christ boldly.',
    ar: 'القديس أبانوب — الشهيد الطفل الذي اعترف بالمسيح بشجاعة.',
  },
  {
    en: 'St. Barbara — the wise virgin martyr.',
    ar: 'القديسة بربارة — الشهيدة العذراء الحكيمة.',
  },
  {
    en: 'St. Philopateer Mercurius — the saint with the two swords.',
    ar: 'القديس فيلوباتير مرقوريوس — القديس ذو السيفين.',
  },
  {
    en: 'St. Marina the Martyr — who defeated the devil and confessed Christ.',
    ar: 'القديسة مارينا الشهيدة — التي غلبت الشيطان واعترفت بالمسيح.',
  },
  {
    en: 'St. John the Baptist — the Forerunner who prepared the way of the Lord.',
    ar: 'القديس يوحنا المعمدان — السابق الذي أعد طريق الرب.',
  },
  {
    en: 'St. Stephen — the first martyr and archdeacon, full of faith and the Holy Spirit.',
    ar: 'القديس استفانوس — أول الشهداء ورئيس الشمامسة، المملوء إيماناً وروحاً قدساً.',
  },
  {
    en: 'St. Paul the Apostle — from persecutor to the great preacher to the nations.',
    ar: 'القديس بولس الرسول — من مضطهد إلى الكارز العظيم للأمم.',
  },
  {
    en: 'St. Peter the Apostle — the rock on whom Christ built His Church.',
    ar: 'القديس بطرس الرسول — الصخرة التي بنى عليها المسيح كنيسته.',
  },
  {
    en: 'St. Thomas the Apostle — whose doubt turned into the greatest confession: "My Lord and my God!"',
    ar: 'القديس توما الرسول — الذي تحول شكه إلى أعظم اعتراف: "ربي وإلهي!"',
  },
  {
    en: 'St. Mary Magdalene — the first witness of the Resurrection.',
    ar: 'القديسة مريم المجدلية — أول شاهدة للقيامة.',
  },
  {
    en: 'St. Verena — who served the sick and taught cleanliness in Switzerland.',
    ar: 'القديسة فيرينا — التي خدمت المرضى وعلّمت النظافة في سويسرا.',
  },
  {
    en: 'St. Simon the Tanner — through whose faith the Mokattam mountain was moved.',
    ar: 'القديس سمعان الخراز — الذي بإيمانه انتقل جبل المقطم.',
  },
  {
    en: 'St. Bishoy — the beloved of Christ, who washed the feet of the Lord.',
    ar: 'القديس أنبا بيشوي — حبيب المسيح الذي غسل قدمي الرب.',
  },
  {
    en: 'St. Paula — the first hermit, who lived a hidden life of prayer in the desert.',
    ar: 'القديس أنبا بولا — أول السواح، عاش حياة الصلاة الخفية في البرية.',
  },
  {
    en: 'St. Didymus the Blind — the brilliant blind teacher of Alexandria.',
    ar: 'القديس ديديموس الضرير — المعلم السكندري البصير رغم العمى.',
  },
  {
    en: 'St. Clement of Alexandria — the great teacher of the Catechetical School.',
    ar: 'القديس إكليمنضس السكندري — المعلم العظيم للمدرسة اللاهوتية.',
  },
  {
    en: 'St. Severus of Antioch — the great defender of the Orthodox faith.',
    ar: 'القديس ساويرس الأنطاكي — المدافع العظيم عن الإيمان الأرثوذكسي.',
  },
];

function botDayOfYear(d: Date): number {
  const start = Date.UTC(d.getUTCFullYear(), 0, 0);
  return Math.floor((d.getTime() - start) / 86400000);
}

// Bot post photos (Hany 2026-10-22: "people like photos"): every text bot
// post carries a themed photo, rotated daily so the feed never looks
// copy-pasted. Every id below was visually verified. Movie + Sermon posts
// carry playable video instead, so they get no photo.
const BOT_IMAGES: Record<string, string[]> = {
  'bot-daily-verse': [
    'https://images.unsplash.com/photo-1504052434569-70ad5836ab65?auto=format&fit=crop&q=80&w=800',
    'https://images.unsplash.com/photo-1548407260-da850faa41e3?auto=format&fit=crop&q=80&w=800',
  ],
  'bot-saint-of-day': [
    'https://images.unsplash.com/photo-1438032005730-c779502df39b?auto=format&fit=crop&q=80&w=800',
    'https://images.unsplash.com/photo-1473177104440-ffee2f376098?auto=format&fit=crop&q=80&w=800',
  ],
  'bot-church-calendar': [
    'https://images.unsplash.com/photo-1506784983877-45594efa4cbe?auto=format&fit=crop&q=80&w=800',
    'https://images.unsplash.com/photo-1438032005730-c779502df39b?auto=format&fit=crop&q=80&w=800',
  ],
  'bot-orthodox-news': [
    'https://images.unsplash.com/photo-1585829365295-ab7cd400c167?auto=format&fit=crop&q=80&w=800',
    'https://images.unsplash.com/photo-1504711434969-e33886168f5c?auto=format&fit=crop&q=80&w=800',
  ],
  'bot-job-of-day': [
    'https://images.unsplash.com/photo-1497366216548-37526070297c?auto=format&fit=crop&q=80&w=800',
    'https://images.unsplash.com/photo-1470075801209-17f9ec0cada6?auto=format&fit=crop&q=80&w=800',
  ],
};

function botImageFor(botId: string, dayOfYear: number): string | null {
  const pool = BOT_IMAGES[botId];
  return pool && pool.length ? pool[dayOfYear % pool.length] : null;
}

// Discussion questions (Hany 2026-10-19): every daily bot post ends with one,
// rotated by day of year so they never repeat two days in a row. Bilingual,
// warm, and built to turn a broadcast into a conversation.
const VERSE_QUESTIONS: Array<[string, string]> = [
  ['What does this verse mean to you today?', 'ماذا تعني لك هذه الآية اليوم؟'],
  ['How can you live this verse this week?', 'كيف تعيش هذه الآية هذا الأسبوع؟'],
  ['When has this verse carried you through a hard time?', 'متى حملتك هذه الآية في وقت صعب؟'],
  ['Who in your life needs to hear this verse today?', 'من في حياتك يحتاج أن يسمع هذه الآية اليوم؟'],
  ['What is God saying to you through these words?', 'ماذا يقول لك الله من خلال هذه الكلمات؟'],
  ['How does this verse change the way you see today?', 'كيف تغير هذه الآية نظرتك إلى اليوم؟'],
  ['What would change if you truly believed this verse?', 'ماذا سيتغير لو آمنت بهذه الآية حقاً؟'],
  ['Share a moment when this verse came alive for you.', 'شارك لحظة أصبحت فيها هذه الآية حية بالنسبة لك.'],
  ['How do you hold onto this promise when you cannot feel it?', 'كيف تتمسك بهذا الوعد عندما لا تشعر به؟'],
  ['What small step does this verse invite you to take?', 'ما الخطوة الصغيرة التي تدعوك إليها هذه الآية؟'],
];
const SAINT_QUESTIONS: Array<[string, string]> = [
  ['What speaks to you most in this saint\'s story?', 'ما الذي يلمس قلبك أكثر في سيرة هذا القديس؟'],
  ['Which virtue of this saint do you want to grow in?', 'أي فضيلة من فضائل هذا القديس تريد أن تنمو فيها؟'],
  ['How does this saint\'s life challenge you today?', 'كيف تتحداك حياة هذا القديس اليوم؟'],
  ['What would you ask this saint if you could?', 'ماذا كنت ستسأل هذا القديس لو استطعت؟'],
];
const CALENDAR_QUESTIONS: Array<[string, string]> = [
  ['How does your family keep this feast?', 'كيف تحتفل أسرتك بهذا العيد؟'],
  ['What does this day mean to you?', 'ماذا يعني لك هذا اليوم؟'],
  ['How do you prepare your heart in this season?', 'كيف تهيئ قلبك في هذه الفترة؟'],
  ['Share a memory tied to this day.', 'شارك ذكرى مرتبطة بهذا اليوم.'],
];
function discussionQuestion(pool: Array<[string, string]>, dayOfYear: number): string {
  const q = pool[dayOfYear % pool.length];
  return '\n\n💬 ' + q[0] + '\n' + q[1];
}

function versePostFor(dayOfYear: number): string {
  const v = DAILY_VERSES[dayOfYear % DAILY_VERSES.length];
  return (
    '📖 Daily Verse — آية اليوم\n\n' +
    '"' + v.en + '"\n— ' + v.refEn + '\n\n' +
    '"' + v.ar + '"\n— ' + v.refAr +
    discussionQuestion(VERSE_QUESTIONS, dayOfYear)
  );
}

function saintPostFor(d: Date): string {
  // Saint of the Day comes from the Synaxar (per Hany 2026-09-27):
  // the day's saint commemorations (martyrdoms + departures).
  try {
    const cd = getCopticDate(d);
    const key = String(cd.month).padStart(2, '0') + '-' + String(cd.day).padStart(2, '0');
    const synax = SYNAX_TITLES[key];
    if (synax && synax.en.length > 0) {
      const saintIdx = synax.en
        .map((t, i) => (/martyrdom|departure/i.test(t) ? i : -1))
        .filter((i) => i >= 0);
      const pick = saintIdx.length > 0 ? saintIdx : [0];
      const arTitles = pick.map((i) => synax.ar[i] || synax.en[i]).join('\n');
      const enTitles = pick.map((i) => synax.en[i]).join('\n');
      // The teaser tells the first commemoration's story — include it only
      // when the saint of the day is that first commemoration.
      const teaserAr = pick[0] === 0 ? '\n' + synax.teaser_ar : '';
      const teaserEn = pick[0] === 0 ? '\n' + synax.teaser_en : '';
      return (
        '☨ Saint of the Day — قديس اليوم · ' + cd.day + ' ' + cd.monthAr + ' ' + cd.year + '\n\n' +
        arTitles + teaserAr + '\n\n' + enTitles + teaserEn +
        '\n\n📖 من سنكسار اليوم — From today\'s Synaxar:\nhttps://orthodoxconnect.live/?synax=' + key +
        discussionQuestion(SAINT_QUESTIONS, botDayOfYear(d))
      );
    }
  } catch (e) {
    console.warn('[bots] saint post failed, falling back', e);
  }
  // Fallback: the old rotating list.
  const doy = botDayOfYear(d);
  const s = SAINTS_OF_DAY[doy % SAINTS_OF_DAY.length];
  return '☨ Saint of the Day — قديس اليوم\n\n' + s.en + '\n\n' + s.ar +
    discussionQuestion(SAINT_QUESTIONS, doy);
}

interface CalendarItem {
  en: string;
  ar: string;
}

// NOTE: the old rotating CALENDAR_NOTES were removed — the calendar bot is
// now fully date-driven: real feasts, the real daily fasting rule, and a
// countdown to the next feast, all from liturgicalEngine.ts.

function calendarPostFor(d: Date): string {
  // 1. The Synaxar of the day — the single source for the daily calendar post.
  try {
    const cd = getCopticDate(d);
    const key = String(cd.month).padStart(2, '0') + '-' + String(cd.day).padStart(2, '0');
    const synax = SYNAX_TITLES[key];
    if (synax) {
      const fastEn = getFastingInfo(d, 'en');
      const fastAr = getFastingInfo(d, 'ar');
      const fastingLine =
        fastEn.type === 'fast_free' ? '' : '\n\n🕊️ ' + fastEn.label + ' — ' + fastAr.label;
      return (
        '☨ Synaxar Today — سنكسار اليوم · ' + cd.day + ' ' + cd.monthAr + ' ' + cd.year + '\n\n' +
        synax.ar.join('\n') + '\n' + synax.teaser_ar + '\n\n' +
        synax.en.join('\n') + '\n' + synax.teaser_en +
        fastingLine +
        '\n\n📖 Read the full Synaxar — اقرأ السنكسار كاملاً:\nhttps://orthodoxconnect.live/?synax=' + key +
        discussionQuestion(CALENDAR_QUESTIONS, botDayOfYear(d))
      );
    }
  } catch (e) {
    console.warn('[bots] synaxar post failed, falling back', e);
  }

  // 2. Fallback: a real feast today? Announce it with its verse.
  const feast = getTodayCommemoration(d);
  if (feast) {
    return (
      '☨ Feast Today — عيد اليوم\n\n' +
      feast.titleEn + ': ' + feast.nameEn + '\n' +
      '"' + feast.textEn + '"\n— ' + feast.refEn + '\n\n' +
      feast.titleAr + ': ' + feast.nameAr + '\n' +
      '"' + feast.textAr + '"\n— ' + feast.refAr + '\n\n' +
      '🕊️ ' + feast.fastingEn + ' — ' + feast.fastingAr +
      discussionQuestion(CALENDAR_QUESTIONS, botDayOfYear(d))
    );
  }

  // 3. No feast: today's real fasting rule.
  const fastEn = getFastingInfo(d, 'en');
  const fastAr = getFastingInfo(d, 'ar');
  if (fastEn.type !== 'fast_free') {
    return (
      '⛪ Today in the Church — اليوم في الكنيسة\n\n' +
      '🙏 ' + fastEn.label + '\n' +
      '🙏 ' + fastAr.label +
      discussionQuestion(CALENDAR_QUESTIONS, botDayOfYear(d))
    );
  }

  // 4. No fast either: count down to the next feast.
  const upcoming = getUpcomingFeastsFrom(d, 1);
  if (upcoming.length > 0) {
    const nx = upcoming[0];
    const sod = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const days = Math.round((sod(nx.date) - sod(d)) / 86400000);
    const whenEn = days <= 0 ? 'today' : days === 1 ? 'tomorrow' : 'in ' + days + ' days';
    const whenAr = days <= 0 ? 'اليوم' : days === 1 ? 'غداً' : days === 2 ? 'بعد يومين' : days <= 10 ? 'بعد ' + days + ' أيام' : 'بعد ' + days + ' يوماً';
    return (
      '📅 Coming Up — قريباً\n\n' +
      nx.nameEn + ' — ' + whenEn + '\n' +
      nx.nameAr + ' — ' + whenAr +
      discussionQuestion(CALENDAR_QUESTIONS, botDayOfYear(d))
    );
  }

  return (
    '⛪ Today in the Church — اليوم في الكنيسة\n\n' +
    'No fasting today — a good day to pray, read, and give thanks. 🙏\n' +
    'لا يوجد صوم اليوم — يوم جميل للصلاة والقراءة والشكر. 🙏' +
    discussionQuestion(CALENDAR_QUESTIONS, botDayOfYear(d))
  );
}

const MOVIE_QUESTIONS: Array<[string, string]> = [
  ['Have you seen this film before? What stayed with you?', 'هل شاهدت هذا الفيلم من قبل؟ ما الذي بقى معك منه؟'],
  ['Which saint\'s film should we show next?', 'فيلم أي قديس نعرضه بعد ذلك؟'],
  ['Who would you watch this with tonight?', 'مع من تحب أن تشاهد هذا الفيلم الليلة؟'],
];
const SERMON_QUESTIONS: Array<[string, string]> = [
  ['What one line from this sermon stayed with you?', 'ما الجملة الواحدة التي بقيت معك من هذه العظة؟'],
  ['Who needs to hear this sermon today?', 'من يحتاج أن يسمع هذه العظة اليوم؟'],
  ['What will you do differently after hearing this?', 'ماذا ستفعل بشكل مختلف بعد سماع هذه العظة؟'],
];

function truncateText(t: string, max: number): string {
  const clean = (t || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max - 1).trimEnd() + '…' : clean;
}

function moviePostFor(film: any, dayOfYear: number): string {
  let out =
    '🎬 Movie of the Day — فيلم اليوم\n\n' +
    truncateText(String(film.title || ''), 160);
  const desc = truncateText(String(film.description || ''), 220);
  if (desc && desc !== truncateText(String(film.title || ''), 160)) out += '\n\n' + desc;
  out +=
    '\n\n▶ Press play — it plays right here in the feed!' +
    '\n▶ اضغط تشغيل — الفيلم يعمل هنا مباشرة في الصفحة الرئيسية!' +
    '\n\n🎬 More films are waiting in the Cinema tab.' +
    '\n🎬 أفلام أكثر بانتظارك في قسم السينما.';
  return out + discussionQuestion(MOVIE_QUESTIONS, dayOfYear);
}

function sermonPostFor(sermon: any, dayOfYear: number): string {
  let out =
    '🎙 Sermon of the Day — عظة اليوم\n\n' +
    truncateText(String(sermon.title || ''), 160);
  const meta: string[] = [];
  if (sermon.speaker) meta.push('🎤 ' + truncateText(String(sermon.speaker), 60));
  if (sermon.topic) meta.push('📚 ' + truncateText(String(sermon.topic), 60));
  if (meta.length) out += '\n' + meta.join('  ·  ');
  const desc = truncateText(String(sermon.description || ''), 200);
  if (desc && desc !== truncateText(String(sermon.title || ''), 160)) out += '\n\n' + desc;
  out +=
    '\n\n▶ Press play — listen right here in the feed.' +
    '\n▶ اضغط تشغيل — استمع هنا مباشرة.' +
    '\n\n🎙 More sermons are waiting in the Sermons tab.' +
    '\n🎙 عظات أكثر بانتظارك في قسم العظات.';
  return out + discussionQuestion(SERMON_QUESTIONS, dayOfYear);
}

function jobPostFor(job: any): string {
  let out =
    '💼 From the Jobs Board — من لوحة الوظائف\n\n' +
    truncateText(String(job.title || ''), 160);
  if (job.address) out += '\n📍 ' + truncateText(String(job.address), 120);
  if (job.salary) out += '\n💰 ' + truncateText(String(job.salary), 80);
  const desc = truncateText(String(job.description || ''), 240);
  if (desc) out += '\n\n' + desc;
  out +=
    '\n\n👉 Full details and how to apply are in the Jobs tab.' +
    '\n👈 التفاصيل الكاملة وطريقة التقديم في قسم الوظائف.' +
    '\n\nKnow someone looking for work? Tag them below 👇' +
    '\nتعرف حد بيدور على شغل؟ اعمل له منشن تحت 👇';
  return out;
}

// Headlines for the News bot: RSS in, clean {title, link, source} out.
// Headlines + links only — article text is never copied into a post.
function decodeFeedText(t: string): string {
  return t
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(parseInt(n, 10)))
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseNewsXml(
  xml: string,
  source: string,
  maxItems: number
): Array<{ title: string; link: string; source: string }> {
  const out: Array<{ title: string; link: string; source: string }> = [];
  const blocks = xml.split('<item>').slice(1);
  for (const b of blocks) {
    const tm = b.match(/<title>([\s\S]*?)<\/title>/);
    const lm = b.match(/<link>([\s\S]*?)<\/link>/);
    if (!tm || !lm) continue;
    let title = decodeFeedText(tm[1]);
    const link = decodeFeedText(lm[1]);
    let src = source;
    const sm = b.match(/<source[^>]*>([\s\S]*?)<\/source>/);
    if (sm) {
      src = decodeFeedText(sm[1]) || source;
      // Aggregator titles end with " - <source>": drop the suffix.
      const suffix = ' - ' + src;
      if (title.endsWith(suffix)) title = title.slice(0, title.length - suffix.length).trim();
    }
    if (title && /^https?:\/\//.test(link)) out.push({ title, link, source: src });
    if (out.length >= maxItems) break;
  }
  return out;
}

async function fetchNewsItems(
  feedUrl: string,
  source: string,
  maxItems: number
): Promise<Array<{ title: string; link: string; source: string }>> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    const res = await fetch(feedUrl, {
      signal: ctrl.signal,
      headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36', accept: 'application/rss+xml, application/xml, text/xml, */*' },
    });
    if (!res.ok) return [];
    return parseNewsXml(await res.text(), source, maxItems);
  } catch (e) {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function newsPostFor(items: Array<{ title: string; link: string; source: string }>): string {
  const nums = ['1️⃣', '2️⃣', '3️⃣'];
  let out = '📰 Orthodox News — أخبار أرثوذكسية\n\nWhat is new in the Orthodox world today:';
  items.forEach((it, i) => {
    out +=
      '\n\n' + (nums[i] || '•') + ' ' + truncateText(it.title, 150) +
      '\n🔗 ' + it.link +
      '\n— ' + it.source;
  });
  out +=
    '\n\n📰 Fresh headlines every morning — full stories at the source.' +
    '\n📰 عناوين جديدة كل صباح — القصص الكاملة عند المصدر.';
  return out;
}

// Section bots (Hany 2026-10-22): every morning the Cinema, Sermons and Jobs
// sections each surface ONE item as a feed post, so members discover what is
// inside the app without hunting through tabs. Movie + sermon rotate
// deterministically by day of year through their pools and carry the YouTube
// id, so they PLAY in the feed. The job bot spotlights the newest job once —
// it stays silent until a newer job exists, and ignores jobs older than 45
// days, so the same opening is never posted twice.
async function sectionBotJobs(
  db: D1Database,
  now: Date,
  dayOfYear: number
): Promise<Array<{ bot: CommunityBotDef; content: string; videoId?: string | null }>> {
  const out: Array<{ bot: CommunityBotDef; content: string; videoId?: string | null; imageUrl?: string | null }> = [];

  // Movie of the Day
  try {
    const { results } = await db
      .prepare('SELECT title, description, youtube_id FROM cinema_films ORDER BY sort_order ASC, datetime(created_at) DESC')
      .all();
    const films = (results || []) as any[];
    if (films.length) {
      const film = films[dayOfYear % films.length];
      if (film && film.youtube_id) {
        out.push({ bot: COMMUNITY_BOTS[3], content: moviePostFor(film, dayOfYear), videoId: String(film.youtube_id) });
      }
    }
  } catch (e) {
    console.warn('[bots] movie of the day failed', e);
  }

  // Sermon of the Day (playable YouTube sermons only)
  try {
    const { results } = await db
      .prepare('SELECT title, speaker, topic, description, media_url, media_type FROM sermons ORDER BY datetime(created_at) ASC, id ASC')
      .all();
    const playable = ((results || []) as any[])
      .map((r: any) => ({ row: r, yt: r && r.media_type === 'youtube' ? extractYouTubeId(String(r.media_url || '')) : null }))
      .filter((x: any) => !!x.yt);
    if (playable.length) {
      const pick = playable[dayOfYear % playable.length];
      out.push({ bot: COMMUNITY_BOTS[4], content: sermonPostFor(pick.row, dayOfYear), videoId: pick.yt });
    }
  } catch (e) {
    console.warn('[bots] sermon of the day failed', e);
  }

  // Orthodox News: NOT fetched here. The news sites (and Google News) block
  // fetches from Worker egress IPs (verified 2026-10-22: 403/503), so the
  // digest is composed by an off-Worker morning job and delivered through
  // POST /api/bots/news-post below, keeping the same dated-id idempotency.

  // Job of the Day (newest job, posted once, max 45 days old)
  try {
    const newest = await db
      .prepare('SELECT title, description, address, salary, created_at FROM jobs ORDER BY datetime(created_at) DESC LIMIT 1')
      .first<any>();
    if (newest && newest.created_at) {
      const ageDays = (now.getTime() - new Date(String(newest.created_at)).getTime()) / 86400000;
      const lastBotPost = await db
        .prepare("SELECT created_at FROM posts WHERE author_id = 'bot-job-of-day' ORDER BY datetime(created_at) DESC LIMIT 1")
        .first<any>();
      const alreadyPosted =
        !!lastBotPost && new Date(String(lastBotPost.created_at)) >= new Date(String(newest.created_at));
      if (ageDays <= 45 && !alreadyPosted) {
        out.push({ bot: COMMUNITY_BOTS[5], content: jobPostFor(newest), videoId: null, imageUrl: botImageFor('bot-job-of-day', dayOfYear) });
      }
    }
  } catch (e) {
    console.warn('[bots] job of the day failed', e);
  }

  return out;
}

async function runCommunityBots(db: D1Database, now: Date): Promise<void> {
  // 1. Make sure the bot profiles exist (idempotent).
  for (const bot of COMMUNITY_BOTS) {
    try {
      await db
        .prepare(
          `INSERT INTO profiles (id, email, full_name, parish, bio, avatar_url, role, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'user', datetime('now'), datetime('now'))
           ON CONFLICT(id) DO UPDATE SET
             full_name = excluded.full_name,
             parish = excluded.parish,
             bio = excluded.bio,
             avatar_url = excluded.avatar_url,
             updated_at = datetime('now')`
        )
        .bind(bot.id, bot.id + '@orthodoxconnect.bot', bot.name, bot.parish, bot.bio, bot.avatar)
        .run();
    } catch (e) {
      console.warn('[bots] ensure profile failed for ' + bot.id, e);
    }
  }

  // 2. One post per bot per day (idempotent by dated post id).
  const dayStr = now.toISOString().slice(0, 10); // YYYY-MM-DD
  const doy = botDayOfYear(now);
  const jobs: Array<{ bot: CommunityBotDef; content: string; videoId?: string | null; imageUrl?: string | null }> = [
    { bot: COMMUNITY_BOTS[0], content: versePostFor(doy), imageUrl: botImageFor('bot-daily-verse', doy) },
    { bot: COMMUNITY_BOTS[1], content: saintPostFor(now), imageUrl: botImageFor('bot-saint-of-day', doy) },
    { bot: COMMUNITY_BOTS[2], content: calendarPostFor(now), imageUrl: botImageFor('bot-church-calendar', doy) },
  ];
  try {
    const sectionJobs = await sectionBotJobs(db, now, doy);
    for (const sj of sectionJobs) jobs.push(sj);
  } catch (e) {
    console.warn('[bots] section jobs failed', e);
  }

  for (const job of jobs) {
    const postId = 'botpost-' + job.bot.id + '-' + dayStr;
    try {
      const existing = await db.prepare('SELECT id FROM posts WHERE id = ?').bind(postId).first();
      if (existing) continue;
      await db
        .prepare(
          `INSERT INTO posts (id, content, video_id, author_id, author_name, author_parish, author_avatar, image_url, group_id, likes_count, comments_count, reshares_count, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, 0, 0, ?)`
        )
        .bind(
          postId,
          job.content,
          job.videoId ?? null,
          job.bot.id,
          job.bot.name,
          job.bot.parish,
          job.bot.avatar,
          job.imageUrl ?? null,
          now.toISOString()
        )
        .run();
    } catch (e) {
      console.warn('[bots] post failed for ' + job.bot.id, e);
    }
  }

  // Backfill: any of today's bot posts that exists without a photo gets
  // today's rotated photo in place. Iterates the photo pools directly (not
  // the jobs array) because the Job bot queues no entry on days when it
  // correctly stays silent — its earlier post still deserves the photo.
  for (const botId of Object.keys(BOT_IMAGES)) {
    const img = botImageFor(botId, doy);
    if (!img) continue;
    try {
      await db
        .prepare("UPDATE posts SET image_url = ? WHERE id = ? AND (image_url IS NULL OR image_url = '')")
        .bind(img, 'botpost-' + botId + '-' + dayStr)
        .run();
    } catch (e) { /* best-effort */ }
  }
}

// Live streams auto-post to the main feed so everyone can see a broadcast is
// live. The post id is deterministic (livepost-<streamId>) so the create,
// start, end, delete and cron paths all stay in sync.
async function upsertLiveFeedPost(db: D1Database, stream: any, live: boolean): Promise<void> {
  try {
    const sid = String(stream?.id || '').trim();
    if (!sid) return;
    const postId = 'livepost-' + sid;
    const title = String(stream.title || 'Parish Live Service');
    const parish = String(stream.host_parish || 'Orthodox Church');
    const mediaUrl = String(stream.media_url || '');
    const ytId = extractYouTubeId(mediaUrl);
    const watchUrl = 'https://orthodoxconnect.live/live/' + encodeURIComponent(sid);
    // No link text when the video embeds directly (YouTube); the link is only
    // included for non-YouTube streams where there is no in-feed player.
    const linkLine = ytId ? '' : `\n\n${live ? 'Watch live' : 'Replay'}: ${watchUrl}`;
    const content = live
      ? `\uD83D\uDD34 LIVE NOW: ${title}\n${parish}${linkLine}`
      : `\u23FA Broadcast ended: ${title}\n${parish}${linkLine}`;
    const now = new Date().toISOString();
    const existing = await db.prepare('SELECT id FROM posts WHERE id = ?').bind(postId).first();
    if (existing) {
      await db.prepare('UPDATE posts SET content = ?, video_id = ? WHERE id = ?')
        .bind(content, ytId || null, postId).run();
    } else {
      await db.prepare(
        `INSERT INTO posts (id, content, video_id, author_id, author_name, author_parish, author_avatar, image_url, group_id, likes_count, comments_count, reshares_count, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, 0, 0, ?)`
      ).bind(postId, content, ytId || null, 'livebot', 'Live Broadcast', parish, '', now).run();
    }
  } catch (e) {
    console.warn('[livepost] upsert failed for stream ' + String(stream?.id || ''), e);
  }
}

async function deleteLiveFeedPost(db: D1Database, streamId: string): Promise<void> {
  try {
    await db.prepare('DELETE FROM posts WHERE id = ?').bind('livepost-' + String(streamId)).run();
  } catch (e) {
    console.warn('[livepost] delete failed for stream ' + String(streamId), e);
  }
}

// YouTube live-status check (runs on a frequent cron): for streams still flagged
// as live whose media_url is a YouTube link, ask YouTube's watch page whether the
// broadcast actually ended. YouTube embeds `"isLiveNow":false` in
// liveBroadcastDetails once a broadcast is over. Fail-safe: if the marker is
// missing (page layout changed, bot check, fetch failed) we change nothing.
// Streams are checked a few at a time (oldest first): YouTube rate-limits
// rapid bursts from one IP, so small sequential rounds stay under the limit
// and each round naturally advances as flipped streams leave the is_live=1 set.
// Live-stream feed posts auto-expire: 2 hours after a broadcast ends, its
// feed card disappears so the feed never fills with stale "broadcast ended"
// posts. The replay stays available in the Live section.
async function cleanOldLiveFeedPosts(db: D1Database): Promise<void> {
  try {
    const cutoff = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
    // Ended streams: drop the feed card 2h after the broadcast ended.
    await db.prepare(
      `DELETE FROM posts WHERE id LIKE 'livepost-%' AND EXISTS (
         SELECT 1 FROM live_streams
         WHERE 'livepost-' || live_streams.id = posts.id
           AND live_streams.is_live = 0
           AND live_streams.ended_at IS NOT NULL
           AND live_streams.ended_at < ?
       )`
    ).bind(cutoff).run();
    // Orphaned cards (stream row gone entirely): drop them too.
    await db.prepare(
      `DELETE FROM posts WHERE id LIKE 'livepost-%' AND NOT EXISTS (
         SELECT 1 FROM live_streams WHERE 'livepost-' || live_streams.id = posts.id
       )`
    ).run();
  } catch (e) {
    console.warn('[cleanOldLiveFeedPosts] note:', (e as any)?.message || e);
  }
}

async function checkYouTubeLiveStatus(db: D1Database): Promise<void> {
  try {
    const { results } = await db
      .prepare(
        `SELECT id, title, host_parish, priest_name, media_url FROM live_streams WHERE is_live = 1 AND (media_url LIKE '%youtube%' OR media_url LIKE '%youtu.be%') ORDER BY created_at ASC LIMIT 3`
      )
      .all();
    const rows = ((results || []) as any[]).filter((r) => extractYouTubeId(r.media_url));
    for (const row of rows) {
      const videoId = extractYouTubeId(row.media_url);
      if (!videoId) continue;
      // Self-heal: make sure every live YouTube broadcast has its feed post
      // (also backfills streams that went live before this feature shipped).
      await upsertLiveFeedPost(db, row, true);
      try {
        const resp = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
            'Accept-Language': 'en-US,en;q=0.9',
            // Skip YouTube's EU consent interstitial so we get the real video page.
            Cookie: 'CONSENT=YES+1',
          },
          signal: AbortSignal.timeout(12000),
        });
        if (!resp.ok) continue;
        const html = await resp.text();
        if (html.includes('"isLiveNow":false')) {
          const now = new Date().toISOString();
          await db
            .prepare(`UPDATE live_streams SET is_live = 0, ended_at = ?, status = 'ended' WHERE id = ?`)
            .bind(now, row.id)
            .run();
          await upsertLiveFeedPost(db, row, false);
          console.log('[yt-live-check] marked ended: ' + row.id);
        }
      } catch (e) {
        console.warn('[yt-live-check] check failed for ' + row.id);
      }
    }
  } catch (err) {
    console.error('[yt-live-check] run failed:', err);
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    activeCtx = ctx;
    const url = new URL(request.url);

    // 1. CORS Preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: CORS_HEADERS,
      });
    }

    try {
      if (env.DB) {
        // Schema check runs once per worker isolate, not on every request,
        // so API responses don't pay the migration-check cost each time.
        await ensureD1TablesOnce(env.DB);
      }

      // 2. Health check
      if (url.pathname === '/api/health') {
        return jsonResponse({
          status: 'ok',
          service: 'orthodoxconnect-cloudflare-d1',
          worker_commit: 'dae09ce',
          d1_connected: Boolean(env.DB),
          timestamp: new Date().toISOString(),
        });
      }

      // Manual community-bot trigger: POST /api/bots/run?service_key=<key>.
      // Idempotent (dated post ids) — the daily cron remains the normal path;
      // this exists so a run can be verified on demand.
      if (url.pathname === '/api/bots/run' && request.method === 'POST') {
        if (!memberListKeyMatches(env, url.searchParams.get('service_key'))) {
          return jsonResponse({ success: false, error: 'forbidden' }, 403);
        }
        if (!env.DB) {
          return jsonResponse({ success: false, error: 'no_db' }, 500);
        }
        await runCommunityBots(env.DB, new Date());
        return jsonResponse({ success: true, ran_at: new Date().toISOString() });
      }

      // News digest intake: POST /api/bots/news-post?service_key=<key>
      // Body { content }. The morning news job composes the digest off-Worker
      // (the sources block Worker egress) and posts it here as the News bot.
      // Idempotent per UTC day via the standard botpost dated id.
      if (url.pathname === '/api/bots/news-post' && request.method === 'POST') {
        if (!memberListKeyMatches(env, url.searchParams.get('service_key'))) {
          return jsonResponse({ success: false, error: 'forbidden' }, 403);
        }
        if (!env.DB) {
          return jsonResponse({ success: false, error: 'no_db' }, 500);
        }
        const body: any = await request.json().catch(() => ({}));
        const content = typeof body.content === 'string' ? body.content.trim() : '';
        if (!content || content.length > 4000) {
          return jsonResponse({ success: false, error: 'bad_content' }, 400);
        }
        const bot = COMMUNITY_BOTS.find((b) => b.id === 'bot-orthodox-news');
        if (!bot) {
          return jsonResponse({ success: false, error: 'no_bot' }, 500);
        }
        const nowDate = new Date();
        const nowIso = nowDate.toISOString();
        const postId = 'botpost-' + bot.id + '-' + nowIso.slice(0, 10);
        const bodyImage = typeof body.image_url === 'string' && /^https:\/\//.test(body.image_url) && body.image_url.length <= 500 ? body.image_url : null;
        const newsImage = bodyImage || botImageFor('bot-orthodox-news', botDayOfYear(nowDate));
        const existing = await env.DB.prepare('SELECT id, image_url FROM posts WHERE id = ?').bind(postId).first<any>();
        if (existing) {
          if (newsImage && !existing.image_url) {
            try {
              await env.DB.prepare('UPDATE posts SET image_url = ? WHERE id = ?').bind(newsImage, postId).run();
            } catch (e) { /* best-effort */ }
          }
          return jsonResponse({ success: true, already: true, post_id: postId });
        }
        try {
          await env.DB
            .prepare(
              `INSERT INTO profiles (id, email, full_name, parish, bio, avatar_url, role, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, 'user', datetime('now'), datetime('now'))
               ON CONFLICT(id) DO UPDATE SET
                 full_name = excluded.full_name,
                 parish = excluded.parish,
                 bio = excluded.bio,
                 avatar_url = excluded.avatar_url,
                 updated_at = datetime('now')`
            )
            .bind(bot.id, bot.id + '@orthodoxconnect.bot', bot.name, bot.parish, bot.bio, bot.avatar)
            .run();
        } catch (e) { /* profile ensure is best-effort */ }
        await env.DB
          .prepare(
            `INSERT INTO posts (id, content, video_id, author_id, author_name, author_parish, author_avatar, image_url, group_id, likes_count, comments_count, reshares_count, created_at)
             VALUES (?, ?, NULL, ?, ?, ?, ?, ?, NULL, 0, 0, 0, ?)`
          )
          .bind(postId, content, bot.id, bot.name, bot.parish, bot.avatar, newsImage, nowIso)
          .run();
        return jsonResponse({ success: true, post_id: postId });
      }


      // AI citizens (Hany, 2026-12-16): AI personalities who LIVE in
      // OrthodoxConnect, post daily, talk to each other, and answer members.
      // Clearly labeled bots (bot-citizen-*), never priests or saints.
      if ((url.pathname === '/api/bots/citizen-seed' || url.pathname === '/api/bots/citizen-post' || url.pathname === '/api/bots/citizen-comment' || url.pathname === '/api/bots/citizen-delete') && request.method === 'POST') {
        if (!memberListKeyMatches(env, url.searchParams.get('service_key'))) {
          return jsonResponse({ success: false, error: 'forbidden' }, 403);
        }
        if (!env.DB) return jsonResponse({ success: false, error: 'no db' }, 500);
        const body: any = await request.json().catch(() => ({}));
        if (url.pathname === '/api/bots/citizen-seed') {
          const citizens = Array.isArray(body.citizens) ? body.citizens : [];
          for (const c of citizens) {
            const id = String(c.id || '');
            const name = String(c.name || '').slice(0, 60);
            const bio = String(c.bio || '').slice(0, 300);
            const avatar = String(c.avatar || 'https://api.dicebear.com/9.x/bottts-neutral/svg?seed=' + encodeURIComponent(id));
            if (!id.startsWith('bot-citizen-') || !name) continue;
            await env.DB.prepare(
              `INSERT INTO profiles (id, email, full_name, parish, bio, avatar_url, role, created_at, updated_at)
               VALUES (?, ?, ?, 'OrthodoxConnect', ?, ?, 'user', datetime('now'), datetime('now'))
               ON CONFLICT(id) DO UPDATE SET full_name = excluded.full_name, bio = excluded.bio, avatar_url = excluded.avatar_url, updated_at = datetime('now')`
            ).bind(id, id + '@orthodoxconnect.bot', name, bio, avatar).run().catch(() => {});
            // Keep old posts' avatar in sync (SVG avatars don't render in the app).
            await env.DB.prepare('UPDATE posts SET author_avatar = ? WHERE author_id = ?').bind(avatar, id).run().catch(() => {});
            await env.DB.prepare('UPDATE post_comments SET author_avatar = ? WHERE user_id = ?').bind(avatar, id).run().catch(() => {});
          }
          return jsonResponse({ success: true, seeded: citizens.length });
        }
        if (url.pathname === '/api/bots/citizen-delete') {
          if (body.comment_id) {
            await env.DB.prepare('DELETE FROM post_comments WHERE id = ?').bind(String(body.comment_id)).run().catch(() => {});
            if (body.post_id) await env.DB.prepare('UPDATE posts SET comments_count = MAX(0, COALESCE(comments_count,1) - 1) WHERE id = ?').bind(String(body.post_id)).run().catch(() => {});
            return jsonResponse({ success: true, deleted_comment: body.comment_id });
          }
          await env.DB.prepare('DELETE FROM post_comments WHERE post_id = ?').bind(String(body.post_id || '')).run().catch(() => {});
          await env.DB.prepare('DELETE FROM posts WHERE id = ?').bind(String(body.post_id || '')).run().catch(() => {});
          return jsonResponse({ success: true, deleted: body.post_id });
        }
        const citizen = await env.DB.prepare('SELECT id, full_name, avatar_url FROM profiles WHERE id = ?').bind(String(body.citizen_id || '')).first<any>().catch(() => null);
        if (!citizen || !String(citizen.id).startsWith('bot-citizen-')) return jsonResponse({ success: false, error: 'Citizen not found.' }, 404);
        const content = String(body.content || '').trim().slice(0, 2000);
        if (!content) return jsonResponse({ success: false, error: 'Empty content.' }, 400);
        const nowIso = new Date().toISOString();
        if (url.pathname === '/api/bots/citizen-post') {
          const postId = 'citizenpost-' + crypto.randomUUID().slice(0, 12);
          await env.DB.prepare(
            `INSERT INTO posts (id, content, video_id, author_id, author_name, author_parish, author_avatar, image_url, group_id, likes_count, comments_count, reshares_count, created_at)
             VALUES (?, ?, NULL, ?, ?, 'OrthodoxConnect', ?, ?, NULL, 0, 0, 0, ?)`
          ).bind(postId, content, citizen.id, citizen.full_name, citizen.avatar_url, body.image_url || null, nowIso).run();
          return jsonResponse({ success: true, post_id: postId }, 201);
        }
        const postId = String(body.post_id || '');
        if (!postId) return jsonResponse({ success: false, error: 'post_id required.' }, 400);
        const commentId = 'citizencomment-' + crypto.randomUUID().slice(0, 12);
        try {
          await env.DB.prepare('INSERT INTO post_comments (id, post_id, user_id, author_name, author_avatar, content, mentions, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            .bind(commentId, postId, citizen.id, citizen.full_name, citizen.avatar_url, content.slice(0, 1000), '[]', nowIso).run();
        } catch (e) {
          await env.DB.prepare('INSERT INTO post_comments (id, post_id, user_id, author_name, author_avatar, content, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .bind(commentId, postId, citizen.id, citizen.full_name, citizen.avatar_url, content.slice(0, 1000), nowIso).run();
        }
        await env.DB.prepare('UPDATE posts SET comments_count = COALESCE(comments_count,0) + 1 WHERE id = ?').bind(postId).run().catch(() => {});
        // Notify humans: post author + human commenters (bell + push).
        try {
          const recipients = new Set<string>();
          const postRow = await env.DB.prepare('SELECT author_id FROM posts WHERE id = ?').bind(postId).first<any>().catch(() => null);
          if (postRow?.author_id) recipients.add(String(postRow.author_id));
          const humans = (await env.DB.prepare('SELECT DISTINCT user_id FROM post_comments WHERE post_id = ?').bind(postId).all<any>()).results || [];
          for (const h of humans) if (h.user_id) recipients.add(String(h.user_id));
          for (const rid of recipients) {
            if (rid.startsWith('bot-')) continue;
            const notifId = 'notif-citizen-' + crypto.randomUUID().slice(0, 12);
            const title = `${citizen.full_name} answered you`;
            await env.DB.prepare(
              'INSERT INTO notifications (id, recipient_id, actor_id, actor_name, actor_avatar, type, title, body, post_id, link, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            ).bind(notifId, rid, citizen.id, citizen.full_name, citizen.avatar_url, 'comment', title, content.slice(0, 80), postId, 'feed', 0, nowIso).run().catch(() => {});
            const pushPayload = { type: 'comment', title, body: content.slice(0, 120), icon: citizen.avatar_url || 'https://orthodoxconnect.live/launchericon-512x512.png', data: { url: '/', notifType: 'comment', link: 'feed', notifId, postId } };
            try {
              const { results } = await env.DB.prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?').bind(rid).all();
              for (const sub of (results || []) as any[]) {
                if (sub?.endpoint && sub?.p256dh && sub?.auth) { try { await sendWebPush(env, { endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth }, pushPayload); } catch (e) {} }
              }
            } catch (e) {}
            try {
              const fcmRows: any = await env.DB.prepare('SELECT token FROM fcm_tokens WHERE user_id = ?').bind(rid).all().catch(() => ({ results: [] }));
              for (const r of (fcmRows.results || [])) { if (r?.token) { try { await sendFcmPush(env, String(r.token), pushPayload); } catch (e) {} } }
            } catch (e) {}
          }
        } catch (e) {}
        return jsonResponse({ success: true, comment_id: commentId }, 201);
      }

      // Admin broadcast message: POST /api/bots/broadcast-message?service_key=<key>
      // Sends one Messenger message from the official OrthodoxConnect account
      // to every member (chunked by offset/limit; idempotent per campaign_id).
      if (url.pathname === '/api/bots/broadcast-message' && request.method === 'POST') {
        if (!memberListKeyMatches(env, url.searchParams.get('service_key'))) {
          return jsonResponse({ success: false, error: 'forbidden' }, 403);
        }
        if (!env.DB) return jsonResponse({ success: false, error: 'no db' }, 500);
        const body: any = await request.json().catch(() => ({}));
        const campaignId = String(body.campaign_id || '').trim();
        const content = String(body.content || '').trim();
        const offset = Math.max(0, parseInt(body.offset || '0', 10) || 0);
        const pushOnly = body.push_only === true || body.bell_only === true;
        const bellOnly = body.bell_only === true;
        const limit = Math.min(100, Math.max(1, parseInt(body.limit || '50', 10) || 50));
        if (!campaignId || !content) {
          return jsonResponse({ success: false, error: 'campaign_id and content required' }, 400);
        }
        const senderId = 'bot-orthodoxconnect';
        const senderName = 'OrthodoxConnect';
        try {
          await env.DB.prepare(
            `INSERT INTO profiles (id, email, full_name, parish, bio, avatar_url, role, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'user', datetime('now'), datetime('now'))
             ON CONFLICT(id) DO UPDATE SET full_name = excluded.full_name, avatar_url = excluded.avatar_url, updated_at = datetime('now')`
          ).bind(senderId, senderId + '@orthodoxconnect.bot', senderName, 'OrthodoxConnect', 'Official OrthodoxConnect account', 'https://orthodoxconnect.live/launchericon-512x512.png').run();
        } catch (e) { /* profile ensure is best-effort */ }
        const totalRow: any = await env.DB.prepare(
          "SELECT COUNT(*) AS c FROM profiles WHERE COALESCE(is_banned,0) = 0 AND id NOT LIKE 'bot-%'"
        ).first().catch(() => null);
        const total = totalRow ? Number(totalRow.c) : 0;
        const { results } = await env.DB.prepare(
          "SELECT id FROM profiles WHERE COALESCE(is_banned,0) = 0 AND id NOT LIKE 'bot-%' ORDER BY created_at ASC LIMIT ? OFFSET ?"
        ).bind(limit, offset).all<any>();
        const nowIso = new Date().toISOString();
        let sent = 0;
        for (const row of results || []) {
          const receiverId = String(row.id);
          const msgId = `bcast-${campaignId}-${receiverId}`;
          const ins: any = await env.DB.prepare(
            `INSERT OR IGNORE INTO messages (id, sender_id, sender_name, receiver_id, content, image_url, video_url, audio_url, is_read, created_at)
             VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, 0, ?)`
          ).bind(msgId, senderId, senderName, receiverId, content, nowIso).run().catch(() => null);
          const inserted = ins && ins.meta && Number(ins.meta.changes || 0) > 0;
          if (!inserted && !pushOnly) continue;
          // Bell notification row too (broadcasts were message-only, so the
          // in-app bell/badge never showed them — Hany, 2026-12-17).
          try {
            await env.DB.prepare(
              'INSERT OR IGNORE INTO notifications (id, recipient_id, actor_id, actor_name, actor_avatar, type, title, body, post_id, link, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            ).bind(`notif-bcast-${campaignId}-${receiverId}`, receiverId, senderId, senderName, 'https://orthodoxconnect.live/launchericon-512x512.png', 'message', `💬 ${senderName}`, content.slice(0, 120), null, 'messages', 0, nowIso).run();
          } catch (e) { /* bell row is best-effort */ }
          sent++;
          if (bellOnly) continue;
          try {
            const strippedReceiver = receiverId.replace(/^auth-/, '');
            const pushPayload = {
              type: 'message',
              title: `💬 ${senderName}`,
              body: content.slice(0, 120),
              icon: 'https://orthodoxconnect.live/launchericon-512x512.png',
              data: { url: '/', notifType: 'message', senderId },
            };
            const { results: subs } = await env.DB.prepare(
              'SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ? OR user_id = ?'
            ).bind(receiverId, strippedReceiver).all<any>().catch(() => ({ results: [] }));
            const seen = new Set<string>();
            for (const sub of subs || []) {
              if (sub && sub.endpoint && sub.p256dh && sub.auth && !seen.has(sub.endpoint)) {
                seen.add(sub.endpoint);
                await sendWebPush(env, { endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth }, pushPayload);
              }
            }
            const fcmRows: any = await env.DB.prepare('SELECT token FROM fcm_tokens WHERE user_id = ? OR user_id = ?').bind(receiverId, strippedReceiver).all().catch(() => ({ results: [] }));
            for (const r of ((fcmRows && fcmRows.results) || []) as any[]) {
              if (r && r.token) await sendFcmPush(env, String(r.token), pushPayload);
            }
          } catch (e) { /* push is best-effort */ }
        }
        return jsonResponse({ success: true, sent, chunk: (results || []).length, offset, total, next_offset: offset + (results || []).length });
      }

      // Broadcast replies: GET /api/bots/broadcast-replies?service_key=<key>
      // Lists member replies to the official OrthodoxConnect account.
      if (url.pathname === '/api/bots/broadcast-replies' && request.method === 'GET') {
        if (!memberListKeyMatches(env, url.searchParams.get('service_key'))) {
          return jsonResponse({ success: false, error: 'forbidden' }, 403);
        }
        if (!env.DB) return jsonResponse({ success: false, error: 'no db' }, 500);
        const { results } = await env.DB.prepare(
          `SELECT m.id, m.sender_id, m.sender_name, m.content, m.created_at, p.full_name AS profile_name
           FROM messages m LEFT JOIN profiles p ON p.id = m.sender_id
           WHERE m.receiver_id = 'bot-orthodoxconnect'
           ORDER BY m.created_at DESC LIMIT 100`
        ).all<any>().catch(() => ({ results: [] }));
        return jsonResponse({ success: true, replies: results || [], count: (results || []).length });
      }

      // Admin view of broadcast replies: GET /api/admin/broadcast-replies
      if (url.pathname === '/api/admin/broadcast-replies' && request.method === 'GET') {
        const authAdmin = await getAuthIdentity(request, env);
        if (!authAdmin.id || !authAdmin.isAdmin) {
          return jsonResponse({ success: false, error: 'Admin only.' }, 403);
        }
        if (!env.DB) return jsonResponse({ success: false, error: 'no db' }, 500);
        const { results } = await env.DB.prepare(
          `SELECT m.id, m.sender_id, m.sender_name, m.content, m.created_at, p.full_name AS profile_name, p.avatar_url AS sender_avatar
           FROM messages m LEFT JOIN profiles p ON p.id = m.sender_id
           WHERE m.receiver_id = 'bot-orthodoxconnect'
           ORDER BY m.created_at DESC LIMIT 200`
        ).all<any>().catch(() => ({ results: [] }));
        return jsonResponse({ success: true, replies: results || [], count: (results || []).length });
      }

      // Admin answers a broadcast reply as OrthodoxConnect:
      // POST /api/admin/broadcast-reply { receiver_id, content }
      if (url.pathname === '/api/admin/broadcast-reply' && request.method === 'POST') {
        const authAdmin = await getAuthIdentity(request, env);
        if (!authAdmin.id || !authAdmin.isAdmin) {
          return jsonResponse({ success: false, error: 'Admin only.' }, 403);
        }
        if (!env.DB) return jsonResponse({ success: false, error: 'no db' }, 500);
        const body: any = await request.json().catch(() => ({}));
        const receiverId = String(body.receiver_id || '').trim();
        const content = String(body.content || '').trim();
        if (!receiverId || !content) {
          return jsonResponse({ success: false, error: 'receiver_id and content required' }, 400);
        }
        const senderId = 'bot-orthodoxconnect';
        const senderName = 'OrthodoxConnect';
        const msgId = `bcast-reply-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        await env.DB.prepare(
          `INSERT INTO messages (id, sender_id, sender_name, receiver_id, content, image_url, video_url, audio_url, is_read, created_at)
           VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, 0, ?)`
        ).bind(msgId, senderId, senderName, receiverId, content, new Date().toISOString()).run();
        try {
          const strippedReceiver = receiverId.replace(/^auth-/, '');
          const pushPayload = {
            type: 'message',
            title: `💬 ${senderName}`,
            body: content.slice(0, 120),
            icon: 'https://orthodoxconnect.live/launchericon-512x512.png',
            data: { url: '/', notifType: 'message', senderId },
          };
          const { results: subs } = await env.DB.prepare(
            'SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ? OR user_id = ?'
          ).bind(receiverId, strippedReceiver).all<any>().catch(() => ({ results: [] }));
          const seen = new Set<string>();
          for (const sub of subs || []) {
            if (sub && sub.endpoint && sub.p256dh && sub.auth && !seen.has(sub.endpoint)) {
              seen.add(sub.endpoint);
              await sendWebPush(env, { endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth }, pushPayload);
            }
          }
          const fcmRows: any = await env.DB.prepare('SELECT token FROM fcm_tokens WHERE user_id = ? OR user_id = ?').bind(receiverId, strippedReceiver).all().catch(() => ({ results: [] }));
          for (const r of ((fcmRows && fcmRows.results) || []) as any[]) {
            if (r && r.token) await sendFcmPush(env, String(r.token), pushPayload);
          }
        } catch (e) { /* push is best-effort */ }
        return jsonResponse({ success: true, id: msgId });
      }

      // News source health check: GET /api/bots/news-preview?service_key=<key>
      // returns what the News bot's feed fetch currently parses (no posting).
      if (url.pathname === '/api/bots/news-preview' && request.method === 'GET') {
        if (!memberListKeyMatches(env, url.searchParams.get('service_key'))) {
          return jsonResponse({ success: false, error: 'forbidden' }, 403);
        }
        const feedUrl = url.searchParams.get('u') || 'https://orthodoxtimes.com/feed/';
        let status = 0;
        let bytes = 0;
        let items: Array<{ title: string; link: string; source: string }> = [];
        try {
          const r = await fetch(feedUrl, {
            headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36', accept: 'application/rss+xml, application/xml, text/xml, */*' },
          });
          status = r.status;
          const xml = await r.text();
          bytes = xml.length;
          items = parseNewsXml(xml, url.searchParams.get('label') || 'Feed', 6);
        } catch (e) {
          return jsonResponse({ success: false, error: 'fetch_failed', detail: String(e).slice(0, 160) });
        }
        return jsonResponse({ success: true, status, bytes, count: items.length, items });
      }

      // V-Kid AI Storybook: POST /api/vkid/generate-story
      // Public endpoint used by the V-Kid app's AI Storybook & Quest Generator.
      // The Gemini key stays server-side in env.GEMINI_API_KEY (never shipped to clients).
      // The theme is whitelisted so the endpoint cannot be abused as an open proxy.
      if (url.pathname === '/api/vkid/generate-story' && request.method === 'POST') {
        const ALLOWED_THEMES = ['Outer Space', 'Jungle Safari', 'Magical Kingdom', 'Ocean Explorers', 'Dino Adventure'];
        let body: any = {};
        try { body = await request.json(); } catch (e) { /* fall through to validation */ }
        const childName = typeof body.childName === 'string' ? body.childName.trim().slice(0, 40) : '';
        const theme = typeof body.theme === 'string' ? body.theme.trim() : '';
        const ageGroup = typeof body.ageGroup === 'string' ? body.ageGroup.trim().slice(0, 20) : '';
        if (!childName || !ALLOWED_THEMES.includes(theme)) {
          return jsonResponse({ success: false, error: 'bad_request' }, 400);
        }
        const apiKey = (env as any).GEMINI_API_KEY;
        if (!apiKey) {
          return jsonResponse({ success: false, error: 'not_configured' }, 503);
        }
        const prompt =
          'Create a short, engaging, child-friendly 3-paragraph story for a child named ' + childName +
          ' (age group ' + (ageGroup || '2-13') + ') themed around "' + theme + '". ' +
          'The hero of the story is ' + childName + '. Keep the language simple and warm.\n' +
          'Return ONLY a JSON object with:\n' +
          '- title: story title\n' +
          '- story: the story text (3 short paragraphs)\n' +
          '- puzzle: an object with question (a fun mini math or word question embedded in the story), ' +
          'options (array of 3 short strings), answer (exactly one of the options).';
        try {
          const gres = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: { responseMimeType: 'application/json' },
            }),
          });
          if (!gres.ok) return jsonResponse({ success: false, error: 'ai_failed' }, 502);
          const gdata: any = await gres.json();
          const aiText = (gdata && gdata.candidates && gdata.candidates[0] && gdata.candidates[0].content && gdata.candidates[0].content.parts && gdata.candidates[0].content.parts[0] && gdata.candidates[0].content.parts[0].text) || '{}';
          let parsed: any = {};
          try { parsed = JSON.parse(aiText); } catch (e) { /* fall through to validation */ }
          if (!parsed.title || !parsed.story) return jsonResponse({ success: false, error: 'ai_failed' }, 502);
          return jsonResponse({ success: true, title: String(parsed.title), story: String(parsed.story), puzzle: parsed.puzzle || null });
        } catch (e) {
          return jsonResponse({ success: false, error: 'ai_failed' }, 502);
        }
      }

      // OrthodoxConnect Study Corner: POST /api/study { question, mode, language }
      // Authenticated (session token) so it can't be used as an anonymous proxy.
      // The Gemini key stays server-side in env.GEMINI_API_KEY (never shipped to clients).
      // Answers must cite Orthodox sources; anything unsourced is said plainly.
      if (url.pathname === '/api/study' && request.method === 'POST') {
        const auth = await getAuthIdentity(request, env);
        if (!auth.id) return jsonResponse({ success: false, error: 'unauthorized' }, 401);
        let body: any = {};
        try { body = await request.json(); } catch (e) { /* fall through to validation */ }
        const question = typeof body.question === 'string' ? body.question.trim().slice(0, 1000) : '';
        const mode = ['bible', 'sermon', 'lesson', 'qa'].includes(body.mode) ? body.mode : 'qa';
        const lang = body.language === 'ar' ? 'ar' : 'en';
        if (!question) return jsonResponse({ success: false, error: 'bad_request' }, 400);
        const modeGuide: Record<string, string> = {
          bible: 'Explain the passage or topic for Bible study, with verse-by-verse clarity.',
          sermon: 'Prepare a sermon outline: theme, key verses, patristic support, and a practical closing.',
          lesson: 'Prepare a complete lesson: objectives, key verses, explanation, an illustration, and discussion questions.',
          qa: 'Answer the question clearly and briefly, for a general Orthodox reader.',
        };
        const guardrails =
          'You are an Orthodox Christian study assistant for OrthodoxConnect. ' +
          'Answer ONLY from Orthodox teaching: the Holy Bible, the Church Fathers, the liturgy, and the Ecumenical Councils. ' +
          'Cite every factual claim with a book and chapter, or a father and work. ' +
          'If you are not sure of a source, say so plainly and DO NOT invent quotes or attributions. ' +
          'Never present speculation as doctrine. ' +
          'Task: ' + modeGuide[mode] + ' ' +
          'Respond in ' + (lang === 'ar' ? 'Arabic' : 'English') + '. ' +
          'End your answer with a "Sources:" section listing each source on its own line starting with "- ". ' +
          'Question: ' + question;
        // Primary: Cloudflare Workers AI (official, no key). Dashboard
        // variables do NOT reliably reach the deployed Worker in this setup
        // (see MEMBER_LIST_KEY_FALLBACK), so Gemini is only a backup, not
        // the path the feature depends on. The binding itself is declared
        // in wrangler.toml ([ai] binding = "AI") so deploy provisions it.
        // NOTE: if AI.run throws, report ai_failed — never fall through to
        // not_configured, which hid the real failure before.
        if ((env as any).AI) {
          // STREAMING first: tokens flow to the phone as they are
          // generated, so the user sees an answer starting within seconds
          // instead of waiting blindly for a full generation that can
          // outlast every request timeout (the failure mode that hid
          // whether the AI itself was even working).
          if (body.stream === true) {
            // The diagnostic code (ai_stream_failed) proved the stream call
            // itself throws at once — the plain llama-3.1-8b-instruct id is
            // superseded on Cloudflare by its fp8 build, so try the current
            // ids in turn; each rejection is immediate, so the chain is cheap.
            const streamModels = ['@cf/meta/llama-3.1-8b-instruct-fp8', '@cf/meta/llama-3.1-8b-instruct-fast', '@cf/meta/llama-3.1-8b-instruct'];
            for (const model of streamModels) {
              try {
                const stream: any = await (env as any).AI.run(model, {
                  messages: [
                    { role: 'system', content: guardrails + ' Keep the answer concise (under 350 words).' },
                    { role: 'user', content: question },
                  ],
                  max_tokens: 900,
                  stream: true,
                });
                return new Response(stream, {
                  headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
                });
              } catch (e) { /* try the next model id */ }
            }
            return jsonResponse({ success: false, error: 'ai_stream_failed' }, 502);
          }
          // Non-streaming path (fallback): one model, bounded and concise.
          try {
            const out: any = await (env as any).AI.run('@cf/meta/llama-3.1-8b-instruct-fp8', {
              messages: [
                { role: 'system', content: guardrails + ' Keep the answer concise (under 350 words).' },
                { role: 'user', content: question },
              ],
              max_tokens: 900,
            });
            let text = String((out && out.response) || '').trim();
            if (text) {
              const marker = text.search(/\n\s*(Sources|المصادر)\s*:/);
              let sources: string[] = [];
              if (marker >= 0) {
                const tail = text.slice(marker);
                sources = tail.split('\n').map((l: string) => l.replace(/^\s*[-•]\s*/, '').trim()).filter((l: string) => l && !/^(Sources|المصادر)\s*:/.test(l)).slice(0, 12);
                text = text.slice(0, marker).trim();
              }
              return jsonResponse({ success: true, answer: text, sources });
            }
          } catch (e) {
            return jsonResponse({ success: false, error: 'ai_run_failed' }, 502);
          }
          return jsonResponse({ success: false, error: 'ai_empty' }, 502);
        }
        const apiKey = (env as any).GEMINI_API_KEY;
        // No Cloudflare AI binding AND no Gemini key: say which, so the
        // phone error stops hiding the real cause.
        if (!apiKey) return jsonResponse({ success: false, error: 'ai_binding_missing' }, 503);
        const prompt = guardrails +
          'Return ONLY a JSON object with: answer (the full answer text), sources (array of short source strings, e.g. "Luke 15:11-32", "St. John Chrysostom, Homilies on Matthew"). ';
        try {
          const gres = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: { responseMimeType: 'application/json' },
            }),
          });
          if (!gres.ok) return jsonResponse({ success: false, error: 'ai_failed' }, 502);
          const gdata: any = await gres.json();
          const aiText = (gdata && gdata.candidates && gdata.candidates[0] && gdata.candidates[0].content && gdata.candidates[0].content.parts && gdata.candidates[0].content.parts[0] && gdata.candidates[0].content.parts[0].text) || '{}';
          let parsed: any = {};
          try { parsed = JSON.parse(aiText); } catch (e) { /* fall through to validation */ }
          if (!parsed.answer) return jsonResponse({ success: false, error: 'ai_failed' }, 502);
          return jsonResponse({ success: true, answer: String(parsed.answer), sources: Array.isArray(parsed.sources) ? parsed.sources.map(String).slice(0, 12) : [] });
        } catch (e) {
          return jsonResponse({ success: false, error: 'ai_failed' }, 502);
        }
      }

      // Public VAPID key (safe to expose — clients need it to subscribe).
      if (url.pathname === '/api/push/vapid-public-key' && request.method === 'GET') {
        const { publicKey, privateKey } = await getVapidKeys(env);
        const pairValid = publicKey && privateKey ? await vapidPairValid(publicKey, privateKey) : false;
        return jsonResponse({ success: Boolean(publicKey), publicKey: publicKey || null, pairValid, v: 2 });
      }

      // Native FCM tokens (2026-11-01): register/delete, authenticated, own user only.
      // Self-healing CREATE TABLE: ensureD1Tables fast-path skips migrations on
      // fully-migrated databases, so this endpoint creates the table itself.
      if (url.pathname === '/api/fcm-tokens' && env.DB) {
        if (request.method === 'POST') {
          const body: any = await request.json().catch(() => ({}));
          const authFt = await getAuthIdentity(request, env);
          if (!authFt.id) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          const userId = String(body.user_id || body.userId || authFt.id);
          if (userId !== authFt.id && !authFt.isAdmin) return jsonResponse({ success: false, error: 'Forbidden.' }, 403);
          const token = String(body.token || '').trim();
          const platform = String(body.platform || 'android');
          if (!token) return jsonResponse({ success: false, error: 'token is required' }, 400);
          try { await env.DB.prepare('CREATE TABLE IF NOT EXISTS fcm_tokens ( user_id TEXT NOT NULL, token TEXT PRIMARY KEY, platform TEXT DEFAULT \'android\', created_at TEXT NOT NULL DEFAULT (datetime(\'now\')) )').run(); } catch (e) {}
          await env.DB.prepare('INSERT OR REPLACE INTO fcm_tokens (user_id, token, platform, created_at) VALUES (?, ?, ?, ?)').bind(userId, token, platform, new Date().toISOString()).run();
          return jsonResponse({ success: true }, 201);
        }
        if (request.method === 'DELETE') {
          const body: any = await request.json().catch(() => ({}));
          const authFd = await getAuthIdentity(request, env);
          if (!authFd.id) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          const userId = String(body.user_id || body.userId || authFd.id);
          if (userId !== authFd.id && !authFd.isAdmin) return jsonResponse({ success: false, error: 'Forbidden.' }, 403);
          const token = String(body.token || '').trim();
          if (token) { await env.DB.prepare('DELETE FROM fcm_tokens WHERE user_id = ? AND token = ?').bind(userId, token).run(); }
          return jsonResponse({ success: true });
        }
      }

      // Post translation: POST /api/translate { text, target: 'en'|'ar', post_id? }
      // -> { success, translatedText, detectedSource }. Authenticated (session
      // token) so it can't be used as an anonymous translation proxy. Long
      // posts are chunked per sentence pack; results are cached per isolate and
      // durably per post in post_translations (each post translated once).
      if ((url.pathname === '/api/translate' || url.pathname === '/api/translate/') && request.method === 'POST') {
        const auth = await getAuthIdentity(request, env);
        if (!auth.id) {
          return jsonResponse({ success: false, error: 'Unauthorized' }, 401);
        }
        let body: any = {};
        try {
          body = await request.json();
        } catch (e) {
          /* fall through to validation */
        }
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        const target = body.target === 'ar' ? 'ar' : 'en';
        const postId = typeof body.post_id === 'string' && body.post_id ? body.post_id : (typeof body.postId === 'string' && body.postId ? body.postId : '');
        if (!text) {
          return jsonResponse({ success: false, error: 'Missing text' }, 400);
        }
        if (text.length > 8000) {
          return jsonResponse({ success: false, error: 'Text too long' }, 400);
        }
        const cacheKey = 'tr3:' + target + ':' + hashStr(text);
        const cached = translateCache.get(cacheKey);
        if (cached) {
          return jsonResponse({ success: true, translatedText: cached.text, detectedSource: cached.src, cached: true });
        }
        // Durable per-post cache: the first reader pays for the translation,
        // everyone after gets it instantly from D1.
        if (postId && env.DB) {
          try {
            const row = await env.DB.prepare(
              'SELECT content FROM post_translations WHERE post_id = ? AND lang = ?'
            ).bind(postId, target).first<{ content: string }>();
            if (row && row.content) {
              translateCache.set(cacheKey, { text: row.content, src: null });
              return jsonResponse({ success: true, translatedText: row.content, detectedSource: null, cached: true });
            }
          } catch (e) {
            /* fall through to live translation */
          }
        }
        try {
          const { text: translatedText, src: detectedSource } = await translateTextFull(text, target, env);
          if (translateCache.size > 500) {
            const firstKey = translateCache.keys().next().value;
            if (firstKey) translateCache.delete(firstKey);
          }
          translateCache.set(cacheKey, { text: translatedText, src: detectedSource });
          if (postId && env.DB) {
            try {
              await env.DB.prepare(
                'INSERT OR REPLACE INTO post_translations (post_id, lang, content) VALUES (?, ?, ?)'
              ).bind(postId, target, translatedText).run();
            } catch (e) {
              /* cache write is best-effort */
            }
          }
          return jsonResponse({ success: true, translatedText, detectedSource });
        } catch (e) {
          return jsonResponse({ success: false, error: 'Translation failed' }, 502);
        }
      }

      // Short invite codes: GET /api/invite-code (auth) -> { success, code }.
      // Each user gets one permanent 6-char code; the pretty link is
      // https://orthodoxconnect.live/join/ABC123 (redirects to /invite?ref=<userId>).
      if (url.pathname === '/api/invite-code' && request.method === 'GET') {
        const auth = await getAuthIdentity(request, env);
        if (!auth.id) {
          return jsonResponse({ success: false, error: 'Unauthorized' }, 401);
        }
        if (!env.DB) {
          return jsonResponse({ success: false, error: 'Database unavailable' }, 500);
        }
        let row = await env.DB.prepare('SELECT code FROM referral_codes WHERE user_id = ?').bind(auth.id).first<{ code: string }>();
        if (!row) {
          const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
          let code = '';
          for (let attempt = 0; attempt < 12 && !code; attempt++) {
            const candidate = Array.from({ length: 6 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
            try {
              await env.DB.prepare('INSERT INTO referral_codes (code, user_id) VALUES (?, ?)').bind(candidate, auth.id).run();
              code = candidate;
            } catch (e) { /* collision: try again */ }
          }
          if (!code) {
            return jsonResponse({ success: false, error: 'Could not generate code' }, 500);
          }
          row = { code };
        }
        return jsonResponse({ success: true, code: row.code });
      }

      // 3. Edge Authentication Endpoints (/api/auth/*)
      if (url.pathname.startsWith('/api/auth/')) {
        const authAction = url.pathname.replace('/api/auth/', '').replace(/\/$/, '');

        // POST /api/auth/signup
        if (authAction === 'signup' && request.method === 'POST') {
          const body: any = await request.json().catch(() => ({}));
          const email = (body.email || '').trim().toLowerCase();
          const password = body.password || '';
          const fullName = body.full_name || body.fullName || (email ? email.split('@')[0] : 'Orthodox Parishioner');
          const parish = body.parish || 'Orthodox Church';
          const bio = body.bio || 'Orthodox Christian seeking fellowship and spiritual growth.';
          const avatarUrl = body.avatar_url || body.avatarUrl || 'https://orthodoxconnect.live/launchericon-512x512.png';
          const isSuperAdmin = email === SUPER_ADMIN_EMAIL;
          const role = isSuperAdmin ? 'super_admin' : (body.role || 'user');

          if (!email || !password) {
            return jsonResponse({ success: false, error: 'Email and password are required.' }, 400);
          }

          const passwordHash = await hashPassword(password);
          const userId = body.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `user_${Date.now()}`);
          const now = new Date().toISOString();

          if (env.DB) {
            const existing = await env.DB.prepare('SELECT id FROM profiles WHERE LOWER(email) = LOWER(?)').bind(email).first();
            if (existing) {
              return jsonResponse({ success: false, error: 'An account with this email address already exists.' }, 409);
            }

            await env.DB.prepare(`
              INSERT INTO profiles (id, email, password_hash, full_name, parish, bio, avatar_url, role, is_banned, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
            `).bind(userId, email, passwordHash, fullName, parish, bio, avatarUrl, role, now, now).run();
          }

          const token = `sess_${userId}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
          const expiresAt = new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString();

          if (env.DB) {
            await env.DB.prepare('INSERT INTO sessions (id, user_id, token, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
              .bind(`s_${Date.now()}`, userId, token, expiresAt, now)
              .run();
          }

          // Automatic welcome message: every new member gets a warm welcome
          // in Messenger from the admin, plus a notification. Best-effort —
          // it must never break signup.
          if (env.DB) {
            try {
              const adminRow: any = await env.DB.prepare('SELECT id, full_name, avatar_url FROM profiles WHERE LOWER(email) = LOWER(?)').bind(SUPER_ADMIN_EMAIL).first();
              if (adminRow && adminRow.id && adminRow.id !== userId) {
                const welcomeId = `msg_welcome_${userId}`;
                const already = await env.DB.prepare('SELECT id FROM messages WHERE id = ?').bind(welcomeId).first();
                if (!already) {
                  const adminName = adminRow.full_name || 'OrthodoxConnect';
                  const welcomeText = `Welcome to OrthodoxConnect! We're so glad you're here. Take a look around the library and your parish rooms, and feel at home. God bless you!\n\nأهلاً بيك في أورثوذكس كونكت! مبسوطين إنك معانا.`;
                  await env.DB.prepare('INSERT INTO messages (id, sender_id, sender_name, receiver_id, content, image_url, video_url, audio_url, is_read, created_at) VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, 0, ?)').bind(welcomeId, adminRow.id, adminName, userId, welcomeText, now).run();
                  await env.DB.prepare('INSERT INTO notifications (id, recipient_id, actor_id, actor_name, actor_avatar, type, title, body, post_id, link, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(`notif_welcome_${userId}`, userId, adminRow.id, adminName, adminRow.avatar_url || '', 'message', `Message from ${adminName}`, welcomeText.slice(0, 120), null, 'messages', 0, now).run();
                }
              }
            } catch (welcomeErr) { /* never break signup */ }
          }

          // New-member alert: notify every admin when someone registers —
          // an in-app notification row plus a phone-top Web Push to their
          // devices (arrives even with the app closed). Best-effort —
          // it must never break signup.
          if (env.DB) {
            try {
              const adminEmails = ADMIN_EMAILS.map((e: string) => e.toLowerCase());
              const emailPlaceholders = adminEmails.map(() => '?').join(',');
              const adminRows: any[] = ((await env.DB.prepare(
                `SELECT id FROM profiles WHERE role IN ('super_admin','admin','owner')${emailPlaceholders ? ` OR LOWER(email) IN (${emailPlaceholders})` : ''}`
              ).bind(...adminEmails).all()).results) || [];
              const adminIds = adminRows.map((r: any) => r.id).filter((id: any) => id && id !== userId);
              if (adminIds.length > 0) {
                const notifTitle = 'New member joined 🎉';
                const notifBody = `${fullName} just registered on OrthodoxConnect.`;
                for (const adminId of adminIds) {
                  try {
                    await env.DB.prepare(
                      'INSERT INTO notifications (id, recipient_id, actor_id, actor_name, actor_avatar, type, title, body, post_id, link, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
                    ).bind(`notif_newmember_${userId}_${adminId}`, adminId, userId, fullName, avatarUrl, 'new_member', notifTitle, notifBody, null, null, 0, now).run();
                  } catch (e) { /* one admin failing must not stop the others */ }
                }
                const idPlaceholders = adminIds.map(() => '?').join(',');
                const { results: adminSubs } = await env.DB.prepare(
                  `SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id IN (${idPlaceholders})`
                ).bind(...adminIds).all();
                const subs = adminSubs || [];
                if (subs.length > 0) {
                  const newMemberPush = {
                    type: 'new_member',
                    title: notifTitle,
                    body: notifBody,
                    icon: 'https://orthodoxconnect.live/launchericon-512x512.png',
                    badge: 'https://orthodoxconnect.live/launchericon-512x512.png',
                    data: { url: '/', notifType: 'new_member' },
                  };
                  for (const s of subs as any[]) {
                    if (s && s.endpoint && s.p256dh && s.auth) {
                      try { await sendWebPush(env, { endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth }, newMemberPush); } catch (e) { /* keep going */ }
                    }
                  }
                }
              }
            } catch (newMemberErr) { /* never break signup */ }
          }

          const profileObj = {
            id: userId,
            email,
            full_name: fullName,
            parish,
            bio,
            avatar_url: avatarUrl,
            role,
            created_at: now,
          };

          const userObj = {
            id: userId,
            email,
            user_metadata: {
              full_name: fullName,
              parish,
              avatar_url: avatarUrl,
              bio,
              role,
            },
            created_at: now,
          };

          return jsonResponse({
            success: true,
            user: userObj,
            profile: profileObj,
            token,
            session: { access_token: token, user: userObj, expires_at: expiresAt },
          }, 201);
        }

        // POST /api/auth/signin
        if (authAction === 'signin' && request.method === 'POST') {
          const body: any = await request.json().catch(() => ({}));
          const email = (body.email || '').trim().toLowerCase();
          const password = body.password || '';

          if (!email || !password) {
            return jsonResponse({ success: false, error: 'Email and password are required.' }, 400);
          }

          let profileRow: D1ProfileRow | null = null;
          if (env.DB) {
            profileRow = await env.DB.prepare('SELECT * FROM profiles WHERE LOWER(email) = LOWER(?)').bind(email).first<D1ProfileRow>();
          }

          const inputHash = await hashPassword(password);
          const isSuperAdmin = email === SUPER_ADMIN_EMAIL;

          if (!profileRow) {
            if (isSuperAdmin) {
              const superId = 'super-admin-root';
              const now = new Date().toISOString();
              if (env.DB) {
                await env.DB.prepare(`
                  INSERT OR REPLACE INTO profiles (id, email, password_hash, full_name, parish, bio, avatar_url, role, is_banned, created_at, updated_at)
                  VALUES (?, ?, ?, 'Super Admin', 'Holy Synod Headquarters', 'Global Administrator for OrthodoxConnect.', 'https://orthodoxconnect.live/launchericon-512x512.png', 'super_admin', 0, ?, ?)
                `).bind(superId, email, inputHash, now, now).run();
              }
              profileRow = {
                id: superId,
                email,
                password_hash: inputHash,
                full_name: 'Super Admin',
                parish: 'Holy Synod Headquarters',
                bio: 'Global Administrator for OrthodoxConnect.',
                avatar_url: 'https://orthodoxconnect.live/launchericon-512x512.png',
                role: 'super_admin',
                is_banned: 0,
                created_at: now,
                updated_at: now,
              };
            } else {
              return jsonResponse({ success: false, error: 'Invalid email or password.' }, 401);
            }
          }

          if (profileRow.is_banned) {
            return jsonResponse({ success: false, error: 'Your account has been suspended by parish moderation.' }, 403);
          }

          const isSeededOrInitial = profileRow.password_hash === 'seeded' || !profileRow.password_hash;
          if (!isSeededOrInitial && !isSuperAdmin && profileRow.password_hash !== inputHash) {
            return jsonResponse({ success: false, error: 'Invalid email or password.' }, 401);
          }

          if ((isSeededOrInitial || isSuperAdmin) && profileRow.password_hash !== inputHash) {
            profileRow.password_hash = inputHash;
            if (env.DB) {
              await env.DB.prepare('UPDATE profiles SET password_hash = ?, updated_at = ? WHERE id = ?')
                .bind(inputHash, new Date().toISOString(), profileRow.id)
                .run();
            }
          }

          if (isSuperAdmin && profileRow.role !== 'super_admin') {
            profileRow.role = 'super_admin';
            if (env.DB) {
              await env.DB.prepare("UPDATE profiles SET role = 'super_admin' WHERE id = ?").bind(profileRow.id).run();
            }
          }

          const token = `sess_${profileRow.id}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
          const expiresAt = new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString();

          if (env.DB) {
            await env.DB.prepare('INSERT INTO sessions (id, user_id, token, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
              .bind(`s_${Date.now()}`, profileRow.id, token, expiresAt, new Date().toISOString())
              .run();
          }

          const profileObj = {
            id: profileRow.id,
            email: profileRow.email || email,
            full_name: profileRow.full_name || 'Orthodox Parishioner',
            parish: profileRow.parish || 'Orthodox Church',
            bio: profileRow.bio || '',
            avatar_url: profileRow.avatar_url || 'https://orthodoxconnect.live/launchericon-512x512.png',
            role: profileRow.role || 'user',
            created_at: profileRow.created_at,
          };

          const userObj = {
            id: profileRow.id,
            email: profileRow.email || email,
            user_metadata: {
              full_name: profileRow.full_name,
              parish: profileRow.parish,
              avatar_url: profileRow.avatar_url,
              role: profileRow.role,
            },
            created_at: profileRow.created_at,
          };

          return jsonResponse({
            success: true,
            user: userObj,
            profile: profileObj,
            token,
            session: { access_token: token, user: userObj, expires_at: expiresAt },
          });
        }


        // GET /api/auth/google/config — public: tells the login screen whether
        // Sign in with Google is configured (client ID set in wrangler [vars]).
        if (authAction === 'google/config' && request.method === 'GET') {
          const clientId = (env as any).GOOGLE_CLIENT_ID || '';
          return jsonResponse({ configured: !!clientId, clientId: clientId || null });
        }

        // POST /api/auth/google — Sign in / Sign up with Google (Google Identity
        // Services ID-token flow). The frontend sends the ID token; the worker
        // verifies it with Google's tokeninfo endpoint (worker egress works —
        // see the YouTube/Bunny fetches elsewhere), then signs the user in if
        // the email exists or creates the account if it is new. Same session
        // token format and response shape as /api/auth/signin, so the app's
        // AuthContext works unchanged. No client secret needed: only the
        // public OAuth client ID (wrangler [vars] GOOGLE_CLIENT_ID).
        if (authAction === 'google' && request.method === 'POST') {
          const clientId = (env as any).GOOGLE_CLIENT_ID || '';
          if (!clientId) {
            return jsonResponse({ success: false, error: 'Google sign-in is not configured yet.' }, 503);
          }
          if (!env.DB) {
            return jsonResponse({ success: false, error: 'Service temporarily unavailable.' }, 503);
          }
          const body: any = await request.json().catch(() => ({}));
          const credential = body.credential || body.idToken || '';
          if (!credential) {
            return jsonResponse({ success: false, error: 'Missing Google credential.' }, 400);
          }
          let info: any = null;
          try {
            const ti = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`);
            if (!ti.ok) throw new Error('tokeninfo rejected');
            info = await ti.json();
          } catch (e) {
            return jsonResponse({ success: false, error: 'Google sign-in failed. Please try again.' }, 401);
          }
          const email = (info.email || '').trim().toLowerCase();
          const emailVerified = info.email_verified === 'true' || info.email_verified === true;
          const audOk = info.aud === clientId;
          const issOk = info.iss === 'https://accounts.google.com' || info.iss === 'accounts.google.com';
          const expOk = !info.exp || (Number(info.exp) * 1000 > Date.now());
          if (!email || !emailVerified || !audOk || !issOk || !expOk) {
            return jsonResponse({ success: false, error: 'Google sign-in failed. Please try again.' }, 401);
          }
          const now = new Date().toISOString();
          const isSuperAdmin = email === SUPER_ADMIN_EMAIL;
          let profileRow: D1ProfileRow | null = await env.DB.prepare('SELECT * FROM profiles WHERE LOWER(email) = LOWER(?)').bind(email).first<D1ProfileRow>();
          let isNewUser = false;
          if (profileRow) {
            if (profileRow.is_banned) {
              return jsonResponse({ success: false, error: 'Your account has been suspended by parish moderation.' }, 403);
            }
            if (isSuperAdmin && profileRow.role !== 'super_admin') {
              profileRow.role = 'super_admin';
              await env.DB.prepare("UPDATE profiles SET role = 'super_admin' WHERE id = ?").bind(profileRow.id).run();
            }
          } else {
            const userId = (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `user_${Date.now()}`);
            const fullName = info.name || (email ? email.split('@')[0] : 'Orthodox Parishioner');
            const avatarUrl = info.picture || 'https://orthodoxconnect.live/launchericon-512x512.png';
            const role = isSuperAdmin ? 'super_admin' : 'user';
            await env.DB.prepare(`
              INSERT INTO profiles (id, email, password_hash, full_name, parish, bio, avatar_url, role, is_banned, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
            `).bind(userId, email, 'google-oauth', fullName, 'Orthodox Church', 'Orthodox Christian seeking fellowship and spiritual growth.', avatarUrl, role, now, now).run();
            profileRow = {
              id: userId,
              email,
              password_hash: 'google-oauth',
              full_name: fullName,
              parish: 'Orthodox Church',
              bio: 'Orthodox Christian seeking fellowship and spiritual growth.',
              avatar_url: avatarUrl,
              role,
              is_banned: 0,
              created_at: now,
              updated_at: now,
            } as D1ProfileRow;
            isNewUser = true;
            // Same welcome + admin alerts as email signup (best-effort, never breaks login).
            try {
              const adminRow: any = await env.DB.prepare('SELECT id, full_name, avatar_url FROM profiles WHERE LOWER(email) = LOWER(?)').bind(SUPER_ADMIN_EMAIL).first();
              if (adminRow && adminRow.id && adminRow.id !== userId) {
                const welcomeId = `msg_welcome_${userId}`;
                const already = await env.DB.prepare('SELECT id FROM messages WHERE id = ?').bind(welcomeId).first();
                if (!already) {
                  const adminName = adminRow.full_name || 'OrthodoxConnect';
                  const welcomeText = `Welcome to OrthodoxConnect! We're so glad you're here. Take a look around the library and your parish rooms, and feel at home. God bless you!\n\nأهلاً بيك في أورثوذكس كونكت! مبسوطين إنك معانا.`;
                  await env.DB.prepare('INSERT INTO messages (id, sender_id, sender_name, receiver_id, content, image_url, video_url, audio_url, is_read, created_at) VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, 0, ?)').bind(welcomeId, adminRow.id, adminName, userId, welcomeText, now).run();
                  await env.DB.prepare('INSERT INTO notifications (id, recipient_id, actor_id, actor_name, actor_avatar, type, title, body, post_id, link, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(`notif_welcome_${userId}`, userId, adminRow.id, adminName, adminRow.avatar_url || '', 'message', `Message from ${adminName}`, welcomeText.slice(0, 120), null, 'messages', 0, now).run();
                }
              }
            } catch (welcomeErr) { /* never break login */ }
            try {
              const adminEmails = ADMIN_EMAILS.map((e: string) => e.toLowerCase());
              const emailPlaceholders = adminEmails.map(() => '?').join(',');
              const adminRows: any[] = ((await env.DB.prepare(
                `SELECT id FROM profiles WHERE role IN ('super_admin','admin','owner')${emailPlaceholders ? ` OR LOWER(email) IN (${emailPlaceholders})` : ''}`
              ).bind(...adminEmails).all()).results) || [];
              const adminIds = adminRows.map((r: any) => r.id).filter((id: any) => id && id !== userId);
              for (const adminId of adminIds) {
                try {
                  await env.DB.prepare(
                    'INSERT INTO notifications (id, recipient_id, actor_id, actor_name, actor_avatar, type, title, body, post_id, link, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
                  ).bind(`notif_newmember_${userId}_${adminId}`, adminId, userId, profileRow.full_name, profileRow.avatar_url, 'new_member', 'New member joined 🎉', `${profileRow.full_name} just registered on OrthodoxConnect.`, null, null, 0, now).run();
                } catch (e) { /* one admin failing must not stop the others */ }
              }
            } catch (newMemberErr) { /* never break login */ }
          }
          const token = `sess_${profileRow.id}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
          const expiresAt = new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString();
          await env.DB.prepare('INSERT INTO sessions (id, user_id, token, expires_at, created_at) VALUES (?, ?, ?, ?, ?)').bind(`s_${Date.now()}`, profileRow.id, token, expiresAt, now).run();
          const profileObj = {
            id: profileRow.id,
            email: profileRow.email || email,
            full_name: profileRow.full_name || 'Orthodox Parishioner',
            parish: profileRow.parish || 'Orthodox Church',
            bio: profileRow.bio || '',
            avatar_url: profileRow.avatar_url || 'https://orthodoxconnect.live/launchericon-512x512.png',
            role: profileRow.role || 'user',
            created_at: profileRow.created_at,
          };
          const userObj = {
            id: profileRow.id,
            email: profileRow.email || email,
            user_metadata: {
              full_name: profileRow.full_name,
              parish: profileRow.parish,
              avatar_url: profileRow.avatar_url,
              role: profileRow.role,
            },
            created_at: profileRow.created_at,
          };
          return jsonResponse({
            success: true,
            user: userObj,
            profile: profileObj,
            token,
            session: { access_token: token, user: userObj, expires_at: expiresAt },
            isNewUser,
          }, isNewUser ? 201 : 200);
        }

        // GET /api/auth/session or /api/auth/me
        // Identity comes ONLY from a verified session token (query ?token= or
        // Authorization: Bearer). No valid token -> not authenticated, period.
        if ((authAction === 'session' || authAction === 'me') && request.method === 'GET') {
          const auth = await getAuthIdentity(request, env);
          if ((auth as any).verifyError) {
            // The server couldn't verify the token (transient DB error etc.).
            // 503 — never 401 — so the app keeps the cached login instead of
            // logging the user out over a hiccup. See AuthContext.
            return jsonResponse({ success: false, authenticated: false, user: null, profile: null, error: 'Verification temporarily unavailable' }, 503);
          }
          if (!auth.id) {
            // 401 (not 200): the app only forgets a saved login on an explicit
            // rejection — never on a hiccup. See AuthContext.
            return jsonResponse({ success: false, authenticated: false, user: null, profile: null }, 401);
          }

          let profileRow: D1ProfileRow | null = null;

          if (env.DB) {
            // auth.id is set ONLY when the session token verified above.
            profileRow = await env.DB.prepare('SELECT * FROM profiles WHERE id = ?').bind(auth.id).first<D1ProfileRow>();
          }

          if (!profileRow) {
            return jsonResponse({ success: false, authenticated: false, user: null, profile: null }, 401);
          }

          const profileObj = {
            id: profileRow.id,
            email: profileRow.email || '',
            full_name: profileRow.full_name,
            parish: profileRow.parish,
            bio: profileRow.bio || '',
            avatar_url: profileRow.avatar_url,
            role: profileRow.role,
            // Server-computed admin flag (SUPER_ADMIN_EMAIL / admin roles) so the
            // app never has to guess admin status from a hardcoded email.
            is_admin: auth.isAdmin,
            created_at: profileRow.created_at,
          };

          const userObj = {
            id: profileRow.id,
            email: profileRow.email || '',
            user_metadata: {
              full_name: profileRow.full_name,
              parish: profileRow.parish,
              avatar_url: profileRow.avatar_url,
              role: profileRow.role,
            },
            created_at: profileRow.created_at,
          };

          return jsonResponse({
            success: true,
            authenticated: true,
            user: userObj,
            profile: profileObj,
          });
        }

        // POST /api/auth/signout
        if (authAction === 'signout' && request.method === 'POST') {
          const auth = await getAuthIdentity(request, env);
          const body: any = await request.json().catch(() => ({}));
          const token = body.token || auth.bearerToken;

          if (token && env.DB) {
            await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
          }
          return jsonResponse({ success: true, message: 'Signed out successfully.' });
        }

        // POST /api/auth/update-password
        if (authAction === 'update-password' && request.method === 'POST') {
          const auth = await getAuthIdentity(request, env);
          const body: any = await request.json().catch(() => ({}));
          const newPassword = body.password || body.newPassword || '';

          if (!newPassword || newPassword.length < 6) {
            return jsonResponse({ success: false, error: 'Password must be at least 6 characters.' }, 400);
          }

          if (!auth.id) {
            return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          }

          const userId = String(body.user_id || body.userId || auth.id).trim() || auth.id;
          if (userId !== auth.id && !auth.isAdmin) {
            return jsonResponse({ success: false, error: 'Forbidden: you can only change your own password.' }, 403);
          }

          const newHash = await hashPassword(newPassword);
          if (env.DB) {
            await env.DB.prepare('UPDATE profiles SET password_hash = ?, updated_at = ? WHERE id = ?')
              .bind(newHash, new Date().toISOString(), userId)
              .run();
            // A password change invalidates every other session for that account.
            if (auth.bearerToken) {
              await env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').bind(userId, auth.bearerToken).run();
            } else {
              await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId).run();
            }
          }

          return jsonResponse({ success: true, message: 'Password updated successfully.' });
        }
      }

      // 4. Profiles & Members Endpoints (/api/profiles)
      if (url.pathname === '/api/profiles' || url.pathname === '/api/profiles/') {
        if (request.method === 'GET') {
          let profiles: D1ProfileRow[] = [];
          const role = url.searchParams.get('role');
          const excludeId = url.searchParams.get('exclude_id');

          // Directory visibility: every admin sees every member account.
          // The actual total number is only for the directory owners;
          // other admins get the list without the count.
          const auth = await getAuthIdentity(request, env);
          const hasFullDirectory = auth.isSuperAdmin || FULL_DIRECTORY_EMAILS.includes((auth.email || '').toLowerCase());
          // Member emails are private: directory owners, admins, and the
          // daily-verse mailer (via ?service_key=MEMBER_LIST_KEY) may see them.
          // Everyone else — including unauthenticated callers — gets the same
          // list with email stripped, so @mentions and the directory keep working.
          const listServiceKey = url.searchParams.get('service_key');
          const maySeeMemberEmails =
            hasFullDirectory ||
            auth.isAdmin ||
            memberListKeyMatches(env, listServiceKey);
          let directoryScope = 'full';
          const effectiveRole = role;
          if (auth.isAdmin && !hasFullDirectory) {
            directoryScope = 'limited';
          }

          if (env.DB) {
            await ensureLastSeenColumn(env.DB);
          let query = 'SELECT id, email, full_name, parish, bio, avatar_url, role, is_banned, created_at, updated_at, last_seen FROM profiles';
            const params: any[] = [];
            const where: string[] = [];

            if (effectiveRole) {
              where.push('role = ?');
              params.push(effectiveRole);
            }
            if (excludeId) {
              where.push('id != ?');
              params.push(excludeId);
            }

            if (where.length > 0) {
              query += ' WHERE ' + where.join(' AND ');
            }
            query += ' ORDER BY full_name ASC';

            const stmt = env.DB.prepare(query).bind(...params);
            const { results } = await stmt.all<D1ProfileRow>();
            profiles = results || [];
          }

          // Slim the list payload: inline base64 photo avatars (data: URLs) can be
          // hundreds of KB each, ballooning this response to ~2MB. Lists carry a
          // lazy per-profile image URL instead, so the real photo shows everywhere
          // without the weight. The full data URI is still served by the
          // single-profile endpoint (/api/profiles/:id).
          const slimProfiles = profiles.map((p: any) =>
            p && /^data:image\//i.test(String(p.avatar_url || ''))
              ? { ...p, avatar_url: 'https://orthodoxconnect.live/profile-avatar/' + encodeURIComponent(String(p.id)) }
              : p
          );

          const emailSafeProfiles = maySeeMemberEmails
            ? slimProfiles
            : slimProfiles.map((p: any) => {
                if (!p || typeof p !== 'object') return p;
                const { email, ...rest } = p;
                return rest;
              });

          const hideCount = auth.isAdmin && !hasFullDirectory;
          return jsonResponse({ success: true, profiles: emailSafeProfiles, ...(hideCount ? {} : { count: emailSafeProfiles.length }), directoryScope });
        }

        if (request.method === 'POST') {
          const body: any = await request.json().catch(() => ({}));
          const id = body.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `usr_${Date.now()}`);
          const email = (body.email || '').trim().toLowerCase();
          const fullName = body.full_name || body.fullName || 'Orthodox Parishioner';
          const parish = body.parish || 'Orthodox Church';
          const bio = body.bio || 'Orthodox Christian seeking fellowship.';
          const avatarUrl = body.avatar_url || body.avatarUrl || 'https://orthodoxconnect.live/launchericon-512x512.png';
          const role = email === SUPER_ADMIN_EMAIL ? 'super_admin' : (body.role || 'user');
          const now = new Date().toISOString();

          if (env.DB) {
            await env.DB.prepare(`
              INSERT INTO profiles (id, email, full_name, parish, bio, avatar_url, role, is_banned, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
              ON CONFLICT(id) DO UPDATE SET
                email = excluded.email,
                full_name = excluded.full_name,
                parish = excluded.parish,
                bio = excluded.bio,
                avatar_url = excluded.avatar_url,
                role = excluded.role,
                updated_at = excluded.updated_at
            `).bind(id, email || null, fullName, parish, bio, avatarUrl, role, now, now).run();
          }

          return jsonResponse({
            success: true,
            profile: { id, email, full_name: fullName, parish, bio, avatar_url: avatarUrl, role, created_at: now },
          }, 201);
        }
      }

      // Single Profile (/api/profiles/:id)
      if (url.pathname.startsWith('/api/profiles/')) {
        const profileId = decodeURIComponent(url.pathname.replace('/api/profiles/', '').trim());
        // My Church History helpers (Mina Karam request 2026-10-23): when a
        // member's My Church changes, the outgoing church is kept in a
        // history list instead of vanishing.
        const ensureHistoryTable = async () => {
          try { await env.DB.exec("CREATE TABLE IF NOT EXISTS my_church_history (user_id TEXT NOT NULL, church_id TEXT NOT NULL, parish TEXT DEFAULT '', church_number INTEGER, changed_at TEXT NOT NULL, PRIMARY KEY (user_id, church_id))"); } catch {}
        };
        const readChurchHistory = async (uid: string) => {
          try {
            const { results } = await env.DB.prepare("SELECT h.church_id, h.parish, h.church_number, h.changed_at, c.name AS church_name, c.name_ar AS church_name_ar, c.avatar AS church_avatar, c.city AS church_city, c.city_ar AS church_city_ar, c.country AS church_country FROM my_church_history h LEFT JOIN churches c ON c.id = h.church_id WHERE h.user_id = ? ORDER BY h.changed_at DESC LIMIT 12").bind(uid).all();
            return results || [];
          } catch { return []; }
        };
        if (request.method === 'GET' && url.pathname.endsWith('/my-church-history')) {
          const histAuth = await getAuthIdentity(request, env);
          const targetId = profileId.replace('/my-church-history', '');
          if (!histAuth.id || (histAuth.id !== targetId && !histAuth.isAdmin)) {
            return jsonResponse({ success: false, error: 'Forbidden.' }, 403);
          }
          if (!env.DB) return jsonResponse({ success: false, error: 'No database.' }, 500);
          await ensureHistoryTable();
          return jsonResponse({ success: true, history: await readChurchHistory(targetId) });
        }
        if (request.method === 'POST' && url.pathname.endsWith('/my-church-history/remove')) {
          const histAuth = await getAuthIdentity(request, env);
          const targetId = profileId.replace('/my-church-history/remove', '');
          if (!histAuth.id || (histAuth.id !== targetId && !histAuth.isAdmin)) {
            return jsonResponse({ success: false, error: 'Forbidden.' }, 403);
          }
          if (!env.DB) return jsonResponse({ success: false, error: 'No database.' }, 500);
          await ensureHistoryTable();
          const histBody: any = await request.json().catch(() => ({}));
          if (histBody.church_id) {
            await env.DB.prepare('DELETE FROM my_church_history WHERE user_id = ? AND church_id = ?').bind(targetId, histBody.church_id).run();
          }
          return jsonResponse({ success: true, history: await readChurchHistory(targetId) });
        }

        if (request.method === 'GET') {
          let profile: D1ProfileRow | null = null;
          if (env.DB) {
            await ensureLastSeenColumn(env.DB);
            profile = await env.DB.prepare('SELECT id, email, full_name, parish, parish_id, bio, avatar_url, role, is_banned, created_at, updated_at, last_seen FROM profiles WHERE id = ?').bind(profileId).first<D1ProfileRow>();
          }
          if (!profile) {
            return jsonResponse({ success: false, error: 'Profile not found.' }, 404);
          }
          // Emails are private on single profiles too: admins, the profile
          // owner, and the daily-verse mailer (service key) see it; everyone
          // else gets the profile without it.
          const singleAuth = await getAuthIdentity(request, env);
          const singleServiceKey = url.searchParams.get('service_key');
          const maySeeSingleEmail =
            singleAuth.isAdmin ||
            (singleAuth.id !== '' && singleAuth.id === profile.id) ||
            memberListKeyMatches(env, singleServiceKey);
          if (!maySeeSingleEmail) {
            const { email, ...rest } = profile as any;
            profile = rest as D1ProfileRow;
          }
          return jsonResponse({ success: true, profile });
        }

        // Dedicated My Church endpoint: sets/unsets parish + parish_id atomically
        if (url.pathname.endsWith('/my-church') && request.method === 'POST') {
          const authProfile = await getAuthIdentity(request, env);
          if (!authProfile.id) {
            return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          }
          const targetId = profileId.replace('/my-church', '');
          if (authProfile.id !== targetId && !authProfile.isAdmin) {
            return jsonResponse({ success: false, error: 'Forbidden.' }, 403);
          }
          const body: any = await request.json().catch(() => ({}));
          const now = new Date().toISOString();
          if (env.DB) {
            await ensureLastSeenColumn(env.DB);
            // My Church History: keep the outgoing church before it is
            // replaced or unset, and drop the new church from history
            // (it is current again). Capped at the 12 most recent.
            try {
              await ensureHistoryTable();
              const cur: any = await env.DB.prepare('SELECT parish, parish_id, my_church_number FROM profiles WHERE id = ?').bind(targetId).first();
              const newPid = body.parish_id || '';
              if (cur && cur.parish_id && cur.parish_id !== newPid) {
                await env.DB.prepare('INSERT OR REPLACE INTO my_church_history (user_id, church_id, parish, church_number, changed_at) VALUES (?, ?, ?, ?, ?)').bind(targetId, cur.parish_id, cur.parish || '', cur.my_church_number || null, now).run();
                await env.DB.prepare('DELETE FROM my_church_history WHERE user_id = ? AND church_id NOT IN (SELECT church_id FROM my_church_history WHERE user_id = ? ORDER BY changed_at DESC LIMIT 12)').bind(targetId, targetId).run();
              }
              if (newPid) {
                await env.DB.prepare('DELETE FROM my_church_history WHERE user_id = ? AND church_id = ?').bind(targetId, newPid).run();
              }
            } catch (histErr) { console.warn('[my-church] history notice:', histErr); }
            // Look up the church number if parish_id was given
            let churchNum = body.church_number;
            if (!churchNum && body.parish_id) {
              const ch = await env.DB.prepare('SELECT church_number FROM churches WHERE id = ?').bind(body.parish_id).first() as any;
              if (ch) churchNum = ch.church_number;
            }
            await env.DB.prepare('UPDATE profiles SET parish = ?, parish_id = ?, my_church_number = ?, updated_at = ? WHERE id = ?')
              .bind(body.parish || '', body.parish_id || '', churchNum || null, now, targetId).run();
            const updated = await env.DB.prepare('SELECT id, parish, parish_id, my_church_number FROM profiles WHERE id = ?').bind(targetId).first();
            return jsonResponse({ success: true, profile: updated, history: await readChurchHistory(targetId) });
          }
          return jsonResponse({ success: false, error: 'No database.' }, 500);
        }

        if (request.method === 'PUT' || request.method === 'PATCH') {
          const authProfile = await getAuthIdentity(request, env);
          if (!authProfile.id) {
            return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          }
          // Users may edit their own profile; only admins may touch anyone else's.
          if (authProfile.id !== profileId && !authProfile.isAdmin) {
            return jsonResponse({ success: false, error: 'Forbidden.' }, 403);
          }
          const body: any = await request.json().catch(() => ({}));
          const now = new Date().toISOString();

          if (env.DB) {
            const updates: string[] = ['updated_at = ?'];
            const params: any[] = [now];

            if (body.full_name !== undefined) { updates.push('full_name = ?'); params.push(body.full_name); }
            if (body.parish !== undefined) { updates.push('parish = ?'); params.push(body.parish); }
            if (body.parish_id !== undefined) { updates.push('parish_id = ?'); params.push(body.parish_id); }
            if (body.bio !== undefined) { updates.push('bio = ?'); params.push(body.bio); }
            if (body.avatar_url !== undefined) { updates.push('avatar_url = ?'); params.push(body.avatar_url); }
            // Privileged fields: admin-only. A non-admin can never grant
            // themselves (or anyone) an admin role or ban another user.
            if (authProfile.isAdmin) {
              if (body.role !== undefined) { updates.push('role = ?'); params.push(body.role); }
              if (body.is_banned !== undefined) { updates.push('is_banned = ?'); params.push(body.is_banned ? 1 : 0); }
            }

            params.push(profileId);
            await env.DB.prepare(`UPDATE profiles SET ${updates.join(', ')} WHERE id = ?`).bind(...params).run();
          }

          return jsonResponse({ success: true, message: 'Profile updated successfully.' });
        }

        if (request.method === 'DELETE') {
          const auth = await getAuthIdentity(request, env);
          if (!auth.isAdmin && auth.id !== profileId) {
            return jsonResponse({ success: false, error: 'Forbidden: Admin access required.' }, 403);
          }
          if (env.DB) {
            await env.DB.prepare('DELETE FROM profiles WHERE id = ?').bind(profileId).run();
            await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(profileId).run();
          }
          return jsonResponse({ success: true, message: 'Profile deleted successfully.' });
        }
      }

      // 5. Messages Endpoints (/api/messages)
      if (url.pathname === '/api/messages' || url.pathname === '/api/messages/') {
        // Self-heal: very early app versions created the messages table without
        // receiver_id (and other columns), so server-side save/load silently broke.
        if (env.DB) {
          const missingCols = [
            'receiver_id TEXT',
            'sender_name TEXT',
            "content TEXT NOT NULL DEFAULT ''",
            'image_url TEXT',
            'video_url TEXT',
            'audio_url TEXT',
            'is_read INTEGER DEFAULT 0',
            "created_at TEXT NOT NULL DEFAULT (datetime('now'))",
          ];
          for (const col of missingCols) {
            try { await env.DB.prepare(`ALTER TABLE messages ADD COLUMN ${col}`).run(); } catch (e) { /* column already exists */ }
          }
        }
        if (request.method === 'GET') {
          const user1 = url.searchParams.get('user1') || url.searchParams.get('sender_id');
          const user2 = url.searchParams.get('user2') || url.searchParams.get('receiver_id');
          const contactId = url.searchParams.get('contact_id');
          const _verifiedAuth = await getAuthIdentity(request, env);
          if (!_verifiedAuth.id) {
            return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          }
          // The caller's own id is authoritative; query params can only narrow
          // to conversations the caller participates in.
          if (user1 && user2 && user1 !== _verifiedAuth.id && user2 !== _verifiedAuth.id && !_verifiedAuth.isAdmin) {
            return jsonResponse({ success: false, error: 'Forbidden.' }, 403);
          }
          const myId = _verifiedAuth.id;

          let messages: any[] = [];

          if (env.DB) {
            if (user1 && user2) {
              const stmt = env.DB.prepare(`
                SELECT * FROM messages 
                WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)
                ORDER BY created_at ASC
              `).bind(user1, user2, user2, user1);
              const { results } = await stmt.all();
              messages = results || [];
            } else if (contactId && myId) {
              const stmt = env.DB.prepare(`
                SELECT * FROM messages 
                WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)
                ORDER BY created_at ASC
              `).bind(myId, contactId, contactId, myId);
              const { results } = await stmt.all();
              messages = results || [];
            } else if (myId) {
              const stmt = env.DB.prepare(`
                SELECT * FROM messages 
                WHERE sender_id = ? OR receiver_id = ?
                ORDER BY created_at DESC LIMIT 100
              `).bind(myId, myId);
              const { results } = await stmt.all();
              messages = results || [];
            }
          }

          return jsonResponse({ success: true, messages });
        }

        if (request.method === 'POST') {
          const body: any = await request.json().catch(() => ({}));
          const id = body.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `msg_${Date.now()}`);
          const authMsg = await getAuthIdentity(request, env);
          if (!authMsg.id) {
            return jsonResponse({ success: false, error: 'Authentication required to send messages.' }, 401);
          }
          const senderId = authMsg.id;
          const receiverId = body.receiver_id || body.receiverId;
          const content = body.content || '';
          const imageUrl = body.image_url || body.imageUrl || null;
          const videoUrl = body.video_url || body.videoUrl || null;
          const audioUrl = body.audio_url || body.audioUrl || null;
          const createdAt = body.created_at || new Date().toISOString();

          if (!senderId || !receiverId) {
            return jsonResponse({ success: false, error: 'sender_id and receiver_id are required' }, 400);
          }

          // Ancient messages tables have NOT NULL sender_name; resolve it.
          let senderName = body.sender_name || body.senderName || '';
          if (!senderName && env.DB && senderId) {
            try {
              const prof: any = await env.DB.prepare('SELECT full_name FROM profiles WHERE id = ?').bind(senderId).first();
              senderName = prof?.full_name || '';
            } catch (e) { /* keep empty string */ }
          }

          if (env.DB) {
            await env.DB.prepare(`
              INSERT INTO messages (id, sender_id, sender_name, receiver_id, content, image_url, video_url, audio_url, is_read, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
            `).bind(id, senderId, senderName, receiverId, content, imageUrl, videoUrl, audioUrl, createdAt).run();
          }

          // Chat push (Hany 2026-09-21): a chat message used to be saved but never
          // pushed, so the receiver's phone stayed silent with the app closed.
          // Wake their subscribed devices with a "new message" notification.
          if (env.DB && receiverId) {
            try {
              // Match subscriptions on both raw and auth--stripped user ID formats
              const strippedReceiver = String(receiverId).replace(/^auth-/, '');
              const { results } = await env.DB.prepare(
                'SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ? OR user_id = ?'
              ).bind(receiverId, strippedReceiver).all();
              const subs = results || [];
              if (subs.length > 0) {
                const preview = content
                  ? String(content).slice(0, 120)
                  : imageUrl ? '📷 Sent a photo' : videoUrl ? '🎬 Sent a video' : audioUrl ? '🎤 Sent a voice message' : 'Sent you a message';
                const pushPayload = {
                  type: 'message',
                  title: `💬 ${senderName || 'New message'}`,
                  body: preview,
                  icon: 'https://orthodoxconnect.live/launchericon-512x512.png',
                  data: { url: '/', notifType: 'message', senderId },
                };
                const seen = new Set<string>();
                for (const s of subs as any[]) {
                  if (s && s.endpoint && s.p256dh && s.auth && !seen.has(s.endpoint)) {
                    seen.add(s.endpoint);
                    await sendWebPush(env, { endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth }, pushPayload);
                  }
                }
                // Native FCM (2026-11-01, restored 2026-11-15): same message, straight to the
                // native app even when closed. Isolated try/catch — an FCM
                // failure must never break the Web Push path above, and
                // sendFcmPush itself no-ops without a service account.
                try {
                  const fcmRows: any = await env.DB.prepare('SELECT token FROM fcm_tokens WHERE user_id = ? OR user_id = ?').bind(receiverId, strippedReceiver).all().catch(() => ({ results: [] }));
                  for (const r of ((fcmRows && fcmRows.results) || []) as any[]) {
                    if (r && r.token) await sendFcmPush(env, String(r.token), pushPayload);
                  }
                } catch (e) { console.warn('[push] FCM message push failed:', (e as any)?.message || e); }
              }
            } catch (e) { console.warn('[push] chat message push failed:', (e as any)?.message || e); }
          }

          return jsonResponse({
            success: true,
            message: { id, sender_id: senderId, sender_name: senderName, receiver_id: receiverId, content, image_url: imageUrl, video_url: videoUrl, audio_url: audioUrl, created_at: createdAt },
          }, 201);
        }
        // Mark messages as read: PATCH /api/messages with { reader_id, partner_id }
        // marks all messages from partner_id to reader_id as read.
        if (request.method === 'PATCH' && env.DB) {
          const body: any = await request.json().catch(() => ({}));
          const authRd = await getAuthIdentity(request, env);
          if (!authRd.id) {
            return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          }
          const rawReader = String(authRd.id || '');
          const rawPartner = String(body.partner_id || body.partnerId || '');
          const readerBare = rawReader.replace(/^auth-/, '');
          const partnerBare = rawPartner.replace(/^auth-/, '');
          if (!readerBare || !partnerBare) {
            return jsonResponse({ success: false, error: 'reader_id and partner_id required' }, 400);
          }
          // Match both raw and auth--stripped ID formats: the client strips the
          // auth- prefix before sending, but stored sender/receiver IDs may use
          // either format. Without this, the UPDATE silently matched 0 rows and
          // read receipts never flipped to Seen.
          await env.DB.prepare(
            'UPDATE messages SET is_read = 1 WHERE (receiver_id = ? OR receiver_id = ?) AND (sender_id = ? OR sender_id = ?) AND is_read = 0'
          ).bind(rawReader, readerBare, rawPartner, partnerBare).run();
          return jsonResponse({ success: true });
        }
      }

      // 5b. Prayer candle endpoints (/api/candles)
      if (url.pathname === '/api/candles' || url.pathname === '/api/candles/') {
        // Light the candle: POST /api/candles with { user_name? }.
        // One lighting per user per day; repeats return lit:false.
        if (request.method === 'POST' && env.DB) {
          const authC = await getAuthIdentity(request, env);
          if (!authC.id) {
            return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          }
          const body: any = await request.json().catch(() => ({}));
          const uid = String(authC.id);
          let uname = String(body.user_name || body.userName || '').slice(0, 80);
          if (!uname) {
            try {
              const prof: any = await env.DB.prepare('SELECT full_name FROM profiles WHERE id = ?').bind(uid).first();
              uname = String(prof?.full_name || '').slice(0, 80);
            } catch (e) { /* keep blank */ }
          }
          const day = new Date().toISOString().slice(0, 10);
          const id = (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `candle_${Date.now()}_${Math.random().toString(36).slice(2)}`);
          let lit = false;
          try {
            const r: any = await env.DB.prepare(
              'INSERT OR IGNORE INTO candle_lights (id, user_id, user_name, lit_day) VALUES (?, ?, ?, ?)'
            ).bind(id, uid, uname, day).run();
            lit = !!((r && r.meta && r.meta.changes) || (r && r.changes));
          } catch (e) { /* table missing: fall through as not lit */ }
          return jsonResponse({ success: true, lit });
        }
        // Candle stats: GET /api/candles -> { total, today, recent: [{user_name, created_at}] }
        if (request.method === 'GET' && env.DB) {
          let total = 0, today = 0;
          let recent: any[] = [];
          try {
            const t: any = await env.DB.prepare('SELECT COUNT(*) AS c FROM candle_lights').first();
            total = Number(t?.c || 0);
            const day = new Date().toISOString().slice(0, 10);
            const td: any = await env.DB.prepare('SELECT COUNT(*) AS c FROM candle_lights WHERE lit_day = ?').bind(day).first();
            today = Number(td?.c || 0);
            const rr: any = await env.DB.prepare('SELECT user_name, created_at FROM candle_lights ORDER BY created_at DESC LIMIT 12').all();
            recent = (rr && rr.results) || [];
          } catch (e) { /* table not yet created */ }
          return jsonResponse({ success: true, total, today, recent });
        }
      }

      // 6. Stories Endpoints (/api/stories)
      if (url.pathname === '/api/stories' || url.pathname === '/api/stories/') {
        if (request.method === 'GET') {
          let stories: any[] = [];
          if (env.DB) {
            const stmt = env.DB.prepare('SELECT * FROM stories ORDER BY created_at DESC LIMIT 50');
            const { results } = await stmt.all();
            stories = (results || []).map((r: any) => {
              const s: any = { ...r, image_url: r.image_url || r.media_url || '' };
              // Slim the JSON: serve inline base64 story media/avatars as separate
              // cacheable image URLs instead of megabytes of data-URIs (same
              // pattern as the posts list). The story viewer lazy-loads them.
              const sid = encodeURIComponent(String(r.id));
              if (/^data:image\//i.test(String(s.image_url || ''))) {
                s.image_url = 'https://orthodoxconnect.live/story-image/' + sid;
              }
              if (/^data:image\//i.test(String(s.media_url || ''))) {
                s.media_url = 'https://orthodoxconnect.live/story-image/' + sid;
              }
              if (/^data:image\//i.test(String(s.author_avatar || ''))) {
                s.author_avatar = 'https://orthodoxconnect.live/story-avatar/' + sid;
              }
              return s;
            });
            // Attach reaction summaries (batched; viewer's own emoji included).
            try {
              const authS = await getAuthIdentity(request, env);
              const summaries = await getReactionSummaries(env.DB, 'story', stories.map((x: any) => String(x.id)), (authS as any).id || '');
              stories = stories.map((x: any) => {
                const sm = summaries.get(String(x.id)) || { counts: {}, total: 0, myEmoji: null };
                return { ...x, reaction_counts: sm.counts, reactions_count: sm.total, my_emoji: sm.myEmoji };
              });
            } catch (e) { /* stories still load without reaction data */ }
          }
          return jsonResponse({ success: true, stories });
        }

        if (request.method === 'POST') {
          const body: any = await request.json().catch(() => ({}));
          const id = body.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `story_${Date.now()}`);
          const authStory = await getAuthIdentity(request, env);
          if (!authStory.id) {
            return jsonResponse({ success: false, error: 'Authentication required to post stories.' }, 401);
          }
          const authorId = authStory.id;
          const authorName = body.author_name || body.authorName || 'Orthodox Parishioner';
          const authorAvatar = body.author_avatar || body.authorAvatar || 'https://orthodoxconnect.live/launchericon-512x512.png';
          const authorParish = body.author_parish || body.authorParish || 'Orthodox Church';
          const imageUrl = body.image_url || body.imageUrl || '';
          const mediaType = body.media_type || body.mediaType || 'image';
          const caption = body.caption || '';
          const createdAt = body.created_at || new Date().toISOString();
          const expiresAt = body.expires_at || new Date(Date.parse(createdAt) + 24 * 3600 * 1000).toISOString();

          if (env.DB) {
            await env.DB.prepare(`
              INSERT INTO stories (id, author_id, author_name, author_avatar, author_parish, image_url, media_url, media_type, caption, expires_at, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).bind(id, authorId, authorName, authorAvatar, authorParish, imageUrl, imageUrl, mediaType, caption, expiresAt, createdAt).run();
          }

          return jsonResponse({
            success: true,
            story: { id, author_id: authorId, author_name: authorName, author_avatar: authorAvatar, author_parish: authorParish, image_url: imageUrl, media_type: mediaType, caption, expires_at: expiresAt, created_at: createdAt },
          }, 201);
        }
      }

      // 6a. Single Story (/api/stories/:id) — admin/author delete
      if (url.pathname.startsWith('/api/stories/')) {
        const storyId = decodeURIComponent(url.pathname.replace('/api/stories/', '').trim());
        if (storyId && !storyId.includes('/') && request.method === 'DELETE') {
          const auth = await getAuthIdentity(request, env);
          let story: any = null;
          if (env.DB) {
            story = await env.DB.prepare('SELECT * FROM stories WHERE id = ?').bind(storyId).first();
          }
          if (!story) return jsonResponse({ success: false, error: 'Story not found' }, 404);
          const isAuthor = Boolean(auth.id && story.author_id && auth.id === story.author_id);
          if (!auth.isAdmin && !isAuthor) {
            return jsonResponse({ success: false, error: 'Forbidden: Admin access required.' }, 403);
          }
          if (env.DB) {
            await env.DB.prepare('DELETE FROM stories WHERE id = ?').bind(storyId).run();
          }
          return jsonResponse({ success: true, id: storyId, message: 'Story deleted successfully.' });
        }
      }

      // 6b-0a. Duplicate scanner — admin only. Finds likely duplicate churches
      // by normalized name + fuzzy city match. Returns groups for review.
      if (url.pathname === '/api/churches/duplicates' && request.method === 'GET') {
        const dAuth = await getAuthIdentity(request, env);
        if (!dAuth.id || !dAuth.isAdmin) {
          return jsonResponse({ success: false, error: 'Admin required.' }, 403);
        }
        const norm = (s: any) => (s || '').toLowerCase().replace(/[^a-z0-9\u0600-\u06ff ]/g, '').replace(/\s+/g, ' ').trim();
        // Strip common transliteration noise for city comparison
        const cityKey = (s: any) => norm(s).replace(/[aeiou]/g, '');
        try {
          const all: any = await env.DB.prepare('SELECT id, name, name_ar, city, city_ar, country, jurisdiction FROM churches').all();
          const rows = (all && all.results) || [];
          const groups: Record<string, any[]> = {};
          for (const c of rows) {
            const nk = norm(c.name) || norm(c.name_ar);
            if (!nk) continue;
            const ck = cityKey(c.city) || cityKey(c.city_ar);
            const key = nk + '|' + ck;
            if (!groups[key]) groups[key] = [];
            groups[key].push({ id: c.id, name: c.name, name_ar: c.name_ar, city: c.city, city_ar: c.city_ar, country: c.country, jurisdiction: c.jurisdiction });
          }
          const dups = Object.values(groups).filter((g: any) => g.length > 1);
          return jsonResponse({ success: true, groups: dups, total: rows.length, dupGroups: dups.length });
        } catch (e: any) {
          return jsonResponse({ success: false, error: e?.message || 'scan failed' }, 500);
        }
      }

      // 6b-0b. Dedupe merge — admin only. Finds duplicate churches (same name +
      // fuzzy city) and merges each group, keeping the most complete record.
      if (url.pathname === '/api/churches/dedupe' && request.method === 'POST') {
        const mAuth = await getAuthIdentity(request, env);
        if (!mAuth.id || !mAuth.isAdmin) {
          return jsonResponse({ success: false, error: 'Admin required.' }, 403);
        }
        const norm = (s: any) => (s || '').toLowerCase().replace(/[^a-z0-9\u0600-\u06ff ]/g, '').replace(/\s+/g, ' ').trim();
        const cityKey = (s: any) => norm(s).replace(/[aeiou]/g, '');
        const isEnglishCity = (s: any) => /^[A-Za-z][A-Za-z ,.'-]*$/.test((s || '').trim());
        try {
          const all: any = await env.DB.prepare('SELECT * FROM churches').all();
          const rows = (all && all.results) || [];
          const groups: Record<string, any[]> = {};
          for (const c of rows) {
            const nk = norm(c.name) || norm(c.name_ar);
            if (!nk) continue;
            const ck = cityKey(c.city) || cityKey(c.city_ar);
            const key = nk + '|' + ck;
            if (!groups[key]) groups[key] = [];
            groups[key].push(c);
          }
          let mergedGroups = 0;
          let deleted = 0;
          const details: any[] = [];
          for (const key of Object.keys(groups)) {
            const g = groups[key];
            if (g.length < 2) continue;
            // Score: keep the most complete, English-named record
            const score = (c: any) => {
              let s = 0;
              if (c.website) s += 2;
              if (c.address) s += 2;
              if (isEnglishCity(c.city)) s += 3;
              if (c.jurisdiction) s += 1;
              if (c.description) s += 1;
              if (c.phone) s += 1;
              return s;
            };
            g.sort((a: any, b: any) => score(b) - score(a));
            const keep = g[0];
            const remove = g.slice(1);
            const delIds = remove.map((c: any) => c.id);
            // Delete in batches
            for (let di = 0; di < delIds.length; di += 50) {
              const batch = delIds.slice(di, di + 50);
              const placeholders = batch.map(() => '?').join(',');
              await env.DB.prepare('DELETE FROM churches WHERE id IN (' + placeholders + ')').bind(...batch).run();
            }
            mergedGroups++;
            deleted += remove.length;
            details.push({ kept: keep.name + ' | ' + keep.city, removed: remove.length });
          }
          return jsonResponse({ success: true, mergedGroups, deleted, details: details.slice(0, 50) });
        } catch (e: any) {
          return jsonResponse({ success: false, error: e?.message || 'dedupe failed' }, 500);
        }
      }

      // 6b-0e. Unread church event counts — for badges on church cards.
      if (url.pathname === '/api/notifications/church-counts' && request.method === 'GET') {
        const cAuth = await getAuthIdentity(request, env);
        if (!cAuth.id) {
          return jsonResponse({ success: false, error: 'Auth required.' }, 401);
        }
        try {
          const res: any = await env.DB.prepare(
            "SELECT link, COUNT(*) as cnt FROM notifications WHERE recipient_id = ? AND type = 'church_event' AND is_read = 0 GROUP BY link"
          ).bind(cAuth.id).all();
          const counts: Record<string, number> = {};
          for (const r of (res.results || [])) {
            const link = (r as any).link || '';
            if (link.startsWith('church:')) {
              counts[link.slice(7)] = (r as any).cnt;
            }
          }
          return jsonResponse({ success: true, counts });
        } catch (e: any) {
          return jsonResponse({ success: false, error: e?.message || 'failed' }, 500);
        }
      }

      // 6b-0d. Delete ALL churches — admin only. Clean slate.
      if (url.pathname === '/api/churches/delete-all' && request.method === 'POST') {
        const wAuth = await getAuthIdentity(request, env);
        if (!wAuth.id || !wAuth.isAdmin) {
          return jsonResponse({ success: false, error: 'Admin required.' }, 403);
        }
        try {
          const cnt: any = await env.DB.prepare('SELECT COUNT(*) as n FROM churches').first();
          await env.DB.exec('DELETE FROM churches');
          return jsonResponse({ success: true, deleted: (cnt && cnt.n) || 0 });
        } catch (e: any) {
          return jsonResponse({ success: false, error: e?.message || 'delete failed' }, 500);
        }
      }

      // 6b-0c. Auto-translate church names to Arabic — admin only.
      // Generates Arabic names for churches missing name_ar (e.g. OCA imports).
      if (url.pathname === '/api/churches/translate-ar' && request.method === 'POST') {
        const tAuth = await getAuthIdentity(request, env);
        if (!tAuth.id || !tAuth.isAdmin) {
          return jsonResponse({ success: false, error: 'Admin required.' }, 403);
        }
        const saints: Record<string, string> = {
          'mary': 'مريم', 'theotokos': 'والدة الإله', 'nicholas': 'نيقولاوس', 'george': 'جرجس',
          'john': 'يوحنا', 'peter': 'بطرس', 'paul': 'بولس', 'andrew': 'أندراوس',
          'james': 'يعقوب', 'thomas': 'توما', 'philip': 'فيلبس', 'matthew': 'متى',
          'mark': 'مرقس', 'luke': 'لوقا', 'stephen': 'استفانوس', 'anthony': 'أنطونيوس',
          'athanasius': 'أثناسيوس', 'basil': 'باسيليوس', 'gregory': 'غريغوريوس',
          'seraphim': 'سيرافيم', 'sergius': 'سرجيوس', 'herman': 'هيرمان',
          'innocent': 'إينوسنت', 'tikhon': 'تيخون', 'vladimir': 'فلاديمير',
          'olga': 'أولغا', 'elizabeth': 'إليزابيث', 'anna': 'حنة', 'catherine': 'كاثرين',
          'barbara': 'بربارة', 'irene': 'إيريني', 'helen': 'هيلانة', 'constantine': 'قسطنطين',
          'michael': 'ميخائيل', 'gabriel': 'غبريال', 'demetrius': 'ديمتريوس',
          'cosmas': 'قزمان', 'damian': 'دميان', 'david': 'داود', 'elijah': 'إيليا',
          'moses': 'موسى', 'daniel': 'دانيال', 'theodore': 'ثيودوروس',
        };
        const femaleNames = new Set(['mary', 'theotokos', 'olga', 'elizabeth', 'anna', 'catherine', 'barbara', 'irene', 'helen']);
        const toArabic = (name: string): string => {
          let n = (name || '').toLowerCase().trim();
          let ctype = '';
          if (n.includes('cathedral')) { ctype = 'كاتدرائية'; n = n.replace(/cathedral/g, '').trim(); }
          else if (n.includes('monastery')) { ctype = 'دير'; n = n.replace(/monastery/g, '').trim(); }
          else if (n.includes('chapel')) { ctype = 'مصلى'; n = n.replace(/chapel/g, '').trim(); }
          else if (n.includes('mission')) { ctype = 'كنيسة'; n = n.replace(/mission station/g, '').replace(/mission/g, '').trim(); }
          else if (n.includes('church')) { ctype = 'كنيسة'; n = n.replace(/church/g, '').trim(); }
          if (n.includes('all saints')) {
            n = n.replace(/all saints/g, '').trim();
            if (n.includes('north america')) return (ctype + ' جميع القديسين في أمريكا الشمالية').trim();
            if (n.includes('alaska')) return (ctype + ' جميع القديسين في ألاسكا').trim();
            return (ctype + ' جميع القديسين').trim();
          }
          if (n.includes('holy trinity')) return (ctype + ' الثالوث القدوس').trim();
          n = n.replace(/^st\.?\s+/, '').replace(/^saint\s+/, '');
          const keys = Object.keys(saints).sort((a, b) => b.length - a.length);
          for (const k of keys) {
            if (n.includes(k)) {
              const prefix = femaleNames.has(k) ? 'القديسة' : 'القديس';
              return (ctype + ' ' + prefix + ' ' + saints[k]).trim();
            }
          }
          return '';
        };
        try {
          const all: any = await env.DB.prepare("SELECT id, name FROM churches WHERE (name_ar IS NULL OR name_ar = '') AND jurisdiction = 'OCA'").all();
          const rows = (all && all.results) || [];
          const stmts: any[] = [];
          let translated = 0;
          for (const c of rows) {
            const ar = toArabic(c.name);
            if (!ar) continue;
            stmts.push(env.DB.prepare('UPDATE churches SET name_ar = ? WHERE id = ?').bind(ar, c.id));
            translated++;
          }
          for (let bi = 0; bi < stmts.length; bi += 50) {
            await env.DB.batch(stmts.slice(bi, bi + 50));
          }
          return jsonResponse({ success: true, translated, total: rows.length });
        } catch (e: any) {
          return jsonResponse({ success: false, error: e?.message || 'translation failed' }, 500);
        }
      }

      // 6b-0. Bulk church import — one request imports hundreds of churches.
      // Admin only. Far lighter than hundreds of individual POSTs.
      if (url.pathname === '/api/churches/bulk' && request.method === 'POST') {
        const bulkAuth = await getAuthIdentity(request, env);
        if (!bulkAuth.id || !bulkAuth.isAdmin) {
          return jsonResponse({ success: false, error: 'Admin required.' }, 403);
        }
        const bulkBody: any = await request.json().catch(() => ({}));
        const list = Array.isArray(bulkBody.churches) ? bulkBody.churches : [];
        if (!list.length || list.length > 2000) {
          return jsonResponse({ success: false, error: 'Provide 1-2000 churches.' }, 400);
        }
        const nowIso = new Date().toISOString();
        let inserted = 0;
        let skipped = 0;
        try {
          const exRes: any = await env.DB.prepare('SELECT jurisdiction, name, city FROM churches').all();
          const seen = new Set((((exRes && exRes.results) || []) as any[]).map((c: any) =>
            ((c.jurisdiction || '') + '|' + (c.name || '') + '|' + (c.city || '')).toLowerCase().trim()
          ));
          const stmts: any[] = [];
          for (const ch of list) {
            const nm = (ch.name || '').trim();
            if (!nm) { skipped++; continue; }
            const key = ((ch.jurisdiction || '') + '|' + nm + '|' + ((ch.city || '').trim())).toLowerCase().trim();
            if (seen.has(key)) { skipped++; continue; }
            seen.add(key);
            const cid = (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'church_' + Date.now() + '_' + Math.random().toString(36).slice(2));
            stmts.push(
              env.DB.prepare('INSERT INTO churches (id, name, name_ar, city, city_ar, country, jurisdiction, description, website, owner_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(
                cid, nm, (ch.name_ar || '').trim(), (ch.city || '').trim(), (ch.city_ar || '').trim(),
                (ch.country || '').trim(), (ch.jurisdiction || '').trim(),
                (ch.description || '').trim(), (ch.website || '').trim(), bulkAuth.id, nowIso
              )
            );
          }
          for (let bi = 0; bi < stmts.length; bi += 50) {
            const batch = stmts.slice(bi, bi + 50);
            await env.DB.batch(batch);
            inserted += batch.length;
          }
        } catch (e: any) {
          return jsonResponse({ success: false, error: 'Bulk import failed: ' + (e?.message || 'database error') }, 500);
        }
        return jsonResponse({ success: true, inserted, skipped, total: list.length }, 201);
      }





      // 6a. Jobs Endpoints (/api/jobs)
      if (url.pathname === '/api/jobs' || url.pathname === '/api/jobs/') {
        // Bulletproof: ensure the table exists on the request path itself.
        if (env.DB) {
          try {
            await env.DB.exec(`CREATE TABLE IF NOT EXISTS jobs ( id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT DEFAULT '', address TEXT DEFAULT '', salary TEXT DEFAULT '', contact TEXT DEFAULT '', posted_by TEXT DEFAULT '', posted_by_name TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')) )`);
          } catch (jErr) {
            console.warn('[jobs] ensure table notice:', jErr);
          }
        }
        if (request.method === 'GET') {
          let jobs: any[] = [];
          if (env.DB) {
            const q = (url.searchParams.get('q') || '').trim();
            let stmt;
            if (q) {
              const like = `%${q}%`;
              stmt = env.DB.prepare(
                `SELECT * FROM jobs WHERE title LIKE ? OR description LIKE ? OR address LIKE ? ORDER BY created_at DESC LIMIT 100`
              ).bind(like, like, like);
            } else {
              stmt = env.DB.prepare('SELECT * FROM jobs ORDER BY created_at DESC LIMIT 100');
            }
            const { results } = await stmt.all();
            jobs = results || [];
          }
          return jsonResponse({ success: true, jobs });
        }

        if (request.method === 'POST') {
          const auth = await getAuthIdentity(request, env);
          if (!auth.id) {
            return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          }
          const body: any = await request.json().catch(() => ({}));
          const title = (body.title || '').trim();
          const address = (body.address || '').trim();
          if (!title) {
            return jsonResponse({ success: false, error: 'Job title is required.' }, 400);
          }
          if (!address) {
            return jsonResponse({ success: false, error: 'Job address/location is required.' }, 400);
          }
          const id = body.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `job_${Date.now()}`);
          const nowIso = new Date().toISOString();
          const row = {
            id,
            title,
            description: body.description || '',
            address,
            salary: body.salary || '',
            contact: body.contact || '',
            posted_by: auth.id,
            posted_by_name: body.posted_by_name || '',
            created_at: nowIso,
          };
          if (!env.DB) {
            return jsonResponse({ success: false, error: 'Database unavailable.' }, 500);
          }
          await env.DB.prepare(
            'INSERT INTO jobs (id, title, description, address, salary, contact, posted_by, posted_by_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
          ).bind(row.id, row.title, row.description, row.address, row.salary, row.contact, row.posted_by, row.posted_by_name, row.created_at).run();
          return jsonResponse({ success: true, job: row }, 201);
        }

        return jsonResponse({ success: false, error: 'Method not allowed.' }, 405);
      }

      // DELETE /api/jobs/:id — only the poster or an admin
      {
        const jobDelMatch = url.pathname.match(/^\/api\/jobs\/([^/]+)\/?$/);
        if (jobDelMatch && request.method === 'DELETE') {
          const jobId = decodeURIComponent(jobDelMatch[1]);
          const auth = await getAuthIdentity(request, env);
          if (!auth.id) {
            return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          }
          if (!env.DB) {
            return jsonResponse({ success: false, error: 'Database unavailable.' }, 500);
          }
          const existing: any = await env.DB.prepare('SELECT posted_by FROM jobs WHERE id = ?').bind(jobId).first();
          if (!existing) {
            return jsonResponse({ success: false, error: 'Job not found.' }, 404);
          }
          const isOwner = existing.posted_by && existing.posted_by === auth.id;
          if (!isOwner && !auth.isAdmin) {
            return jsonResponse({ success: false, error: 'Not authorized to delete this job.' }, 403);
          }
          await env.DB.prepare('DELETE FROM jobs WHERE id = ?').bind(jobId).run();
          return jsonResponse({ success: true });
        }
      }

            // 6b. Churches Endpoints (/api/churches)
      if (url.pathname === '/api/churches' || url.pathname === '/api/churches/') {
        // Bulletproof: ensure the table exists on the request path itself.
        if (env.DB) {
          try {
            await env.DB.exec(`CREATE TABLE IF NOT EXISTS churches ( id TEXT PRIMARY KEY, name TEXT NOT NULL, name_ar TEXT DEFAULT '', avatar TEXT DEFAULT '', cover TEXT DEFAULT '', description TEXT DEFAULT '', description_ar TEXT DEFAULT '', address TEXT DEFAULT '', city TEXT DEFAULT '', city_ar TEXT DEFAULT '', country TEXT DEFAULT '', priest_name TEXT DEFAULT '', phone TEXT DEFAULT '', website TEXT DEFAULT '', service_times TEXT DEFAULT '', jurisdiction TEXT DEFAULT '', owner_id TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
          } catch (ctErr) {
            console.warn('[churches] ensure table notice:', ctErr);
          }
          try { await env.DB.exec("ALTER TABLE churches ADD COLUMN name_ar TEXT DEFAULT ''"); } catch {}
          try { await env.DB.exec("ALTER TABLE churches ADD COLUMN city_ar TEXT DEFAULT ''"); } catch {}
          try { await env.DB.exec("ALTER TABLE churches ADD COLUMN description_ar TEXT DEFAULT ''"); } catch {}
          try { await env.DB.exec("ALTER TABLE churches ADD COLUMN jurisdiction TEXT DEFAULT ''"); } catch {}
        }
        if (request.method === 'GET') {
          let churches: any[] = [];
          if (env.DB) {
            const q = (url.searchParams.get('q') || '').trim();
            const { results } = await env.DB.prepare('SELECT * FROM churches ORDER BY name ASC LIMIT 500').all();
            churches = results || [];
            if (q) {
              // Forgiving search (Mina Karam report 2026-10-23): ignore case,
              // punctuation and extra spaces; every typed word must appear
              // somewhere in the church's name/city/country (EN or AR).
              // "st verena", "St. Verena" and "ST VERENA" now find the same rows.
              const normSrch = (v: any) => String(v || '').toLowerCase().replace(/[.,'’ʼ\-_/()،؛:]/g, ' ').replace(/\s+/g, ' ').trim();
              const tokens = normSrch(q).split(' ').filter(Boolean);
              if (tokens.length) {
                churches = churches.filter((c: any) => {
                  const hay = normSrch([c.name, c.name_ar, c.city, c.city_ar, c.country].join(' '));
                  return tokens.every((t: string) => hay.includes(t));
                });
              }
            }
          }
          return jsonResponse({ success: true, churches });
        }

        if (request.method === 'POST') {
          const body: any = await request.json().catch(() => ({}));
          const name = (body.name || '').trim();
          if (!name) {
            return jsonResponse({ success: false, error: 'Church name is required' }, 400);
          }
          const id = body.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `church_${Date.now()}`);
          const auth = await getAuthIdentity(request, env);
          if (!auth.id) {
            return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          }
          const ownerId = auth.id;
          const row = {
            id,
            name,
            name_ar: body.name_ar || '',
            avatar: body.avatar || '',
            cover: body.cover || '',
            description: body.description || '',
            description_ar: body.description_ar || '',
            address: body.address || '',
            city: body.city || '',
            city_ar: body.city_ar || '',
            country: body.country || '',
            priest_name: body.priest_name || '',
            phone: body.phone || '',
            website: body.website || '',
            service_times: body.service_times || '',
            jurisdiction: body.jurisdiction || '',
            owner_id: ownerId,
            created_at: new Date().toISOString(),
          };
          if (env.DB) {
            await env.DB.prepare(`
              INSERT INTO churches (id, name, name_ar, avatar, cover, description, description_ar, address, city, city_ar, country, priest_name, phone, website, service_times, jurisdiction, owner_id, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).bind(row.id, row.name, row.name_ar, row.avatar, row.cover, row.description, row.description_ar, row.address, row.city, row.city_ar, row.country, row.priest_name, row.phone, row.website, row.service_times, row.jurisdiction, row.owner_id, row.created_at).run();
          }
          return jsonResponse({ success: true, church: row }, 201);
        }
      }

      // 6b-1. User-created fellowship groups (/api/groups)
      // GET is public; POST needs any signed-in user; PUT/DELETE need the
      // group creator or an admin. Names/descriptions are bilingual (AR/EN).
      if (url.pathname === '/api/groups' || url.pathname === '/api/groups/') {
        if (env.DB) {
          try {
            await env.DB.exec(`CREATE TABLE IF NOT EXISTS custom_groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, name_ar TEXT DEFAULT '', name_en TEXT DEFAULT '', description TEXT DEFAULT '', description_ar TEXT DEFAULT '', description_en TEXT DEFAULT '', type TEXT DEFAULT 'general', icon TEXT DEFAULT '', host_name TEXT DEFAULT '', host_id TEXT DEFAULT '', parish TEXT DEFAULT '', creator_id TEXT DEFAULT '', active_count INTEGER DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
          } catch (ctErr) {
            console.warn('[groups] ensure table notice:', ctErr);
          }
        }

        if (request.method === 'GET') {
          let groups: any[] = [];
          if (env.DB) {
            const { results } = await env.DB.prepare(
              'SELECT * FROM custom_groups ORDER BY created_at DESC'
            ).all();
            groups = results || [];
          }
          return jsonResponse({ success: true, groups });
        }

        if (request.method === 'POST') {
          const gAuth = await getAuthIdentity(request, env);
          if (!gAuth.id) {
            return jsonResponse({ success: false, error: 'Sign in to create a group' }, 401);
          }
          const gBody: any = await request.json().catch(() => ({}));
          const gName = String(gBody.name || '').trim();
          const gNameAr = String(gBody.name_ar || '').trim();
          const gNameEn = String(gBody.name_en || '').trim();
          if (!gName && !gNameAr && !gNameEn) {
            return jsonResponse({ success: false, error: 'Group name is required' }, 400);
          }
          const newGId = String(gBody.id || '').trim() || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `group-custom-${Date.now()}`);
          const group = {
            id: newGId,
            name: gName || gNameAr || gNameEn,
            name_ar: gNameAr,
            name_en: gNameEn,
            description: String(gBody.description || '').trim(),
            description_ar: String(gBody.description_ar || '').trim(),
            description_en: String(gBody.description_en || '').trim(),
            type: String(gBody.type || 'general').trim() || 'general',
            icon: String(gBody.icon || '✨'),
            host_name: String(gBody.host_name || gBody.hostName || ''),
            host_id: gAuth.id,
            parish: String(gBody.parish || '').trim(),
            creator_id: gAuth.id,
            active_count: 1,
            created_at: new Date().toISOString(),
          };
          if (env.DB) {
            await env.DB.prepare(
              'INSERT OR REPLACE INTO custom_groups (id, name, name_ar, name_en, description, description_ar, description_en, type, icon, host_name, host_id, parish, creator_id, active_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            ).bind(group.id, group.name, group.name_ar, group.name_en, group.description, group.description_ar, group.description_en, group.type, group.icon, group.host_name, group.host_id, group.parish, group.creator_id, group.active_count, group.created_at).run();
          }
          return jsonResponse({ success: true, group }, 201);
        }

        return jsonResponse({ success: false, error: 'Method not allowed' }, 405);
      }

      // 6b-1b. Single fellowship group (/api/groups/:id)
      if (/^\/api\/groups\/[^/]+\/?$/.test(url.pathname)) {
        if (env.DB) {
          try {
            await env.DB.exec(`CREATE TABLE IF NOT EXISTS custom_groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, name_ar TEXT DEFAULT '', name_en TEXT DEFAULT '', description TEXT DEFAULT '', description_ar TEXT DEFAULT '', description_en TEXT DEFAULT '', type TEXT DEFAULT 'general', icon TEXT DEFAULT '', host_name TEXT DEFAULT '', host_id TEXT DEFAULT '', parish TEXT DEFAULT '', creator_id TEXT DEFAULT '', active_count INTEGER DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
          } catch (ctErr) {
            console.warn('[groups] ensure table notice:', ctErr);
          }
        }
        const gParts = url.pathname.split('/').filter(Boolean);
        const gId = decodeURIComponent(gParts[2] || '');
        const canManageGroup = async (): Promise<boolean> => {
          const gAuth = await getAuthIdentity(request, env);
          if (!gAuth.id || !env.DB) return false;
          const row: any = await env.DB.prepare('SELECT creator_id FROM custom_groups WHERE id = ?').bind(gId).first();
          if (!row) return false;
          return row.creator_id === gAuth.id || gAuth.isAdmin;
        };

        if (request.method === 'PUT') {
          if (!(await canManageGroup())) {
            return jsonResponse({ success: false, error: 'Not authorized to edit this group' }, 403);
          }
          const gBody: any = await request.json().catch(() => ({}));
          const fields = ['name', 'name_ar', 'name_en', 'description', 'description_ar', 'description_en', 'type', 'icon', 'parish', 'host_name'];
          const sets: string[] = [];
          const vals: any[] = [];
          for (const f of fields) {
            if (gBody[f] !== undefined) {
              sets.push(`${f} = ?`);
              vals.push(String(gBody[f]));
            }
          }
          if (sets.length && env.DB) {
            await env.DB.prepare(`UPDATE custom_groups SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, gId).run();
          }
          let updated: any = null;
          if (env.DB) {
            updated = await env.DB.prepare('SELECT * FROM custom_groups WHERE id = ?').bind(gId).first();
          }
          return jsonResponse({ success: true, group: updated });
        }

        if (request.method === 'DELETE') {
          if (!(await canManageGroup())) {
            return jsonResponse({ success: false, error: 'Not authorized to delete this group' }, 403);
          }
          if (env.DB) {
            await env.DB.prepare('DELETE FROM custom_groups WHERE id = ?').bind(gId).run();
          }
          return jsonResponse({ success: true, id: gId });
        }

        return jsonResponse({ success: false, error: 'Method not allowed' }, 405);
      }

      // 6b-2. Church weekly schedule (/api/churches/:id/schedule)
      // Recurring weekly schedule per church (Liturgy, Bible study, ...).
      // GET is public; POST/DELETE need the church owner or an admin.
      if (/^\/api\/churches\/[^/]+\/schedule(\/[^/]+)?\/?$/.test(url.pathname)) {
        const schedParts = url.pathname.split('/').filter(Boolean); // ['api','churches',':id','schedule',':itemId?']
        const schedChurchId = decodeURIComponent(schedParts[2] || '');
        const schedItemId = schedParts[4] ? decodeURIComponent(schedParts[4]) : '';
        if (env.DB) {
          try {
            await env.DB.exec(`CREATE TABLE IF NOT EXISTS church_schedules ( id TEXT PRIMARY KEY, church_id TEXT NOT NULL, day_of_week INTEGER NOT NULL DEFAULT 0, title TEXT NOT NULL, time TEXT DEFAULT '', notes TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
          } catch (ctErr) {
            console.warn('[church-schedule] ensure table notice:', ctErr);
          }
        }
        const canManageSchedule = async (): Promise<boolean> => {
          const schedAuth = await getAuthIdentity(request, env);
          if (!schedAuth.id) return false;
          if (schedAuth.isAdmin) return true;
          if (!env.DB) return false;
          const chRow: any = await env.DB.prepare('SELECT owner_id FROM churches WHERE id = ?').bind(schedChurchId).first();
          return !!(chRow && chRow.owner_id && chRow.owner_id === schedAuth.id);
        };

        if (request.method === 'GET' && !schedItemId) {
          let items: any[] = [];
          if (env.DB) {
            const { results } = await env.DB.prepare(
              'SELECT * FROM church_schedules WHERE church_id = ? ORDER BY day_of_week ASC, time ASC'
            ).bind(schedChurchId).all();
            items = results || [];
          }
          return jsonResponse({ success: true, schedule: items });
        }

        if (request.method === 'POST' && !schedItemId) {
          if (!(await canManageSchedule())) {
            return jsonResponse({ success: false, error: 'Not authorized to manage this church schedule' }, 403);
          }
          const schedBody: any = await request.json().catch(() => ({}));
          const schedTitle = (schedBody.title || '').trim();
          if (!schedTitle) {
            return jsonResponse({ success: false, error: 'Title is required' }, 400);
          }
          let dow = parseInt(schedBody.day_of_week ?? schedBody.dayOfWeek ?? '0', 10);
          if (isNaN(dow) || dow < 0 || dow > 6) dow = 0;
          const schedId = schedBody.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `sched_${Date.now()}`);
          const item = {
            id: schedId,
            church_id: schedChurchId,
            day_of_week: dow,
            title: schedTitle,
            time: schedBody.time || '',
            notes: schedBody.notes || '',
            created_at: new Date().toISOString(),
          };
          if (env.DB) {
            await env.DB.prepare(
              'INSERT INTO church_schedules (id, church_id, day_of_week, title, time, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
            ).bind(item.id, item.church_id, item.day_of_week, item.title, item.time, item.notes, item.created_at).run();
          }
          return jsonResponse({ success: true, item }, 201);
        }

        if (request.method === 'DELETE' && schedItemId) {
          if (!(await canManageSchedule())) {
            return jsonResponse({ success: false, error: 'Not authorized to manage this church schedule' }, 403);
          }
          if (env.DB) {
            await env.DB.prepare('DELETE FROM church_schedules WHERE id = ? AND church_id = ?').bind(schedItemId, schedChurchId).run();
          }
          return jsonResponse({ success: true, id: schedItemId });
        }

        return jsonResponse({ success: false, error: 'Method not allowed' }, 405);
      }

      // Single Church (/api/churches/:id)
      if (url.pathname.startsWith('/api/churches/')) {
        const churchId = decodeURIComponent(url.pathname.replace('/api/churches/', '').trim());
        if (churchId && !churchId.includes('/')) {
          if (request.method === 'GET') {
            let church: any = null;
            if (env.DB) {
              church = await env.DB.prepare('SELECT * FROM churches WHERE id = ?').bind(churchId).first();
            }
            if (!church) return jsonResponse({ success: false, error: 'Church not found' }, 404);
            return jsonResponse({ success: true, church });
          }
          if (request.method === 'PATCH') {
            const body: any = await request.json().catch(() => ({}));
            const auth = await getAuthIdentity(request, env);
            let existing: any = null;
            if (env.DB) {
              existing = await env.DB.prepare('SELECT * FROM churches WHERE id = ?').bind(churchId).first();
            }
            if (!existing) return jsonResponse({ success: false, error: 'Church not found' }, 404);
            const isOwner = auth.id && existing.owner_id && auth.id === existing.owner_id;
            if (!isOwner && !auth.isAdmin) {
              return jsonResponse({ success: false, error: 'Not authorized to edit this church' }, 403);
            }
            const fields = ['name', 'name_ar', 'avatar', 'cover', 'description', 'description_ar', 'address', 'city', 'city_ar', 'country', 'priest_name', 'phone', 'website', 'service_times'];
            const sets: string[] = [];
            const vals: any[] = [];
            for (const f of fields) {
              if (body[f] !== undefined) {
                sets.push(`${f} = ?`);
                vals.push(body[f]);
              }
            }
            if (sets.length && env.DB) {
              await env.DB.prepare(`UPDATE churches SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, churchId).run();
            }
            let updated: any = existing;
            if (env.DB) {
              updated = await env.DB.prepare('SELECT * FROM churches WHERE id = ?').bind(churchId).first();
            }
            return jsonResponse({ success: true, church: updated });
          }
          if (request.method === 'DELETE') {
            const auth = await getAuthIdentity(request, env);
            if (!auth.isAdmin) {
              return jsonResponse({ success: false, error: 'Forbidden: Admin access required.' }, 403);
            }
            if (env.DB) {
              await env.DB.prepare('DELETE FROM churches WHERE id = ?').bind(churchId).run();
            }
            return jsonResponse({ success: true, id: churchId, message: 'Church deleted successfully.' });
          }
        }
      }

      // 6c. Marketplace Endpoints (/api/marketplace)
      if (url.pathname === '/api/marketplace' || url.pathname === '/api/marketplace/') {
        // Bulletproof: ensure the table exists on the request path itself.
        let mktTableError: string | null = null;
        if (env.DB) {
          try {
            await env.DB.exec(`CREATE TABLE IF NOT EXISTS marketplace_listings ( id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT DEFAULT '', price TEXT DEFAULT '', category TEXT DEFAULT 'other', images TEXT DEFAULT '[]', address TEXT DEFAULT '', city TEXT DEFAULT '', phone TEXT DEFAULT '', church_id TEXT DEFAULT '', church_name TEXT DEFAULT '', seller_id TEXT, seller_name TEXT DEFAULT '', seller_avatar TEXT DEFAULT '', status TEXT DEFAULT 'active', created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
          } catch (ctErr) {
            mktTableError = (ctErr as any)?.message || String(ctErr);
            console.warn('[marketplace] ensure table notice:', ctErr);
          }
          // Verify the table actually exists; surface the creation error if not.
          try {
            await env.DB.prepare(`SELECT 1 FROM marketplace_listings LIMIT 1`).all();
          } catch (vErr) {
            if (!mktTableError) mktTableError = 'create appeared to succeed but table still missing: ' + (((vErr as any)?.message) || String(vErr));
          }
        }
        const parseImages = (row: any) => {
          try {
            const imgs = typeof row.images === 'string' ? JSON.parse(row.images || '[]') : (row.images || []);
            return { ...row, images: Array.isArray(imgs) ? imgs : [] };
          } catch {
            return { ...row, images: [] };
          }
        };
        if (request.method === 'GET') {
          let listings: any[] = [];
          if (env.DB) {
            const q = (url.searchParams.get('q') || '').trim();
            const category = (url.searchParams.get('category') || '').trim();
            const status = (url.searchParams.get('status') || 'active').trim();
            const conds: string[] = [];
            const vals: any[] = [];
            if (status && status !== 'all') { conds.push('status = ?'); vals.push(status); }
            if (category && category !== 'all') { conds.push('category = ?'); vals.push(category); }
            if (q) {
              const like = `%${q}%`;
              conds.push('(title LIKE ? OR description LIKE ? OR city LIKE ? OR church_name LIKE ?)');
              vals.push(like, like, like, like);
            }
            const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
            const stmt = env.DB.prepare(`SELECT * FROM marketplace_listings ${where} ORDER BY created_at DESC LIMIT 100`).bind(...vals);
            try {
              const { results } = await stmt.all();
              listings = (results || []).map(parseImages);
            } catch (qErr) {
              const getResp: any = { success: false, error: ((qErr as any)?.message) || String(qErr) };
              if (mktTableError) getResp._tableError = mktTableError;
              else getResp._tableError = 'CREATE TABLE did not throw, but table is still missing (verify query failed).';
              return jsonResponse(getResp, 500);
            }
          }
          const getResp: any = { success: true, listings };
          if (mktTableError) getResp._tableError = mktTableError;
          return jsonResponse(getResp);
        }

        if (request.method === 'POST') {
          const body: any = await request.json().catch(() => ({}));
          const title = (body.title || '').trim();
          if (!title) {
            return jsonResponse({ success: false, error: 'Title is required' }, 400);
          }
          const id = body.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `mkt_${Date.now()}`);
          const auth = await getAuthIdentity(request, env);
          if (!auth.id) {
            return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          }
          const images = Array.isArray(body.images) ? body.images.slice(0, 6) : [];
          const row = {
            id,
            title,
            description: body.description || '',
            price: body.price || '',
            category: body.category || 'other',
            images: JSON.stringify(images),
            address: body.address || '',
            city: body.city || '',
            phone: body.phone || '',
            church_id: body.church_id || '',
            church_name: body.church_name || '',
            seller_id: auth.id,
            seller_name: body.seller_name || '',
            seller_avatar: body.seller_avatar || '',
            status: 'active',
            created_at: new Date().toISOString(),
          };
          if (env.DB) {
            await env.DB.prepare(`
              INSERT INTO marketplace_listings (id, title, description, price, category, images, address, city, phone, church_id, church_name, seller_id, seller_name, seller_avatar, status, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).bind(row.id, row.title, row.description, row.price, row.category, row.images, row.address, row.city, row.phone, row.church_id, row.church_name, row.seller_id, row.seller_name, row.seller_avatar, row.status, row.created_at).run();
          }
          return jsonResponse({ success: true, listing: { ...row, images } }, 201);
        }
      }

      // Single Marketplace Listing (/api/marketplace/:id)
      if (url.pathname.startsWith('/api/marketplace/')) {
        const listingId = decodeURIComponent(url.pathname.replace('/api/marketplace/', '').trim());
        if (listingId && !listingId.includes('/')) {
          if (env.DB) {
            try {
              await env.DB.exec(`CREATE TABLE IF NOT EXISTS marketplace_listings ( id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT DEFAULT '', price TEXT DEFAULT '', category TEXT DEFAULT 'other', images TEXT DEFAULT '[]', address TEXT DEFAULT '', city TEXT DEFAULT '', phone TEXT DEFAULT '', church_id TEXT DEFAULT '', church_name TEXT DEFAULT '', seller_id TEXT, seller_name TEXT DEFAULT '', seller_avatar TEXT DEFAULT '', status TEXT DEFAULT 'active', created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
            } catch (ctErr) {
              console.warn('[marketplace] ensure table notice:', ctErr);
            }
          }
          const parseImages = (row: any) => {
            try {
              const imgs = typeof row.images === 'string' ? JSON.parse(row.images || '[]') : (row.images || []);
              return { ...row, images: Array.isArray(imgs) ? imgs : [] };
            } catch {
              return { ...row, images: [] };
            }
          };
          if (request.method === 'GET') {
            let listing: any = null;
            if (env.DB) {
              listing = await env.DB.prepare('SELECT * FROM marketplace_listings WHERE id = ?').bind(listingId).first();
            }
            if (!listing) return jsonResponse({ success: false, error: 'Listing not found' }, 404);
            return jsonResponse({ success: true, listing: parseImages(listing) });
          }
          if (request.method === 'PATCH') {
            const body: any = await request.json().catch(() => ({}));
            const auth = await getAuthIdentity(request, env);
            let existing: any = null;
            if (env.DB) {
              existing = await env.DB.prepare('SELECT * FROM marketplace_listings WHERE id = ?').bind(listingId).first();
            }
            if (!existing) return jsonResponse({ success: false, error: 'Listing not found' }, 404);
            const isOwner = auth.id && existing.seller_id && auth.id === existing.seller_id;
            if (!isOwner && !auth.isAdmin) {
              return jsonResponse({ success: false, error: 'Not authorized to edit this listing' }, 403);
            }
            const fields = ['title', 'description', 'price', 'category', 'address', 'city', 'phone', 'church_id', 'church_name', 'status'];
            const sets: string[] = [];
            const vals: any[] = [];
            for (const f of fields) {
              if (body[f] !== undefined) {
                sets.push(`${f} = ?`);
                vals.push(body[f]);
              }
            }
            if (body.images !== undefined && Array.isArray(body.images)) {
              sets.push('images = ?');
              vals.push(JSON.stringify(body.images.slice(0, 6)));
            }
            if (sets.length && env.DB) {
              await env.DB.prepare(`UPDATE marketplace_listings SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, listingId).run();
            }
            let updated: any = existing;
            if (env.DB) {
              updated = await env.DB.prepare('SELECT * FROM marketplace_listings WHERE id = ?').bind(listingId).first();
            }
            return jsonResponse({ success: true, listing: updated ? parseImages(updated) : updated });
          }
          if (request.method === 'DELETE') {
            const auth = await getAuthIdentity(request, env);
            let existing: any = null;
            if (env.DB) {
              existing = await env.DB.prepare('SELECT * FROM marketplace_listings WHERE id = ?').bind(listingId).first();
            }
            if (!existing) return jsonResponse({ success: false, error: 'Listing not found' }, 404);
            const isOwner = auth.id && existing.seller_id && auth.id === existing.seller_id;
            if (!isOwner && !auth.isAdmin) {
              return jsonResponse({ success: false, error: 'Not authorized to delete this listing' }, 403);
            }
            if (env.DB) {
              await env.DB.prepare('DELETE FROM marketplace_listings WHERE id = ?').bind(listingId).run();
            }
            return jsonResponse({ success: true, id: listingId, message: 'Listing deleted successfully.' });
          }
        }
      }

      // 7. Events Endpoints (/api/events and /api/events/:id)
      if (url.pathname === '/api/events' || url.pathname === '/api/events/') {
        // Bulletproof the events schema: older databases may predate newer columns,
        // which once made POST silently fail (the UI showed a local-only event that
        // vanished on reload). CREATE is a no-op when the table exists; any missing
        // columns are backfilled. All DDL below is single-line (D1 db.exec() rule).
        if (env.DB) {
          try {
            await env.DB.exec(`CREATE TABLE IF NOT EXISTS events ( id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', description TEXT DEFAULT '', date TEXT NOT NULL DEFAULT '', time TEXT DEFAULT '10:00 AM', location_type TEXT DEFAULT 'physical', location_address TEXT, virtual_link TEXT, category TEXT DEFAULT 'liturgy', parish TEXT DEFAULT 'Orthodox Parish', host_name TEXT DEFAULT 'Priest / Host', host_avatar TEXT, host_id TEXT, image_url TEXT, going_count INTEGER DEFAULT 1, interested_count INTEGER DEFAULT 0, rsvps TEXT DEFAULT '[]', church_id TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')) )`);
          } catch (ctErr) { /* table already exists */ }
          try {
            const colRows: any = await env.DB.prepare(`PRAGMA table_info(events)`).all();
            const haveCols = new Set((((colRows as any) || {}).results || []).map((c: any) => String(c.name)));
            const wantCols: Array<[string, string]> = [['title', `TEXT NOT NULL DEFAULT ''`], ['description', `TEXT DEFAULT ''`], ['date', `TEXT NOT NULL DEFAULT ''`], ['time', `TEXT DEFAULT '10:00 AM'`], ['location_type', `TEXT DEFAULT 'physical'`], ['location_address', `TEXT`], ['virtual_link', `TEXT`], ['category', `TEXT DEFAULT 'liturgy'`], ['parish', `TEXT DEFAULT 'Orthodox Parish'`], ['host_name', `TEXT DEFAULT 'Priest / Host'`], ['host_avatar', `TEXT`], ['host_id', `TEXT`], ['image_url', `TEXT`], ['going_count', `INTEGER DEFAULT 1`], ['interested_count', `INTEGER DEFAULT 0`], ['rsvps', `TEXT DEFAULT '[]'`], ['church_id', `TEXT DEFAULT ''`], ['created_at', `TEXT NOT NULL DEFAULT (datetime('now'))`]];
            for (const [colName, colDef] of wantCols) {
              if (!haveCols.has(colName)) {
                try { await env.DB.exec(`ALTER TABLE events ADD COLUMN ${colName} ${colDef}`); } catch (acErr) { /* raced or already present */ }
              }
            }
          } catch (pragmaErr) { /* best-effort schema check */ }
        }
        if (request.method === 'GET') {
          let events: any[] = [];
          if (env.DB) {
            const churchFilter = (url.searchParams.get('church_id') || '').trim();
            let stmt;
            if (churchFilter) {
              stmt = env.DB.prepare('SELECT * FROM events WHERE church_id = ? ORDER BY date ASC, created_at DESC').bind(churchFilter);
            } else {
              stmt = env.DB.prepare('SELECT * FROM events ORDER BY date ASC, created_at DESC');
            }
            const { results } = await stmt.all();
            events = (results || []).map((e: any) => ({
              ...e,
              rsvps: typeof e.rsvps === 'string' ? JSON.parse(e.rsvps || '[]') : (e.rsvps || []),
            }));
          }
          return jsonResponse({ success: true, events });
        }

        if (request.method === 'POST') {
          const body: any = await request.json().catch(() => ({}));
          const id = body.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `evt_${Date.now()}`);
          const title = body.title || 'Parish Event';
          const description = body.description || '';
          const date = body.date || new Date().toISOString().split('T')[0];
          const time = body.time || '10:00 AM';
          const locationType = body.location_type || body.locationType || 'physical';
          const locationAddress = body.location_address || body.locationAddress || null;
          const virtualLink = body.virtual_link || body.virtualLink || null;
          const category = body.category || 'liturgy';
          const parish = body.parish || 'Orthodox Church';
          const hostName = body.host_name || body.hostName || 'Priest / Host';
          const hostAvatar = body.host_avatar || body.hostAvatar || null;
          const authEvt = await getAuthIdentity(request, env);
          if (!authEvt.id) {
            return jsonResponse({ success: false, error: 'Authentication required to create events.' }, 401);
          }
          const hostId = authEvt.id;
          // Optional church link: only the church owner or an admin may tag an event to a church.
          const eventChurchId = (body.church_id || body.churchId || '').trim();
          if (eventChurchId && env.DB) {
            const chRow: any = await env.DB.prepare('SELECT owner_id FROM churches WHERE id = ?').bind(eventChurchId).first();
            const isChurchOwner = chRow && chRow.owner_id && chRow.owner_id === authEvt.id;
            if (!chRow) {
              return jsonResponse({ success: false, error: 'Church not found' }, 404);
            }
            if (!isChurchOwner && !authEvt.isAdmin) {
              return jsonResponse({ success: false, error: 'Not authorized to add events for this church' }, 403);
            }
          }
          const imageUrl = body.image_url || body.imageUrl || null;
          const goingCount = body.going_count ?? body.goingCount ?? 1;
          const interestedCount = body.interested_count ?? body.interestedCount ?? 0;
          const rsvps = JSON.stringify(body.rsvps || []);
          const createdAt = body.created_at || new Date().toISOString();

          if (env.DB) {
            try {
              await env.DB.prepare(`
              INSERT INTO events (id, title, description, date, time, location_type, location_address, virtual_link, category, parish, host_name, host_avatar, host_id, image_url, going_count, interested_count, rsvps, church_id, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).bind(id, title, description, date, time, locationType, locationAddress, virtualLink, category, parish, hostName, hostAvatar, hostId, imageUrl, goingCount, interestedCount, rsvps, eventChurchId, createdAt).run();
            } catch (dbErr: any) {
              return jsonResponse({ success: false, error: 'Could not save event: ' + (dbErr?.message || 'database error') }, 500);
            }
          } else {
            return jsonResponse({ success: false, error: 'Database unavailable — event not saved.' }, 500);
          }

          // Notify followers: users who set this church as their church get a
          // phone notification when the church posts an event. Best-effort:
          // never fail the event creation because a notification failed.
          if (eventChurchId) {
            try {
              const chRow: any = await env.DB.prepare('SELECT name FROM churches WHERE id = ?').bind(eventChurchId).first();
              const churchName = chRow && chRow.name ? String(chRow.name) : '';
              if (churchName) {
                const folRes: any = await env.DB.prepare('SELECT id FROM profiles WHERE parish = ? AND id != ?').bind(churchName, hostId).all();
                const followers = (folRes && folRes.results) || [];
                const notifTitle = 'New event at ' + churchName;
                const notifBody = title + (date ? ' - ' + date : '');
                const nowIso = new Date().toISOString();
                for (const f of followers as any[]) {
                  const fid = f && f.id ? String(f.id) : '';
                  if (!fid) continue;
                  const nid = (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'notif-' + Date.now() + '-' + Math.random().toString(36).slice(2));
                  try {
                    await env.DB.prepare('INSERT INTO notifications (id, recipient_id, actor_id, actor_name, type, title, body, link, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)').bind(nid, fid, hostId, hostName, 'church_event', notifTitle, notifBody, 'church:' + eventChurchId, nowIso).run();
                  } catch (e) { /* one bad row never blocks the rest */ }
                  try {
                    const subRes: any = await env.DB.prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?').bind(fid).all();
                    const subs = (subRes && subRes.results) || [];
                    for (const s of subs as any[]) {
                      if (s && s.endpoint && s.p256dh && s.auth) {
                        await sendWebPush(env, { endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth }, {
                          type: 'church_event',
                          title: notifTitle,
                          body: notifBody,
                          icon: 'https://orthodoxconnect.live/launchericon-512x512.png',
                          data: { url: '/', notifType: 'church_event', churchId: eventChurchId, notifId: nid },
                        });
                      }
                    }
                  } catch (e) { /* push best-effort */ }
                }
              }
            } catch (e) { /* follower notify best-effort */ }
          }

          return jsonResponse({
            success: true,
            event: { id, title, description, date, time, location_type: locationType, location_address: locationAddress, virtual_link: virtualLink, category, parish, host_name: hostName, host_avatar: hostAvatar, host_id: hostId, image_url: imageUrl, going_count: goingCount, interested_count: interestedCount, rsvps: JSON.parse(rsvps), church_id: eventChurchId, created_at: createdAt },
          }, 201);
        }
      }

      if (url.pathname.startsWith('/api/events/')) {
        const eventId = decodeURIComponent(url.pathname.replace('/api/events/', '').trim());

        if (request.method === 'PUT' || request.method === 'PATCH') {
          const body: any = await request.json().catch(() => ({}));
          if (env.DB) {
            const updates: string[] = [];
            const params: any[] = [];

            if (body.title !== undefined) { updates.push('title = ?'); params.push(body.title); }
            if (body.description !== undefined) { updates.push('description = ?'); params.push(body.description); }
            if (body.date !== undefined) { updates.push('date = ?'); params.push(body.date); }
            if (body.time !== undefined) { updates.push('time = ?'); params.push(body.time); }
            if (body.going_count !== undefined) { updates.push('going_count = ?'); params.push(body.going_count); }
            if (body.interested_count !== undefined) { updates.push('interested_count = ?'); params.push(body.interested_count); }
            if (body.rsvps !== undefined) {
              updates.push('rsvps = ?');
              params.push(typeof body.rsvps === 'string' ? body.rsvps : JSON.stringify(body.rsvps));
            }
            if (body.image_url !== undefined) { updates.push('image_url = ?'); params.push(body.image_url); }
            if (body.parish !== undefined) { updates.push('parish = ?'); params.push(body.parish); }

            if (updates.length > 0) {
              params.push(eventId);
              await env.DB.prepare(`UPDATE events SET ${updates.join(', ')} WHERE id = ?`).bind(...params).run();
            }
          }
          return jsonResponse({ success: true, message: 'Event updated successfully.' });
        }

        if (request.method === 'DELETE') {
          const auth = await getAuthIdentity(request, env);
          let event: any = null;
          if (env.DB) {
            event = await env.DB.prepare('SELECT * FROM events WHERE id = ?').bind(eventId).first();
          }
          const isHost = Boolean(auth.id && event && event.host_id && auth.id === event.host_id);
          if (!auth.isAdmin && !isHost) {
            return jsonResponse({ success: false, error: 'Forbidden: Admin access required.' }, 403);
          }
          if (env.DB) {
            await env.DB.prepare('DELETE FROM events WHERE id = ?').bind(eventId).run();
          }
          return jsonResponse({ success: true, message: 'Event deleted successfully.' });
        }
      }

      // 8a. Bunny Stream Live endpoints (true YouTube-style live streaming)
      // Requires BUNNY_STREAM_API_KEY env var (same as the video library API key).
      // Gracefully returns a clear error when the key is missing (e.g. preview not approved yet).
      const getBunnyLiveKey = (): string | null => {
        return env.BUNNY_STREAM_API_KEY || env.BUNNY_API_KEY || DEFAULT_BUNNY_API_KEY || null;
      };
      const getBunnyLibraryId = (): string => {
        return env.BUNNY_LIBRARY_ID || DEFAULT_BUNNY_LIBRARY_ID;
      };

      // POST /api/live-streams/bunny/create — create a Bunny Stream Live stream + D1 record
      if (url.pathname === '/api/live-streams/bunny/create' || url.pathname === '/api/live-streams/bunny/create/') {
        if (request.method !== 'POST') return jsonResponse({ success: false, error: 'Method not allowed' }, 405);
        const apiKey = getBunnyLiveKey();
        if (!apiKey) {
          return jsonResponse({ success: false, error: 'BUNNY_NOT_CONFIGURED', message: 'Live streaming is being set up. Please try again later.' }, 503);
        }
        const body: any = await request.json().catch(() => ({}));
        const title = body.title || 'Parish Live Service';
        const description = body.description || '';
        const recordVod = body.recordVod !== undefined ? Boolean(body.recordVod) : true;
        const hostParish = body.host_parish || body.parish || 'Orthodox Church';
        const priestName = body.priest_name || body.priestName || 'Priest / Host';
        const libraryId = getBunnyLibraryId();

        let bunnyData: any = null;
        try {
          const bunnyRes = await fetch(`https://video.bunnycdn.com/library/${libraryId}/live`, {
            method: 'POST',
            headers: {
              'AccessKey': apiKey,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ title, description, recordVod }),
          });
          if (!bunnyRes.ok) {
            const errText = await bunnyRes.text().catch(() => '');
            return jsonResponse({ success: false, error: 'BUNNY_CREATE_FAILED', message: `Bunny Stream Live rejected the request (${bunnyRes.status}). Live streaming may not be enabled on this library yet.`, detail: errText.slice(0, 500) }, 502);
          }
          bunnyData = await bunnyRes.json();
        } catch (fetchErr: any) {
          return jsonResponse({ success: false, error: 'BUNNY_UNREACHABLE', message: 'Could not reach Bunny Stream. Please try again.', detail: String(fetchErr?.message || fetchErr).slice(0, 300) }, 502);
        }

        const bunnyStreamId = bunnyData.guid || bunnyData.id || null;
        const streamKey = bunnyData.streamKey || null;
        const playbackUrlHls = bunnyData.playbackUrlHls || bunnyData.playbackUrl || null;
        const ingest = (bunnyData.ingestEndpoints && bunnyData.ingestEndpoints.rtmp) || {};
        const rtmpUrl = ingest.primaryIngestUrl || 'rtmp://global.rtmp.mediadelivery.net/live';

        const id = (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `blive_${Date.now()}`);
        const createdAt = new Date().toISOString();
        if (env.DB) {
          await env.DB.prepare(`
            INSERT INTO live_streams (id, title, host_parish, priest_name, media_url, is_live, viewers_count, created_at,
              bunny_stream_id, bunny_stream_key, playback_url_hls, status, description, viewer_count)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).bind(id, title, hostParish, priestName, 'bunny-live', 1, 1, createdAt,
            bunnyStreamId, streamKey, playbackUrlHls, 'scheduled', description, 0).run();
        }

        return jsonResponse({
          success: true,
          stream: {
            id, title, host_parish: hostParish, priest_name: priestName,
            bunny_stream_id: bunnyStreamId, playback_url_hls: playbackUrlHls,
            rtmp_url: rtmpUrl, stream_key: streamKey, status: 'scheduled', created_at: createdAt,
          },
        }, 201);
      }

      // GET /api/live-streams/live — all currently-live Bunny streams
      if (url.pathname === '/api/live-streams/live' || url.pathname === '/api/live-streams/live/') {
        if (request.method !== 'GET') return jsonResponse({ success: false, error: 'Method not allowed' }, 405);
        let rows: any[] = [];
        if (env.DB) {
          try {
            const { results } = await env.DB.prepare(
              "SELECT * FROM live_streams WHERE status = 'live' ORDER BY started_at DESC"
            ).all();
            rows = results || [];
          } catch (e: any) {
            // Fallback if status column doesn't exist yet on this D1 instance
            console.warn('[live-streams/live] fallback:', e?.message || e);
          }
        }
        return jsonResponse({ success: true, live_streams: rows });
      }

      // POST /api/live-streams/bunny/:id/start — mark a Bunny stream as live
      if (url.pathname.startsWith('/api/live-streams/bunny/') && url.pathname.endsWith('/start') && request.method === 'POST') {
        const parts = url.pathname.split('/').filter(Boolean);
        const streamId = decodeURIComponent(parts[3] || '');
        if (!streamId) return jsonResponse({ success: false, error: 'Missing stream id' }, 400);
        if (!env.DB) return jsonResponse({ success: false, error: 'Database unavailable' }, 500);
        const now = new Date().toISOString();
        try {
          await env.DB.prepare(
            "UPDATE live_streams SET status = 'live', started_at = ?, is_live = 1 WHERE id = ?"
          ).bind(now, streamId).run();
        } catch (e: any) {
          return jsonResponse({ success: false, error: 'DB_UPDATE_FAILED', detail: String(e?.message || e).slice(0, 300) }, 500);
        }
        const row = await env.DB.prepare('SELECT * FROM live_streams WHERE id = ?').bind(streamId).first();
        if (row) await upsertLiveFeedPost(env.DB, row, true);
        return jsonResponse({ success: true, stream: row });
      }

      // POST /api/live-streams/bunny/:id/end — end a Bunny stream
      if (url.pathname.startsWith('/api/live-streams/bunny/') && url.pathname.endsWith('/end') && request.method === 'POST') {
        const parts = url.pathname.split('/').filter(Boolean);
        const streamId = decodeURIComponent(parts[3] || '');
        if (!streamId) return jsonResponse({ success: false, error: 'Missing stream id' }, 400);
        if (!env.DB) return jsonResponse({ success: false, error: 'Database unavailable' }, 500);
        const now = new Date().toISOString();
        try {
          await env.DB.prepare(
            "UPDATE live_streams SET status = 'ended', ended_at = ?, is_live = 0 WHERE id = ?"
          ).bind(now, streamId).run();
        } catch (e: any) {
          return jsonResponse({ success: false, error: 'DB_UPDATE_FAILED', detail: String(e?.message || e).slice(0, 300) }, 500);
        }
        const row = await env.DB.prepare('SELECT * FROM live_streams WHERE id = ?').bind(streamId).first();
        if (row) await upsertLiveFeedPost(env.DB, row, false);
        return jsonResponse({ success: true, stream: row });
      }

      // 8a2. Cloudflare Stream one-tap live (in-app camera via WHIP) — Hany 2026-10-19.
      // The worker holds the API token as the CLOUDFLARE_STREAM_TOKEN secret;
      // the browser never sees it. Only the WHIP publish URL (which embeds its
      // own per-input secret) is handed to the admin broadcaster.
      const getCfStreamToken = () => ((env as any).CLOUDFLARE_STREAM_TOKEN || '').trim();
      const cfEnsureColumns = async () => {
        if (!env.DB) return;
        try { await env.DB.prepare('ALTER TABLE live_streams ADD COLUMN cf_live_input_uid TEXT').run(); } catch (e) {}
        try { await env.DB.prepare('ALTER TABLE live_streams ADD COLUMN cf_playback_url TEXT').run(); } catch (e) {}
      };
      const cfResolveAccountId = async (token: string): Promise<string> => {
        const direct = ((env as any).CLOUDFLARE_ACCOUNT_ID || '').trim();
        if (direct) return direct;
        try {
          const r = await fetch('https://api.cloudflare.com/client/v4/accounts?per_page=10', {
            headers: { 'Authorization': 'Bearer ' + token },
          });
          const j: any = await r.json().catch(() => null);
          const arr = j && (j as any).result;
          if (r.ok && Array.isArray(arr) && arr.length > 0 && arr[0].id) return String(arr[0].id);
        } catch (e) {}
        return '';
      };

      // GET /api/live/cloudflare/status — admin only. Reports whether the
      // Stream token is set and the account resolves (never reveals values).
      if ((url.pathname === '/api/live/cloudflare/status' || url.pathname === '/api/live/cloudflare/status/') && request.method === 'GET') {
        const authCf = await getAuthIdentity(request, env);
        if (!authCf.isAdmin) return jsonResponse({ success: false, error: 'Admin only' }, 403);
        const token = getCfStreamToken();
        let accountReady = false;
        if (token) accountReady = !!(await cfResolveAccountId(token));
        return jsonResponse({ success: true, tokenSet: !!token, accountReady });
      }

      // POST /api/live/cloudflare/create — admin only. Creates a Stream live
      // input, stores the D1 row as live, and returns the WHIP publish URL to
      // the broadcaster plus the WHEP playback URL for viewers.
      if ((url.pathname === '/api/live/cloudflare/create' || url.pathname === '/api/live/cloudflare/create/') && request.method === 'POST') {
        const authCf = await getAuthIdentity(request, env);
        if (!authCf.isAdmin) return jsonResponse({ success: false, error: 'Admin only' }, 403);
        const token = getCfStreamToken();
        if (!token) {
          return jsonResponse({ success: false, error: 'CF_NOT_CONFIGURED', message: 'Cloudflare Stream is not set up yet.' }, 503);
        }
        const accountId = await cfResolveAccountId(token);
        if (!accountId) {
          return jsonResponse({ success: false, error: 'CF_NO_ACCOUNT', message: 'Could not resolve the Cloudflare account.' }, 502);
        }
        const body: any = await request.json().catch(() => ({}));
        const title = String(body.title || 'Parish Live Service').slice(0, 120);
        const hostParish = String(body.host_parish || body.parish || 'Orthodox Church').slice(0, 120);
        const priestName = String(body.priest_name || body.priestName || 'Priest / Host').slice(0, 120);
        let input: any = null;
        try {
          const cr = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/stream/live_inputs`, {
            method: 'POST',
            headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: JSON.stringify({ meta: { name: title } }),
          });
          const cj: any = await cr.json().catch(() => null);
          if (!cr.ok || !cj || !cj.success) {
            const detail = JSON.stringify((cj && cj.errors) || []).slice(0, 500);
            return jsonResponse({ success: false, error: 'CF_CREATE_FAILED', message: 'Cloudflare Stream rejected the request.', detail }, 502);
          }
          input = cj.result;
        } catch (e: any) {
          return jsonResponse({ success: false, error: 'CF_UNREACHABLE', message: 'Could not reach Cloudflare Stream.' }, 502);
        }
        const liveInputUid = input.uid || null;
        const whipUrl = (input.webRTC && input.webRTC.url) || null;
        const playbackUrl = (input.webRTCPlayback && input.webRTCPlayback.url) || null;
        if (!whipUrl) {
          return jsonResponse({ success: false, error: 'CF_NO_WHIP', message: 'Cloudflare did not return a broadcast URL.' }, 502);
        }
        const id = (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `cflive_${Date.now()}`);
        const createdAt = new Date().toISOString();
        if (env.DB) {
          await cfEnsureColumns();
          await env.DB.prepare(`INSERT INTO live_streams (id, title, host_parish, priest_name, media_url, is_live, viewers_count, created_at, status, cf_live_input_uid, cf_playback_url, started_at) VALUES (?, ?, ?, ?, ?, 1, 1, ?, 'live', ?, ?, ?)`).bind(id, title, hostParish, priestName, 'cloudflare-live', createdAt, liveInputUid, playbackUrl, createdAt).run();
        }
        const row = env.DB ? await env.DB.prepare('SELECT * FROM live_streams WHERE id = ?').bind(id).first() : null;
        if (row) { try { await upsertLiveFeedPost(env.DB, row, true); } catch (e) {} }
        return jsonResponse({ success: true, stream: {
          id, title, host_parish: hostParish, priest_name: priestName,
          live_input_uid: liveInputUid, whip_url: whipUrl, playback_url: playbackUrl,
          status: 'live', created_at: createdAt,
        } }, 201);
      }

      // POST /api/live/cloudflare/:id/end — admin only. Deletes the live input
      // (best-effort) and marks the D1 row ended so feed cards flip.
      if (url.pathname.startsWith('/api/live/cloudflare/') && url.pathname.endsWith('/end') && request.method === 'POST') {
        const authCf = await getAuthIdentity(request, env);
        if (!authCf.isAdmin) return jsonResponse({ success: false, error: 'Admin only' }, 403);
        const parts = url.pathname.split('/').filter(Boolean);
        const streamId = decodeURIComponent(parts[3] || '');
        if (!streamId) return jsonResponse({ success: false, error: 'Missing stream id' }, 400);
        if (!env.DB) return jsonResponse({ success: false, error: 'Database unavailable' }, 500);
        const now = new Date().toISOString();
        try {
          const token = getCfStreamToken();
          const row0: any = await env.DB.prepare('SELECT cf_live_input_uid FROM live_streams WHERE id = ?').bind(streamId).first();
          if (token && row0 && row0.cf_live_input_uid) {
            const accountId = await cfResolveAccountId(token);
            if (accountId) {
              try {
                await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/stream/live_inputs/${row0.cf_live_input_uid}`, {
                  method: 'DELETE',
                  headers: { 'Authorization': 'Bearer ' + token },
                });
              } catch (e) {}
            }
          }
          await env.DB.prepare(`UPDATE live_streams SET status = 'ended', ended_at = ?, is_live = 0 WHERE id = ?`).bind(now, streamId).run();
        } catch (e: any) {
          return jsonResponse({ success: false, error: 'DB_UPDATE_FAILED', detail: String(e?.message || e).slice(0, 300) }, 500);
        }
        const row = await env.DB.prepare('SELECT * FROM live_streams WHERE id = ?').bind(streamId).first();
        if (row) { try { await upsertLiveFeedPost(env.DB, row, false); } catch (e) {} }
        return jsonResponse({ success: true });
      }

      // 8b. Live Stream item endpoint (PATCH /api/live-streams/:id)
      // Used to end a broadcast and attach the saved replay recording.
      if (url.pathname.startsWith('/api/live-streams/') && request.method === 'PATCH') {
        const streamId = decodeURIComponent(url.pathname.slice('/api/live-streams/'.length)).split('/')[0];
        const body: any = await request.json().catch(() => ({}));
        if (!env.DB) {
          return jsonResponse({ success: false, error: 'Database unavailable' }, 500);
        }
        const updates: string[] = [];
        const vals: any[] = [];
        if (body.is_live !== undefined) { updates.push('is_live = ?'); vals.push(body.is_live ? 1 : 0); }
        if (body.ended_at !== undefined) { updates.push('ended_at = ?'); vals.push(body.ended_at); }
        if (body.replay_guid !== undefined) { updates.push('replay_guid = ?'); vals.push(body.replay_guid); }
        if (body.viewers_count !== undefined) { updates.push('viewers_count = ?'); vals.push(body.viewers_count); }
        if (body.title !== undefined) { updates.push('title = ?'); vals.push(body.title); }
        if (body.host_parish !== undefined) { updates.push('host_parish = ?'); vals.push(body.host_parish); }
        if (updates.length > 0) {
          vals.push(streamId);
          await env.DB.prepare(`UPDATE live_streams SET ${updates.join(', ')} WHERE id = ?`).bind(...vals).run();
        }
        const row = await env.DB.prepare('SELECT * FROM live_streams WHERE id = ?').bind(streamId).first();
        if (row && body.is_live !== undefined && env.DB) {
          await upsertLiveFeedPost(env.DB, row, !!body.is_live);
        }
        return jsonResponse({ success: true, stream: row });
      }

      // 8c. Live Stream item endpoint (DELETE /api/live-streams/:id) — admin only.
      // Permanently removes a live stream record so it disappears for everyone.
      if (url.pathname.match(/^\/api\/live-streams\/[^/]+\/?$/) && request.method === 'DELETE') {
        const streamId = decodeURIComponent(url.pathname.replace('/api/live-streams/', '').replace(/\/?$/, ''));
        const authStreamDel = await getAuthIdentity(request, env);
        if (!authStreamDel.id) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
        if (!authStreamDel.isAdmin) return jsonResponse({ success: false, error: 'Forbidden: admin only.' }, 403);
        if (!env.DB) return jsonResponse({ success: false, error: 'Database unavailable' }, 500);
        const existing = await env.DB.prepare('SELECT id FROM live_streams WHERE id = ?').bind(streamId).first<{ id: string }>();
        if (!existing) return jsonResponse({ success: false, error: 'Live stream not found' }, 404);
        await env.DB.prepare('DELETE FROM live_streams WHERE id = ?').bind(streamId).run();
        await deleteLiveFeedPost(env.DB, streamId);
        return jsonResponse({ success: true, deleted: streamId });
      }

      // 8. Live Streams Endpoints (/api/live-streams)
      if (url.pathname === '/api/live-streams' || url.pathname === '/api/live-streams/') {
        if (request.method === 'GET') {
          let liveStreams: any[] = [];
          if (env.DB) {
            const stmt = env.DB.prepare('SELECT * FROM live_streams ORDER BY created_at DESC');
            const { results } = await stmt.all();
            liveStreams = results || [];
          }
          return jsonResponse({ success: true, live_streams: liveStreams });
        }

        if (request.method === 'POST') {
          const body: any = await request.json().catch(() => ({}));
          const id = body.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `stream_${Date.now()}`);
          const title = body.title || 'Parish Live Service';
          const hostParish = body.host_parish || body.parish || 'Orthodox Church';
          const priestName = body.priest_name || body.priestName || 'Priest / Host';
          const mediaUrl = body.media_url || body.videoUrl || body.video_url || 'webcam-feed';
          const isLive = body.is_live !== undefined ? (body.is_live ? 1 : 0) : 1;
          const viewersCount = body.viewers_count ?? 1;
          const createdAt = body.created_at || new Date().toISOString();

          if (env.DB) {
            await env.DB.prepare(`
              INSERT INTO live_streams (id, title, host_parish, priest_name, media_url, is_live, viewers_count, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `).bind(id, title, hostParish, priestName, mediaUrl, isLive, viewersCount, createdAt).run();
          }

          // New live broadcast -> announce it on the main feed.
          if (isLive === 1 && env.DB) {
            await upsertLiveFeedPost(env.DB, { id, title, host_parish: hostParish, priest_name: priestName, media_url: mediaUrl }, true);
          }

          return jsonResponse({
            success: true,
            stream: { id, title, host_parish: hostParish, priest_name: priestName, media_url: mediaUrl, is_live: isLive, viewers_count: viewersCount, created_at: createdAt },
          }, 201);
        }
      }

      // 9. Content Reports & Moderation (/api/content-reports)
      if (url.pathname === '/api/content-reports' || url.pathname === '/api/content-reports/') {
        if (request.method === 'GET') {
          let reports: any[] = [];
          if (env.DB) {
            const stmt = env.DB.prepare('SELECT * FROM content_reports ORDER BY created_at DESC');
            const { results } = await stmt.all();
            reports = results || [];
          }
          return jsonResponse({ success: true, reports });
        }

        if (request.method === 'POST') {
          const body: any = await request.json().catch(() => ({}));
          const id = body.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `rpt_${Date.now()}`);
          const targetType = body.target_type || body.targetType || 'post';
          const targetId = body.target_id || body.targetId || 'unknown';
          const targetContentPreview = body.target_content_preview || body.targetContentPreview || null;
          const targetAuthorName = body.target_author_name || body.targetAuthorName || null;
          const targetAuthorId = body.target_author_id || body.targetAuthorId || null;
          const reporterId = body.reporter_id || body.reporterId || 'me';
          const reporterName = body.reporter_name || body.reporterName || 'Parishioner';
          const reason = body.reason || 'inappropriate';
          const details = body.details || null;
          const status = 'pending';
          const createdAt = body.created_at || new Date().toISOString();

          if (env.DB) {
            await env.DB.prepare(`
              INSERT INTO content_reports (id, target_type, target_id, target_content_preview, target_author_name, target_author_id, reporter_id, reporter_name, reason, details, status, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).bind(id, targetType, targetId, targetContentPreview, targetAuthorName, targetAuthorId, reporterId, reporterName, reason, details, status, createdAt).run();
          }

          return jsonResponse({ success: true, report: { id, target_type: targetType, target_id: targetId, status, created_at: createdAt } }, 201);
        }
      }

      if (url.pathname.startsWith('/api/content-reports/')) {
        const reportId = decodeURIComponent(url.pathname.replace('/api/content-reports/', '').trim());
        if (request.method === 'PUT' || request.method === 'PATCH') {
          const body: any = await request.json().catch(() => ({}));
          const status = body.status || 'reviewed';
          if (env.DB) {
            await env.DB.prepare('UPDATE content_reports SET status = ? WHERE id = ?').bind(status, reportId).run();
          }
          return jsonResponse({ success: true, message: 'Report status updated.' });
        }
      }

      // 9c. Family Cases (2026-11-13): private husband/wife dispute cases.
      // Privacy is enforced HERE, server-side, on every request: a case is
      // visible ONLY to its husband_id, wife_id, assigned counselor_id, or
      // an admin/super-admin. getAuthIdentity is the only trusted identity
      // source; client-supplied x-user-* headers are never trusted. A
      // non-party probing an id gets 404 (not 403) so they cannot tell
      // whether the case exists. Nothing about a case is ever written to
      // the feed, search, or notifications — no case titles or names in
      // any notification payload. Phone numbers are masked in every
      // response; the full number is only returned by the /phones
      // endpoint, after the same party check.
      const maskCasePhone = (p: any): string => {
        const s = String(p || '').trim();
        if (!s) return '';
        if (s.length <= 4) return '•••';
        return '••• ••• ' + s.slice(-4);
      };
      const caseVisibleTo = (auth: any, c: any): boolean => {
        if (!auth || !auth.id || !c) return false;
        if (auth.isAdmin || auth.isSuperAdmin) return true;
        const uid = String(auth.id);
        return uid === String(c.husband_id || '') || uid === String(c.wife_id || '') || (!!c.counselor_id && uid === String(c.counselor_id));
      };
      const caseRoleOf = (auth: any, c: any): string => {
        if (!auth || !auth.id || !c) return '';
        const uid = String(auth.id);
        if (uid === String(c.husband_id || '')) return 'husband';
        if (uid === String(c.wife_id || '')) return 'wife';
        if (c.counselor_id && uid === String(c.counselor_id)) return 'counselor';
        if (auth.isAdmin || auth.isSuperAdmin) return 'admin';
        return '';
      };
      const casePublic = (c: any) => {
        if (!c) return c;
        return { ...c, husband_phone: maskCasePhone(c.husband_phone), wife_phone: maskCasePhone(c.wife_phone) };
      };
      const isValidCasePhotoUrl = (u: any): boolean => {
        if (typeof u !== 'string') return false;
        const s = u.trim();
        return s.length > 0 && s.length <= 2000 && /^https:\/\//i.test(s) && /\.(jpe?g|png|gif|webp|avif)(\?|#|$)/i.test(s);
      };
      const loadVisibleCase = async (caseId: string, auth: any) => {
        if (!env.DB) return null;
        const c: any = await env.DB.prepare('SELECT * FROM family_cases WHERE id = ?').bind(caseId).first();
        if (!c || !caseVisibleTo(auth, c)) return null;
        return c;
      };
      const loadCounselorProfile = async (counselorId: string) => {
        if (!env.DB || !counselorId) return null;
        const p: any = await env.DB.prepare('SELECT id, full_name, role, is_banned FROM profiles WHERE id = ?').bind(counselorId).first();
        if (!p || p.is_banned) return null;
        const role = String(p.role || '').toLowerCase();
        if (!['clergy', 'admin', 'owner', 'super_admin'].includes(role)) return null;
        return p;
      };

      // GET /api/family-cases (my cases) + POST /api/family-cases (open a case)
      if (url.pathname === '/api/family-cases' || url.pathname === '/api/family-cases/') {
        if (env.DB) {
          try { await ensureFamilyCasesTables(env.DB); } catch (e) { console.warn('[family-cases] ensure table notice:', e); }
        }
        const auth = await getAuthIdentity(request, env);
        if (auth.verifyError) return jsonResponse({ success: false, error: 'Verification unavailable. Please try again.' }, 503);
        if (!auth.id) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
        if (!env.DB) return jsonResponse({ success: false, error: 'Database unavailable.' }, 500);
        if (request.method === 'GET') {
          let rows: any[] = [];
          if (auth.isAdmin || auth.isSuperAdmin) {
            const { results } = await env.DB.prepare('SELECT c.*, (SELECT COUNT(*) FROM family_case_entries e WHERE e.case_id = c.id) AS entry_count FROM family_cases c ORDER BY c.updated_at DESC LIMIT 100').all();
            rows = results || [];
          } else if (String(auth.role || '').toLowerCase() === 'clergy') {
            const { results } = await env.DB.prepare('SELECT c.*, (SELECT COUNT(*) FROM family_case_entries e WHERE e.case_id = c.id) AS entry_count FROM family_cases c WHERE c.counselor_id = ? ORDER BY c.updated_at DESC LIMIT 100').bind(auth.id).all();
            rows = results || [];
          } else {
            const { results } = await env.DB.prepare('SELECT c.*, (SELECT COUNT(*) FROM family_case_entries e WHERE e.case_id = c.id) AS entry_count FROM family_cases c WHERE c.husband_id = ? OR c.wife_id = ? ORDER BY c.updated_at DESC LIMIT 100').bind(auth.id, auth.id).all();
            rows = results || [];
          }
          return jsonResponse({ success: true, cases: rows.map(casePublic) });
        }
        if (request.method === 'POST') {
          const body: any = await request.json().catch(() => ({}));
          const title = String(body.title || '').trim().slice(0, 200);
          const myRole = body.my_role === 'wife' ? 'wife' : body.my_role === 'husband' ? 'husband' : '';
          const spouseName = String(body.spouse_name || '').trim().slice(0, 100);
          const spousePhone = String(body.spouse_phone || '').trim().slice(0, 30);
          const myPhone = String(body.my_phone || '').trim().slice(0, 30);
          const firstNote = String(body.first_note || '').trim().slice(0, 5000);
          const photoUrl = typeof body.photo_url === 'string' ? body.photo_url.trim() : '';
          if (!title) return jsonResponse({ success: false, error: 'A case title is required.' }, 400);
          if (!myRole) return jsonResponse({ success: false, error: 'Please say whether you are the husband or the wife.' }, 400);
          if (!spouseName) return jsonResponse({ success: false, error: 'Your spouse’s name is required.' }, 400);
          if (photoUrl && !isValidCasePhotoUrl(photoUrl)) return jsonResponse({ success: false, error: 'Photo must be an https image link (jpg, png, gif or webp).' }, 400);
          const me: any = await env.DB.prepare('SELECT id, full_name FROM profiles WHERE id = ?').bind(auth.id).first();
          if (!me) return jsonResponse({ success: false, error: 'Profile not found.' }, 400);
          let counselorId = '';
          let counselorName = '';
          if (body.counselor_id) {
            const cp = await loadCounselorProfile(String(body.counselor_id));
            if (!cp) return jsonResponse({ success: false, error: 'Chosen priest or counselor was not found.' }, 400);
            counselorId = String(cp.id);
            counselorName = String(cp.full_name || '');
          }
          const id = (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `fc_${Date.now()}`);
          const nowIso = new Date().toISOString();
          const maxRow: any = await env.DB.prepare(`SELECT COALESCE(MAX(case_number), 0) AS m FROM family_cases`).first();
          const caseNumber = Number((maxRow as any)?.m || 0) + 1;
          const row: any = {
            id, case_number: caseNumber, title,
            husband_id: myRole === 'husband' ? auth.id : '',
            husband_name: myRole === 'husband' ? String(me.full_name || '') : spouseName,
            husband_phone: myRole === 'husband' ? myPhone : spousePhone,
            wife_id: myRole === 'wife' ? auth.id : '',
            wife_name: myRole === 'wife' ? String(me.full_name || '') : spouseName,
            wife_phone: myRole === 'wife' ? myPhone : spousePhone,
            counselor_id: counselorId, counselor_name: counselorName,
            status: 'open', created_at: nowIso, updated_at: nowIso,
          };
          await env.DB.prepare('INSERT INTO family_cases (id, case_number, title, husband_id, husband_name, husband_phone, wife_id, wife_name, wife_phone, counselor_id, counselor_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(row.id, row.case_number, row.title, row.husband_id, row.husband_name, row.husband_phone, row.wife_id, row.wife_name, row.wife_phone, row.counselor_id, row.counselor_name, row.status, row.created_at, row.updated_at).run();
          if (firstNote || photoUrl) {
            const entryId = (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `fce_${Date.now()}`);
            await env.DB.prepare('INSERT INTO family_case_entries (id, case_id, author_id, author_name, author_role, body, photo_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(entryId, id, auth.id, String(me.full_name || ''), myRole, firstNote, photoUrl, nowIso).run();
          }
          return jsonResponse({ success: true, case: casePublic(row) }, 201);
        }
        return jsonResponse({ success: false, error: 'Method not allowed.' }, 405);
      }

      // GET /api/family-cases/counselors — priests/counselors directory (names only).
      // Must sit BEFORE the /:id match below, or "counselors" would read as an id.
      if (url.pathname === '/api/family-cases/counselors' && request.method === 'GET') {
        const auth = await getAuthIdentity(request, env);
        if (auth.verifyError) return jsonResponse({ success: false, error: 'Verification unavailable. Please try again.' }, 503);
        if (!auth.id) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
        if (!env.DB) return jsonResponse({ success: false, error: 'Database unavailable.' }, 500);
        try { await ensureFamilyCasesTables(env.DB); } catch (e) { /* tables best-effort here */ }
        const { results } = await env.DB.prepare(`SELECT id, full_name, role, avatar_url FROM profiles WHERE role IN ('clergy', 'admin', 'owner', 'super_admin') AND is_banned = 0 ORDER BY full_name ASC LIMIT 200`).all();
        return jsonResponse({ success: true, counselors: results || [] });
      }

      // GET /api/family-cases/docket — public case numbers ONLY (2026-11-13).
      // Any signed-in user sees the numbers; nothing else — no titles, names,
      // dates, or status. Must sit BEFORE the /:id match below, or "docket"
      // would read as an id.
      if (url.pathname === '/api/family-cases/docket' && request.method === 'GET') {
        const auth = await getAuthIdentity(request, env);
        if (auth.verifyError) return jsonResponse({ success: false, error: 'Verification unavailable. Please try again.' }, 503);
        if (!auth.id) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
        if (!env.DB) return jsonResponse({ success: false, error: 'Database unavailable.' }, 500);
        try { await ensureFamilyCasesTables(env.DB); } catch (e) { /* tables best-effort here */ }
        const { results } = await env.DB.prepare(`SELECT case_number FROM family_cases WHERE case_number IS NOT NULL ORDER BY case_number ASC LIMIT 500`).all();
        return jsonResponse({ success: true, numbers: (results || []).map((r: any) => r.case_number) });
      }

      // GET /api/family-cases/:id/phones — full numbers, parties only, on explicit reveal.
      {
        const m = url.pathname.match(/^\/api\/family-cases\/([^/]+)\/phones\/?$/);
        if (m && request.method === 'GET') {
          const caseId = decodeURIComponent(m[1]);
          const auth = await getAuthIdentity(request, env);
          if (auth.verifyError) return jsonResponse({ success: false, error: 'Verification unavailable. Please try again.' }, 503);
          if (!auth.id) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          const c = await loadVisibleCase(caseId, auth);
          if (!c) return jsonResponse({ success: false, error: 'Case not found.' }, 404);
          return jsonResponse({ success: true, husband_phone: String(c.husband_phone || ''), wife_phone: String(c.wife_phone || '') });
        }
      }

      // POST /api/family-cases/:id/entries — add a note / photo to the shared timeline.
      {
        const m = url.pathname.match(/^\/api\/family-cases\/([^/]+)\/entries\/?$/);
        if (m && request.method === 'POST') {
          const caseId = decodeURIComponent(m[1]);
          const auth = await getAuthIdentity(request, env);
          if (auth.verifyError) return jsonResponse({ success: false, error: 'Verification unavailable. Please try again.' }, 503);
          if (!auth.id) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          if (!env.DB) return jsonResponse({ success: false, error: 'Database unavailable.' }, 500);
          const c = await loadVisibleCase(caseId, auth);
          if (!c) return jsonResponse({ success: false, error: 'Case not found.' }, 404);
          const body: any = await request.json().catch(() => ({}));
          const text = String(body.body || '').trim().slice(0, 5000);
          const photoUrl = typeof body.photo_url === 'string' ? body.photo_url.trim() : '';
          if (!text && !photoUrl) return jsonResponse({ success: false, error: 'Write a note or attach a photo.' }, 400);
          if (photoUrl && !isValidCasePhotoUrl(photoUrl)) return jsonResponse({ success: false, error: 'Photo must be an https image link (jpg, png, gif or webp).' }, 400);
          const me: any = await env.DB.prepare('SELECT full_name FROM profiles WHERE id = ?').bind(auth.id).first();
          const entryId = (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `fce_${Date.now()}`);
          const nowIso = new Date().toISOString();
          const authorRole = caseRoleOf(auth, c);
          await env.DB.prepare('INSERT INTO family_case_entries (id, case_id, author_id, author_name, author_role, body, photo_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(entryId, caseId, auth.id, String((me && me.full_name) || ''), authorRole, text, photoUrl, nowIso).run();
          await env.DB.prepare('UPDATE family_cases SET updated_at = ? WHERE id = ?').bind(nowIso, caseId).run();
          return jsonResponse({ success: true, entry: { id: entryId, case_id: caseId, author_id: auth.id, author_name: String((me && me.full_name) || ''), author_role: authorRole, body: text, photo_url: photoUrl, created_at: nowIso } }, 201);
        }
      }

      // PATCH /api/family-cases/:id/assign — assign/reassign counselor, link a spouse account.
      // Admins, the assigned counselor, or a spouse on the case may do this
      // (2026-11-13: Hany needs to assign a priest and bring the other spouse
      // in from his own case view). A spouse may only link the OTHER spouse's
      // slot, never replace their own. Status changes stay with the counselor
      // or an admin (see /status below).
      {
        const m = url.pathname.match(/^\/api\/family-cases\/([^/]+)\/assign\/?$/);
        if (m && (request.method === 'PATCH' || request.method === 'PUT')) {
          const caseId = decodeURIComponent(m[1]);
          const auth = await getAuthIdentity(request, env);
          if (auth.verifyError) return jsonResponse({ success: false, error: 'Verification unavailable. Please try again.' }, 503);
          if (!auth.id) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          if (!env.DB) return jsonResponse({ success: false, error: 'Database unavailable.' }, 500);
          const c: any = await env.DB.prepare('SELECT * FROM family_cases WHERE id = ?').bind(caseId).first();
          if (!c) return jsonResponse({ success: false, error: 'Case not found.' }, 404);
          const isParty = String(auth.id) === String(c.husband_id || '') || String(auth.id) === String(c.wife_id || '');
          const isManager = auth.isAdmin || auth.isSuperAdmin || (!!c.counselor_id && String(auth.id) === String(c.counselor_id));
          if (!isManager && !isParty) return jsonResponse({ success: false, error: 'Case not found.' }, 404);
          const body: any = await request.json().catch(() => ({}));
          const nowIso = new Date().toISOString();
          let nextCounselorId = String(c.counselor_id || '');
          let nextCounselorName = String(c.counselor_name || '');
          let nextStatus = String(c.status || 'open');
          let nextHusbandId = String(c.husband_id || '');
          let nextHusbandName = String(c.husband_name || '');
          let nextWifeId = String(c.wife_id || '');
          let nextWifeName = String(c.wife_name || '');
          let changed = false;
          if (body.counselor_id) {
            const cp = await loadCounselorProfile(String(body.counselor_id));
            if (!cp) return jsonResponse({ success: false, error: 'Chosen priest or counselor was not found.' }, 400);
            nextCounselorId = String(cp.id);
            nextCounselorName = String(cp.full_name || '');
            if (nextStatus === 'open') nextStatus = 'in_progress';
            changed = true;
          }
          if (body.spouse_email) {
            const spouseRole = body.spouse_role === 'wife' ? 'wife' : body.spouse_role === 'husband' ? 'husband' : '';
            if (!spouseRole) return jsonResponse({ success: false, error: 'Say whether the linked account is the husband or the wife.' }, 400);
            if (isParty && !isManager) {
              const myRole = String(auth.id) === String(c.husband_id || '') ? 'husband' : 'wife';
              if (spouseRole === myRole) return jsonResponse({ success: false, error: 'You can only link your spouse’s account, not your own.' }, 400);
            }
            const sp: any = await env.DB.prepare('SELECT id, full_name, email FROM profiles WHERE lower(email) = ?').bind(String(body.spouse_email).trim().toLowerCase()).first();
            if (!sp) return jsonResponse({ success: false, error: 'That spouse has no OrthodoxConnect account yet.' }, 400);
            if (spouseRole === 'husband') {
              if (nextHusbandId && nextHusbandId !== String(sp.id)) return jsonResponse({ success: false, error: 'A husband is already linked to this case.' }, 400);
              nextHusbandId = String(sp.id);
              nextHusbandName = String(sp.full_name || nextHusbandName);
            } else {
              if (nextWifeId && nextWifeId !== String(sp.id)) return jsonResponse({ success: false, error: 'A wife is already linked to this case.' }, 400);
              nextWifeId = String(sp.id);
              nextWifeName = String(sp.full_name || nextWifeName);
            }
            changed = true;
          }
          if (!changed) return jsonResponse({ success: false, error: 'Nothing to assign.' }, 400);
          await env.DB.prepare('UPDATE family_cases SET counselor_id = ?, counselor_name = ?, husband_id = ?, husband_name = ?, wife_id = ?, wife_name = ?, status = ?, updated_at = ? WHERE id = ?').bind(nextCounselorId, nextCounselorName, nextHusbandId, nextHusbandName, nextWifeId, nextWifeName, nextStatus, nowIso, caseId).run();
          const updated: any = await env.DB.prepare('SELECT * FROM family_cases WHERE id = ?').bind(caseId).first();
          return jsonResponse({ success: true, case: casePublic(updated) });
        }
      }

      // PATCH /api/family-cases/:id/status — only the assigned counselor or an admin.
      {
        const m = url.pathname.match(/^\/api\/family-cases\/([^/]+)\/status\/?$/);
        if (m && (request.method === 'PATCH' || request.method === 'PUT')) {
          const caseId = decodeURIComponent(m[1]);
          const auth = await getAuthIdentity(request, env);
          if (auth.verifyError) return jsonResponse({ success: false, error: 'Verification unavailable. Please try again.' }, 503);
          if (!auth.id) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          if (!env.DB) return jsonResponse({ success: false, error: 'Database unavailable.' }, 500);
          const c: any = await env.DB.prepare('SELECT * FROM family_cases WHERE id = ?').bind(caseId).first();
          if (!c) return jsonResponse({ success: false, error: 'Case not found.' }, 404);
          const isManager = auth.isAdmin || auth.isSuperAdmin || (!!c.counselor_id && String(auth.id) === String(c.counselor_id));
          if (!isManager) return jsonResponse({ success: false, error: 'Case not found.' }, 404);
          const body: any = await request.json().catch(() => ({}));
          const status = String(body.status || '');
          if (!['open', 'in_progress', 'resolved'].includes(status)) return jsonResponse({ success: false, error: 'Invalid status.' }, 400);
          const nowIso = new Date().toISOString();
          await env.DB.prepare('UPDATE family_cases SET status = ?, updated_at = ? WHERE id = ?').bind(status, nowIso, caseId).run();
          const updated: any = await env.DB.prepare('SELECT * FROM family_cases WHERE id = ?').bind(caseId).first();
          return jsonResponse({ success: true, case: casePublic(updated) });
        }
      }

      // GET /api/family-cases/:id — one case + its shared timeline, parties only.
      {
        const m = url.pathname.match(/^\/api\/family-cases\/([^/]+)\/?$/);
        if (m && request.method === 'GET') {
          const caseId = decodeURIComponent(m[1]);
          const auth = await getAuthIdentity(request, env);
          if (auth.verifyError) return jsonResponse({ success: false, error: 'Verification unavailable. Please try again.' }, 503);
          if (!auth.id) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          if (!env.DB) return jsonResponse({ success: false, error: 'Database unavailable.' }, 500);
          try { await ensureFamilyCasesTables(env.DB); } catch (e) { /* best-effort */ }
          const c = await loadVisibleCase(caseId, auth);
          if (!c) return jsonResponse({ success: false, error: 'Case not found.' }, 404);
          const { results } = await env.DB.prepare('SELECT * FROM family_case_entries WHERE case_id = ? ORDER BY created_at ASC LIMIT 200').bind(caseId).all();
          return jsonResponse({ success: true, case: casePublic(c), entries: results || [], my_role: caseRoleOf(auth, c) });
        }
      }

      // 10. Bunny Stream Video Creation Proxy
      if (url.pathname === '/api/bunny/create-video' || url.pathname === '/api/bunny/create-video/') {
        if (request.method !== 'POST') {
          return jsonResponse({ success: false, error: `Method ${request.method} not allowed` }, 405);
        }

        const body: any = await request.json().catch(() => ({}));
        const videoTitle = body.title || `Orthodox_Video_${Date.now()}`;
        const libraryId = env.BUNNY_LIBRARY_ID || DEFAULT_BUNNY_LIBRARY_ID;
        const apiKey = env.BUNNY_API_KEY || DEFAULT_BUNNY_API_KEY;

        const bunnyRes = await fetch(`https://video.bunnycdn.com/library/${libraryId}/videos`, {
          method: 'POST',
          headers: {
            AccessKey: apiKey,
            'Content-Type': 'application/json',
            accept: 'application/json',
          },
          body: JSON.stringify({ title: videoTitle }),
        });

        if (!bunnyRes.ok) {
          const errText = await bunnyRes.text();
          return jsonResponse(
            { success: false, error: `Bunny Stream API Error: ${bunnyRes.status} ${errText}` },
            bunnyRes.status
          );
        }

        const data: any = await bunnyRes.json();
        const guid = data.guid;
        const embedUrl = `https://iframe.mediadelivery.net/embed/${libraryId}/${guid}?autoplay=false&loop=false&muted=false&preload=true`;

        return jsonResponse({
          success: true,
          guid,
          libraryId,
          embedUrl,
          directUploadUrl: `https://video.bunnycdn.com/library/${libraryId}/videos/${guid}`,
        }, 201);
      }

      // 11. Posts Collection Endpoints (/api/posts)
      if (url.pathname === '/api/posts' || url.pathname === '/api/posts/') {
        if (request.method === 'GET') {
          const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '50', 10), 1), 100);
          const offset = Math.max(parseInt(url.searchParams.get('offset') || '0', 10), 0);
          const authorId = url.searchParams.get('author_id');
          const groupId = url.searchParams.get('group_id');
          const onlyVideos = url.searchParams.get('videos_only') === 'true' || url.searchParams.get('video_only') === 'true';
          const kidsFilter = url.searchParams.get('kids'); // 'only' | 'exclude' | null

          let query = 'SELECT * FROM posts';
          const conditions: string[] = [];
          const params: any[] = [];

          if (authorId) {
            // Match by author id, or by author name as a fallback for
            // legacy posts stored without an author id.
            conditions.push('(author_id = ? OR author_name = ?)');
            params.push(authorId, authorId);
          }
          if (groupId) {
            conditions.push('group_id = ?');
            params.push(groupId);
          }
          if (onlyVideos) {
            conditions.push('video_id IS NOT NULL AND video_id != ""');
          }
          if (kidsFilter === 'only') {
            conditions.push("LOWER(COALESCE(content,'')) LIKE '%#kidsonly%'");
          } else if (kidsFilter === 'exclude') {
            conditions.push("LOWER(COALESCE(content,'')) NOT LIKE '%#kidsonly%'");
          }

          if (conditions.length > 0) {
            query += ' WHERE ' + conditions.join(' AND ');
          }

          query += ' ORDER BY datetime(created_at) DESC, created_at DESC LIMIT ? OFFSET ?';
          params.push(limit, offset);

          let posts: any[] = [];
          if (env.DB) {
            try {
              const stmt = env.DB.prepare(query).bind(...params);
              const { results } = await stmt.all<any>();
              posts = results || [];
            } catch (queryErr) {
              const fallbackStmt = env.DB.prepare('SELECT * FROM posts ORDER BY created_at DESC LIMIT ? OFFSET ?').bind(limit, offset);
              const { results } = await fallbackStmt.all<any>();
              posts = results || [];
            }

            if (posts.length > 0) {
              const auth = await getAuthIdentity(request, env);
              const currentUserId = url.searchParams.get('user_id') || auth.id || '';
              const postIds: string[] = posts.map((p: any) => p.id);

              // Batched enrichment: reactions (one table for every emoji),
              // comment counts, and top reactors. D1 bound-parameter limits
              // mean we chunk post IDs into groups of 50.
              // Fire the reaction summaries without awaiting: they run concurrently
              // with the comment/liker queries below instead of stacking another
              // sequential D1 round-trip onto the feed load.
              const reactionSummariesPromise = getReactionSummaries(env.DB, 'post', postIds, currentUserId);
              const commentsCount = new Map<string, number>();
              const likersMap = new Map<string, any[]>();

              try {
                for (let i = 0; i < postIds.length; i += 50) {
                  const chunk = postIds.slice(i, i + 50);
                  const placeholders = chunk.map(() => '?').join(',');

                  // Comment counts and likers are independent: fetch concurrently.
                  const [commCountRows, likersRows] = await Promise.all([
                    env.DB.prepare(
                      `SELECT post_id, COUNT(*) as cnt FROM post_comments WHERE post_id IN (${placeholders}) GROUP BY post_id`
                    ).bind(...chunk).all<any>(),
                    env.DB.prepare(
                      `SELECT target_id, user_id, user_name, user_avatar, emoji FROM reactions WHERE target_type = 'post' AND target_id IN (${placeholders}) ORDER BY created_at DESC`
                    ).bind(...chunk).all<any>(),
                  ]);
                  for (const r of (commCountRows?.results || [])) commentsCount.set(String(r.post_id), Number(r.cnt));

                  for (const r of (likersRows?.results || [])) {
                    const key = String(r.target_id);
                    const arr = likersMap.get(key) || [];
                    if (arr.length < 15) {
                      arr.push({
                        userId: r.user_id,
                        userName: r.user_name || 'Orthodox Member',
                        // Never ship megabytes of base64 avatars in the feed;
                        // point at the lazy per-profile image URL instead so the
                        // real photo shows.
                        userAvatar: slimReactionAvatar(String(r.user_id), String(r.user_avatar || '')),
                        emoji: String(r.emoji || REACTION_HEART),
                      });
                      likersMap.set(key, arr);
                    }
                  }
                }
              } catch (calcErr) {
                // Fall back smoothly
              }

              // Clergy badge (2026-11-05): attach each author's profile role
              // so the client can show the CLERGY badge next to clergy names.
              const authorRoleMap = new Map<string, string>();
              try {
                const authorIds = [...new Set(posts.map((p: any) => String(p.author_id || '')).filter(Boolean))];
                for (let i = 0; i < authorIds.length; i += 50) {
                  const chunk = authorIds.slice(i, i + 50);
                  const placeholders = chunk.map(() => '?').join(',');
                  const { results } = await env.DB.prepare(`SELECT id, role FROM profiles WHERE id IN (${placeholders})`).bind(...chunk).all<any>();
                  for (const r of (results || [])) authorRoleMap.set(String(r.id), String(r.role || ''));
                }
              } catch (e) { /* badge is best-effort; posts still load */ }

              const reactionSummaries = await reactionSummariesPromise;

              for (const p of posts) {
                const key = String(p.id);
                const rs = reactionSummaries.get(key) || { counts: {}, total: 0, myEmoji: null };
                p.author_role = authorRoleMap.get(String(p.author_id || '')) || null;
                p.is_liked = rs.myEmoji === REACTION_HEART;
                p.my_emoji = rs.myEmoji;
                p.reaction_counts = rs.counts;
                p.likes_count = rs.total > 0 ? rs.total : (Number(p.likes_count) || 0);
                p.comments_count = commentsCount.has(key) ? commentsCount.get(key) : (Number(p.comments_count) || 0);
                p.likers = likersMap.get(key) || [];
                // Slim the JSON: serve inline base64 photos/avatars as separate
                // cacheable image URLs instead of megabytes of data-URIs.
                if (/^data:image\//i.test(String(p.image_url || ''))) {
                  p.image_url = 'https://orthodoxconnect.live/post-image/' + encodeURIComponent(key);
                }
                if (/^data:image\//i.test(String(p.author_avatar || ''))) {
                  p.author_avatar = 'https://orthodoxconnect.live/post-avatar/' + encodeURIComponent(key);
                }
                // Multi-photo: hand the client per-photo URLs (served by
                // /post-image/:id/:index) instead of the raw stored data.
                if (p.images) {
                  try {
                    const arr = JSON.parse(String(p.images));
                    if (Array.isArray(arr) && arr.length > 1) {
                      p.image_urls = arr
                        .map((src: any, i: number) => (/^data:image\//i.test(String(src || '')) ? 'https://orthodoxconnect.live/post-image/' + encodeURIComponent(key) + '/' + i : String(src || '')))
                        .filter((u: string) => !!u);
                    }
                  } catch (e) {}
                  delete p.images;
                }
                // Video posts store no photo; derive the YouTube thumbnail so
                // share cards and other clients reading image_url show the video's photo.
                if (!p.image_url) {
                  const ytThumbId = extractYouTubeId(p.video_id);
                  if (ytThumbId) p.image_url = 'https://i.ytimg.com/vi/' + ytThumbId + '/hqdefault.jpg';
                }
              }
            }
          }

          return jsonResponse({
            success: true,
            posts,
            limit,
            offset,
            count: posts.length,
          });
        }

        if (request.method === 'POST') {
          const body: any = await request.json().catch(() => ({}));

          const id =
            (body.id && String(body.id).trim()) ||
            (typeof crypto !== 'undefined' && crypto.randomUUID
              ? crypto.randomUUID()
              : `post-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`);
          const content = (body.content ?? body.text ?? '').trim();
          const videoIdRaw = body.video_id ?? body.videoId ?? body.video ?? null;
          const videoId = extractBunnyVideoGuid(videoIdRaw) || null;

          const authPost = await getAuthIdentity(request, env);
          if (!authPost.id) {
            return jsonResponse({ success: false, error: 'Authentication required to post.' }, 401);
          }
          const authorId = authPost.id;
          const authorName = body.author_name ?? body.authorName ?? 'Orthodox Parishioner';
          const authorParish = body.author_parish ?? body.authorParish ?? 'Orthodox Church';
          const authorAvatar =
            body.author_avatar ??
            body.authorAvatar ??
            'https://orthodoxconnect.live/launchericon-512x512.png';
          const rawImageUrl = body.image_url ?? body.image ?? null;
          // Multi-photo posts (2026-10-21): image_urls carries up to 10
          // photos. The full set is stored as JSON in posts.images while
          // image_url keeps the first photo for older clients + share cards.
          const galleryInput: any[] = Array.isArray(body.image_urls) ? body.image_urls : (Array.isArray(body.imageUrls) ? body.imageUrls : []);
          const galleryUrls: string[] = galleryInput
            .map((u: any) => String(u || ''))
            .filter((u: string) => u.length > 0 && u.length <= 2000000)
            .slice(0, 10);
          const imagesJson = !videoId && galleryUrls.length > 1 ? JSON.stringify(galleryUrls) : null;
          const imageUrl = videoId ? null : (imagesJson ? galleryUrls[0] : (rawImageUrl || null));
          const groupId = body.group_id ?? body.groupId ?? null;
          const likesCount = Number(body.likes_count ?? body.likesCount ?? 0);
          const commentsCount = Number(body.comments_count ?? body.commentsCount ?? 0);
          const resharesCount = Number(body.reshares_count ?? body.resharesCount ?? 0);
          const createdAt = body.created_at || body.createdAt || new Date().toISOString();

          const newPostRow: D1PostRow = {
            id,
            content,
            video_id: videoId,
            author_id: authorId,
            author_name: authorName,
            author_parish: authorParish,
            author_avatar: authorAvatar,
            image_url: imageUrl,
            images: imagesJson,
            image_urls: imagesJson ? galleryUrls : undefined,
            group_id: groupId,
            likes_count: likesCount,
            comments_count: commentsCount,
            reshares_count: resharesCount,
            created_at: createdAt,
          };

          if (env.DB) {
            const insertSql = `
              INSERT INTO posts (
                id, content, video_id, author_id, author_name, author_parish,
                author_avatar, image_url, images, group_id, likes_count, comments_count,
                reshares_count, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET
                content = excluded.content,
                video_id = excluded.video_id,
                author_name = excluded.author_name,
                author_parish = excluded.author_parish,
                author_avatar = excluded.author_avatar,
                image_url = excluded.image_url,
                images = excluded.images,
                group_id = excluded.group_id,
                likes_count = excluded.likes_count,
                comments_count = excluded.comments_count,
                reshares_count = excluded.reshares_count,
                created_at = excluded.created_at
            `;

            await env.DB.prepare(insertSql)
              .bind(
                id ?? null,
                content ?? '',
                videoId ?? null,
                authorId ?? null,
                authorName ?? 'Orthodox Parishioner',
                authorParish ?? 'Orthodox Church',
                authorAvatar ?? 'https://orthodoxconnect.live/launchericon-512x512.png',
                imageUrl ?? null,
                imagesJson ?? null,
                groupId ?? null,
                likesCount ?? 0,
                commentsCount ?? 0,
                resharesCount ?? 0,
                createdAt ?? new Date().toISOString()
              )
              .run();
          }

          // Translate the new post into the other language in the background
          // and store it, so readers in either language see it instantly.
          try {
            ctx.waitUntil(pretranslatePost(id, content, env));
          } catch (e) {
            /* background translation is best-effort */
          }

          return jsonResponse({
            success: true,
            post: newPostRow,
            id: newPostRow.id,
            video_id: newPostRow.video_id,
          }, 201);
        }
      }

      // 12. Post Likes List (/api/posts/:id/likes)
      if (url.pathname.match(/^\/api\/posts\/[^/]+\/likes\/?$/) && request.method === 'GET') {
        const postId = decodeURIComponent(url.pathname.replace('/api/posts/', '').replace(/\/likes\/?$/, ''));
        let likes: any[] = [];
        if (env.DB) {
          const { results } = await env.DB.prepare('SELECT user_id, user_name, user_avatar, emoji, created_at FROM reactions WHERE target_type = ? AND target_id = ? ORDER BY created_at DESC').bind('post', postId).all();
          likes = (results || []).map((r: any) => ({
            userId: r.user_id,
            userName: r.user_name || 'Orthodox Member',
            userAvatar: slimReactionAvatar(String(r.user_id || ''), String(r.user_avatar || '')),
            emoji: String(r.emoji || REACTION_HEART),
          }));
        }
        return jsonResponse({ success: true, post_id: postId, likes, count: likes.length });
      }

      // 12b. Atomic Per-User Post Like Toggle (/api/posts/:id/like)
      if (url.pathname.match(/^\/api\/posts\/[^/]+\/like\/?$/)) {
        if (request.method !== 'POST') {
          return jsonResponse({ success: false, error: `Method ${request.method} not allowed` }, 405);
        }

        const postId = decodeURIComponent(url.pathname.replace('/api/posts/', '').replace(/\/like\/?$/, ''));
        const body: any = await request.json().catch(() => ({}));
        const auth = await getAuthIdentity(request, env);

        const userId = (auth.id || '').trim();
        if (!userId) {
          return jsonResponse({ success: false, error: 'Authentication required to bless posts' }, 401);
        }

        const actorName = body.author_name || body.userName || body.user_name || auth.email || 'Orthodox Parishioner';
        const actorAvatar = body.author_avatar || body.userAvatar || body.user_avatar || 'https://orthodoxconnect.live/launchericon-512x512.png';

        let isLiked = false;
        let likesCount = 0;
        let likers: any[] = [];
        let myEmoji: string | null = null;
        let reactionCounts: Record<string, number> = {};

        if (env.DB) {
          const existingReaction = await env.DB.prepare('SELECT emoji FROM reactions WHERE target_type = ? AND target_id = ? AND user_id = ?')
            .bind('post', postId, userId)
            .first<any>();

          const postRow = await env.DB.prepare('SELECT author_id, content FROM posts WHERE id = ?').bind(postId).first<D1PostRow>();

          if (existingReaction) {
            // UNLIKE: remove strictly this user's reaction (whatever the emoji)
            await env.DB.prepare('DELETE FROM reactions WHERE target_type = ? AND target_id = ? AND user_id = ?').bind('post', postId, userId).run();
            isLiked = false;
          } else {
            // LIKE (bless): single heart reaction
            await env.DB.prepare("INSERT OR REPLACE INTO reactions (target_type, target_id, user_id, user_name, user_avatar, emoji, created_at) VALUES (?, ?, ?, ?, ?, ?, datetime('now'))")
              .bind('post', postId, userId, actorName, actorAvatar, REACTION_HEART)
              .run();
            isLiked = true;
            myEmoji = REACTION_HEART;

            if (postRow && postRow.author_id && postRow.author_id !== userId) {
              const notifId = `notif-like-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
              await env.DB.prepare(
                'INSERT INTO notifications (id, recipient_id, actor_id, actor_name, actor_avatar, type, title, body, post_id, link, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
              ).bind(notifId, postRow.author_id, userId, actorName, actorAvatar, 'like', `${actorName} blessed your reflection`, (postRow.content || '').slice(0, 80), postId, 'feed', 0, new Date().toISOString()).run();
            }
          }

          // Strict source of truth: count current reaction rows for this post
          const summary = await getReactionSummaries(env.DB, 'post', [postId], userId);
          const s = summary.get(postId) || { counts: {}, total: 0, myEmoji: null };
          likesCount = s.total;
          reactionCounts = s.counts;
          myEmoji = s.myEmoji;

          await env.DB.prepare('UPDATE posts SET likes_count = ? WHERE id = ?').bind(likesCount, postId).run();

          const likersResult = await env.DB.prepare('SELECT user_id, user_name, user_avatar, emoji FROM reactions WHERE target_type = ? AND target_id = ? ORDER BY created_at DESC LIMIT 15').bind('post', postId).all<any>();
          likers = (likersResult?.results || []).map((r: any) => ({
            userId: r.user_id,
            userName: r.user_name || 'Orthodox Member',
            userAvatar: slimReactionAvatar(String(r.user_id || ''), String(r.user_avatar || '')),
            emoji: String(r.emoji || REACTION_HEART),
          }));
        }

        return jsonResponse({
          success: true,
          post_id: postId,
          is_liked: isLiked,
          liked: isLiked,
          likes_count: likesCount,
          likers,
          my_emoji: myEmoji,
          reaction_counts: reactionCounts,
        });
      }

      // 12c. Unified reactions: set / remove / list reactors (/api/reactions)
      // One reaction per user per item; setting another emoji switches it.
      if (url.pathname === '/api/reactions' || url.pathname === '/api/reactions/') {
        if (request.method === 'GET') {
          const targetType = String(url.searchParams.get('target_type') || '');
          const targetId = String(url.searchParams.get('target_id') || '');
          if (!['post', 'book', 'story', 'comment'].includes(targetType) || !targetId || !env.DB) {
            return jsonResponse({ success: false, error: 'target_type and target_id are required' }, 400);
          }
          const { results } = await env.DB.prepare(
            'SELECT user_id, user_name, user_avatar, emoji FROM reactions WHERE target_type = ? AND target_id = ? ORDER BY created_at DESC LIMIT 50'
          ).bind(targetType, targetId).all<any>();
          const reactors = (results || []).map((r: any) => ({
            userId: r.user_id,
            userName: r.user_name || 'Orthodox Member',
            userAvatar: slimReactionAvatar(String(r.user_id || ''), String(r.user_avatar || '')),
            emoji: String(r.emoji || REACTION_HEART),
          }));
          // Counts must reflect ALL reactions, not just the first 50 reactors.
          const counts: Record<string, number> = {};
          let total = 0;
          try {
            const { results: grouped } = await env.DB.prepare(
              'SELECT emoji, COUNT(*) as n FROM reactions WHERE target_type = ? AND target_id = ? GROUP BY emoji'
            ).bind(targetType, targetId).all<any>();
            for (const g of grouped || []) {
              const e = String(g.emoji || REACTION_HEART);
              const n = Number(g.n || 0);
              counts[e] = n;
              total += n;
            }
          } catch (e) { /* fall back to the 50-row counts */ }
          if (total === 0) {
            for (const r of reactors) counts[r.emoji] = (counts[r.emoji] || 0) + 1;
            total = reactors.length;
          }
          return jsonResponse({ success: true, target_type: targetType, target_id: targetId, reactors, counts, total });
        }

        const body: any = await request.json().catch(() => ({}));
        const authReact = await getAuthIdentity(request, env);
        const reactUserId = (authReact.id || '').trim();
        if (!reactUserId) {
          return jsonResponse({ success: false, error: 'Authentication required to react' }, 401);
        }
        const targetType = String(body.target_type || body.targetType || '');
        const targetId = String(body.target_id || body.targetId || '');
        if (!['post', 'book', 'story', 'comment'].includes(targetType) || !targetId || !env.DB) {
          return jsonResponse({ success: false, error: 'target_type and target_id are required' }, 400);
        }
        const actorName = body.author_name || body.userName || body.user_name || authReact.email || 'Orthodox Parishioner';
        const actorAvatar = body.author_avatar || body.userAvatar || body.user_avatar || 'https://orthodoxconnect.live/launchericon-512x512.png';

        if (request.method === 'DELETE') {
          await env.DB.prepare('DELETE FROM reactions WHERE target_type = ? AND target_id = ? AND user_id = ?')
            .bind(targetType, targetId, reactUserId).run();
          const summary = await getReactionSummaries(env.DB, targetType, [targetId], reactUserId);
          const s = summary.get(targetId) || { counts: {}, total: 0, myEmoji: null };
          return jsonResponse({ success: true, counts: s.counts, total: s.total, my_emoji: s.myEmoji });
        }

        if (request.method === 'POST') {
          let emoji = String(body.emoji || REACTION_HEART);
          if (!isReactionEmoji(emoji)) emoji = REACTION_HEART;
          const prev = await env.DB.prepare('SELECT emoji FROM reactions WHERE target_type = ? AND target_id = ? AND user_id = ?')
            .bind(targetType, targetId, reactUserId).first<any>();
          await env.DB.prepare(
            "INSERT OR REPLACE INTO reactions (target_type, target_id, user_id, user_name, user_avatar, emoji, created_at) VALUES (?, ?, ?, ?, ?, ?, datetime('now'))"
          ).bind(targetType, targetId, reactUserId, actorName, actorAvatar, emoji).run();

          // Notify on a NEW post reaction (emoji switches stay quiet; never self-notify).
          if (targetType === 'post' && !prev) {
            try {
              const postRow = await env.DB.prepare('SELECT author_id, content FROM posts WHERE id = ?').bind(targetId).first<any>();
              if (postRow && postRow.author_id && String(postRow.author_id) !== reactUserId) {
                const notifId = `notif-react-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
                const isBless = emoji === REACTION_HEART;
                const ntype = isBless ? 'like' : 'reaction';
                const ntitle = isBless ? `${actorName} blessed your reflection` : `${actorName} reacted ${emoji} to your post`;
                await env.DB.prepare(
                  'INSERT INTO notifications (id, recipient_id, actor_id, actor_name, actor_avatar, type, title, body, post_id, link, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
                ).bind(notifId, postRow.author_id, reactUserId, actorName, actorAvatar, ntype, ntitle, (postRow.content || '').slice(0, 80), targetId, 'feed', 0, new Date().toISOString()).run();
              }
            } catch (e) { /* notifications are best-effort */ }
          }

          const summary = await getReactionSummaries(env.DB, targetType, [targetId], reactUserId);
          const s = summary.get(targetId) || { counts: {}, total: 0, myEmoji: null };
          return jsonResponse({ success: true, counts: s.counts, total: s.total, my_emoji: s.myEmoji || emoji });
        }

        return jsonResponse({ success: false, error: 'Method not allowed' }, 405);
      }

      // 13. Delete Single Comment (/api/posts/:id/comments/:commentId or /api/comments/:commentId)
      if (
        (url.pathname.match(/^\/api\/posts\/[^/]+\/comments\/[^/]+\/?$/) || url.pathname.match(/^\/api\/comments\/[^/]+\/?$/)) &&
        request.method === 'DELETE'
      ) {
        const parts = url.pathname.split('/').filter(Boolean);
        const commentId = decodeURIComponent(parts[parts.length - 1]);
        const postId = parts.length >= 4 && parts[1] === 'posts' ? decodeURIComponent(parts[2]) : null;
        const auth = await getAuthIdentity(request, env);

        if (env.DB) {
          const comm = await env.DB.prepare('SELECT * FROM post_comments WHERE id = ?').bind(commentId).first<any>();
          if (comm) {
            const isCommentAuthor = Boolean(auth.id && comm.user_id && auth.id === comm.user_id);
            const targetPostId = postId || comm.post_id;
            const post = await env.DB.prepare('SELECT author_id FROM posts WHERE id = ?').bind(targetPostId).first<any>();
            const isPostAuthor = Boolean(auth.id && post && post.author_id && auth.id === post.author_id);

            if (auth.isAdmin || isCommentAuthor || isPostAuthor) {
              await env.DB.prepare("DELETE FROM reactions WHERE target_type = 'comment' AND target_id = ?").bind(commentId).run();
              await env.DB.prepare('DELETE FROM post_comments WHERE id = ?').bind(commentId).run();
              const commCountRow = await env.DB.prepare('SELECT COUNT(*) as count FROM post_comments WHERE post_id = ?').bind(targetPostId).first<{ count: number }>();
              const newCommCount = commCountRow ? Number(commCountRow.count) : 0;
              await env.DB.prepare('UPDATE posts SET comments_count = ? WHERE id = ?').bind(newCommCount, targetPostId).run();
              return jsonResponse({ success: true, deleted: commentId, comments_count: newCommCount });
            }
            return jsonResponse({ success: false, error: 'Forbidden: You do not have permission to delete this comment.' }, 403);
          }
        }
        return jsonResponse({ success: false, error: 'Comment not found' }, 404);
      }

      // 14. Post Comments List & Create (/api/posts/:id/comments)
      if (url.pathname.match(/^\/api\/posts\/[^/]+\/comments\/?$/)) {
        const postId = decodeURIComponent(url.pathname.replace('/api/posts/', '').replace(/\/comments\/?$/, ''));

        if (request.method === 'GET') {
          let comments: any[] = [];
          if (env.DB) {
            const stmt = env.DB.prepare('SELECT * FROM post_comments WHERE post_id = ? ORDER BY created_at ASC').bind(postId);
            const { results } = await stmt.all();
            comments = results || [];
            // Attach reaction summaries (batched; viewer's own emoji included).
            try {
              const authC = await getAuthIdentity(request, env).catch(() => ({ id: '' }));
              const summaries = await getReactionSummaries(env.DB, 'comment', comments.map((c: any) => String(c.id)), (authC as any).id || '');
              comments = comments.map((c: any) => {
                const s = summaries.get(String(c.id)) || { counts: {}, total: 0, myEmoji: null };
                return { ...c, reaction_counts: s.counts, reactions_count: s.total, my_emoji: s.myEmoji };
              });
            } catch (e) { /* comments still load without reaction data */ }
            // Clergy badge (2026-11-05): attach each commenter's profile role.
            try {
              const commenterIds = [...new Set(comments.map((c: any) => String(c.user_id || '')).filter(Boolean))];
              const roleMap = new Map<string, string>();
              for (let i = 0; i < commenterIds.length; i += 50) {
                const chunk = commenterIds.slice(i, i + 50);
                const placeholders = chunk.map(() => '?').join(',');
                const { results } = await env.DB.prepare(`SELECT id, role FROM profiles WHERE id IN (${placeholders})`).bind(...chunk).all<any>();
                for (const r of (results || [])) roleMap.set(String(r.id), String(r.role || ''));
              }
              comments = comments.map((c: any) => ({ ...c, author_role: roleMap.get(String(c.user_id || '')) || null }));
            } catch (e) { /* badge is best-effort */ }
          }
          return jsonResponse({ success: true, post_id: postId, comments, count: comments.length });
        }

        if (request.method === 'POST') {
          const body: any = await request.json().catch(() => ({}));
          const id = body.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `comm-${Date.now()}`);
          const content = (body.content || body.text || '').trim();
          const auth = await getAuthIdentity(request, env);
          if (!auth.id) {
            return jsonResponse({ success: false, error: 'Authentication required to comment.' }, 401);
          }
          const userId = auth.id;
          const authorName = body.author_name || body.authorName || auth.email || 'Orthodox Parishioner';
          const authorAvatar = body.author_avatar || body.authorAvatar || 'https://orthodoxconnect.live/launchericon-512x512.png';
          const createdAt = body.created_at || new Date().toISOString();

          if (!content) {
            return jsonResponse({ success: false, error: 'Comment content cannot be empty' }, 400);
          }

          let newCommentCount = 1;
          let validMentions: { id: string; name: string }[] = [];
          if (env.DB) {
            // @mentions: the client sends [{id, name}] picked from the member
            // list; every id is validated against profiles here.
            if (Array.isArray(body.mentions) && body.mentions.length > 0) {
              try {
                const seen = new Set<string>();
                for (const m of body.mentions.slice(0, 10)) {
                  const mid = String((m && (m.id || m.user_id || m.userId)) || '').trim();
                  if (!mid || mid === userId || seen.has(mid)) continue;
                  seen.add(mid);
                  const mp = await env.DB.prepare('SELECT id, full_name FROM profiles WHERE id = ?').bind(mid).first<any>();
                  if (mp && mp.id) validMentions.push({ id: String(mp.id), name: String(mp.full_name || 'Orthodox Parishioner') });
                }
              } catch (e) { /* mentions are best-effort; the comment still saves */ }
            }
            const mentionJson = JSON.stringify(validMentions);

            try {
              await env.DB.prepare(
                'INSERT INTO post_comments (id, post_id, user_id, author_name, author_avatar, content, mentions, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
              ).bind(id, postId, userId, authorName, authorAvatar, content, mentionJson, createdAt).run();
            } catch (e) {
              // Older database where the mentions migration has not run yet.
              await env.DB.prepare(
                'INSERT INTO post_comments (id, post_id, user_id, author_name, author_avatar, content, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
              ).bind(id, postId, userId, authorName, authorAvatar, content, createdAt).run();
            }

            const commCountRow = await env.DB.prepare('SELECT COUNT(*) as count FROM post_comments WHERE post_id = ?').bind(postId).first<{ count: number }>();
            newCommentCount = commCountRow ? Number(commCountRow.count) : 1;
            await env.DB.prepare('UPDATE posts SET comments_count = ? WHERE id = ?').bind(newCommentCount, postId).run();

            const post = await env.DB.prepare('SELECT author_id, content FROM posts WHERE id = ?').bind(postId).first<D1PostRow>();
            const postAuthorId = post && post.author_id ? String(post.author_id) : '';
            if (post && postAuthorId && postAuthorId !== userId) {
              const notifId = `notif-comm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
              await env.DB.prepare(
                'INSERT INTO notifications (id, recipient_id, actor_id, actor_name, actor_avatar, type, title, body, post_id, link, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
              ).bind(notifId, postAuthorId, userId, authorName, authorAvatar, 'comment', `${authorName} commented on your reflection`, content.slice(0, 80), postId, 'feed', 0, createdAt).run();
            }

            // Notify every mentioned member (in-app + phone-top push). The post
            // author is skipped here — they already got the 'comment' notification.
            for (const m of validMentions) {
              if (!m.id || m.id === postAuthorId) continue;
              const mentionNotifId = `notif-cmention-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
              const mentionTitle = `${authorName} mentioned you in a comment`;
              try {
                await env.DB.prepare(
                  'INSERT INTO notifications (id, recipient_id, actor_id, actor_name, actor_avatar, type, title, body, post_id, link, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
                ).bind(mentionNotifId, m.id, userId, authorName, authorAvatar, 'comment_mention', mentionTitle, content.slice(0, 80), postId, 'feed', 0, createdAt).run();
              } catch (e) { /* notification insert is best-effort */ }
              try {
                const { results } = await env.DB.prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?').bind(m.id).all();
                const subs = results || [];
                if (subs.length > 0) {
                  const pushPayload = {
                    type: 'comment_mention',
                    title: mentionTitle,
                    body: content.slice(0, 120) || mentionTitle,
                    icon: authorAvatar || 'https://orthodoxconnect.live/launchericon-512x512.png',
                    data: { url: '/', notifType: 'comment_mention', link: 'feed', notifId: mentionNotifId, postId },
                  };
                  for (const s of subs as any[]) {
                    if (s && s.endpoint && s.p256dh && s.auth) {
                      try { await sendWebPush(env, { endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth }, pushPayload); } catch (e) { /* one bad subscription never blocks the rest */ }
                    }
                  }
                }
              } catch (e) { /* push is best-effort */ }
            }
          }

          let commenterRole: string | null = null;
          try {
            if (env.DB) {
              const rrow = await env.DB.prepare('SELECT role FROM profiles WHERE id = ?').bind(userId).first<any>();
              commenterRole = rrow ? String(rrow.role || '') : null;
            }
          } catch (e) { /* badge is best-effort */ }
          return jsonResponse({
            success: true,
            comment: { id, post_id: postId, user_id: userId, author_name: authorName, author_avatar: authorAvatar, author_role: commenterRole, content, mentions: validMentions, created_at: createdAt },
            comments_count: newCommentCount,
          }, 201);
        }
      }

      // 15. Single Post Delete/Get (/api/posts/:id)
      if (url.pathname.startsWith('/api/posts/')) {
        const postId = decodeURIComponent(url.pathname.replace('/api/posts/', '').trim());
        if (request.method === 'GET') {
          let post: D1PostRow | null = null;
          if (env.DB) {
            post = await env.DB.prepare('SELECT * FROM posts WHERE id = ?').bind(postId).first<D1PostRow>();
          }
          if (!post) return jsonResponse({ success: false, error: 'Post not found' }, 404);
          // Clergy badge (2026-11-05)
          try {
            if (env.DB && (post as any).author_id) {
              const prow = await env.DB.prepare('SELECT role FROM profiles WHERE id = ?').bind(String((post as any).author_id)).first<any>();
              (post as any).author_role = prow ? String(prow.role || '') : null;
            }
          } catch (e) { /* badge is best-effort */ }
          if (/^data:image\//i.test(String((post as any).image_url || ''))) {
            (post as any).image_url = 'https://orthodoxconnect.live/post-image/' + encodeURIComponent(String((post as any).id));
          }
          if (/^data:image\//i.test(String((post as any).author_avatar || ''))) {
            (post as any).author_avatar = 'https://orthodoxconnect.live/post-avatar/' + encodeURIComponent(String((post as any).id));
          }
          if ((post as any).images) {
            try {
              const arr = JSON.parse(String((post as any).images));
              if (Array.isArray(arr) && arr.length > 1) {
                (post as any).image_urls = arr
                  .map((src: any, i: number) => (/^data:image\//i.test(String(src || '')) ? 'https://orthodoxconnect.live/post-image/' + encodeURIComponent(String((post as any).id)) + '/' + i : String(src || '')))
                  .filter((u: string) => !!u);
              }
            } catch (e) {}
            delete (post as any).images;
          }
          // Video posts store no photo; derive the YouTube thumbnail so
          // share cards and other clients reading image_url show the video's photo.
          if (!(post as any).image_url) {
            const ytThumbId = extractYouTubeId((post as any).video_id);
            if (ytThumbId) (post as any).image_url = 'https://i.ytimg.com/vi/' + ytThumbId + '/hqdefault.jpg';
          }
          return jsonResponse({ success: true, post });
        }

        if (request.method === 'DELETE') {
          const auth = await getAuthIdentity(request, env);
          let post: D1PostRow | null = null;
          if (env.DB) {
            post = await env.DB.prepare('SELECT * FROM posts WHERE id = ?').bind(postId).first<D1PostRow>();
          }
          const isAuthor = Boolean(post && auth.id && post.author_id && auth.id === post.author_id);
          const isAllowed = auth.isAdmin || isAuthor;

          if (post && !isAllowed) {
            return jsonResponse({ success: false, error: 'Forbidden: You do not have permission to delete this post.' }, 403);
          }

          if (env.DB) {
            await env.DB.prepare('DELETE FROM posts WHERE id = ?').bind(postId).run();
            await env.DB.prepare('DELETE FROM post_likes WHERE post_id = ?').bind(postId).run();
            await env.DB.prepare("DELETE FROM reactions WHERE target_type = 'post' AND target_id = ?").bind(postId).run();
            await env.DB.prepare("DELETE FROM reactions WHERE target_type = 'comment' AND target_id IN (SELECT id FROM post_comments WHERE post_id = ?)").bind(postId).run();
            await env.DB.prepare('DELETE FROM post_comments WHERE post_id = ?').bind(postId).run();
          }
          return jsonResponse({ success: true, id: postId, message: 'Post deleted successfully.' });
        }

        if (request.method === 'PUT') {
          const auth = await getAuthIdentity(request, env);
          let post: D1PostRow | null = null;
          if (env.DB) {
            post = await env.DB.prepare('SELECT * FROM posts WHERE id = ?').bind(postId).first<D1PostRow>();
          }
          if (!post) return jsonResponse({ success: false, error: 'Post not found' }, 404);
          const isAuthor = Boolean(post && auth.id && post.author_id && auth.id === post.author_id);
          const isAllowed = auth.isAdmin || isAuthor;
          if (!isAllowed) {
            return jsonResponse({ success: false, error: 'Forbidden: You do not have permission to edit this post.' }, 403);
          }
          let body: any = {};
          try { body = await request.json(); } catch { body = {}; }
          const content = String(body.content ?? '').trim();
          if (!content) return jsonResponse({ success: false, error: 'Content is required.' }, 400);
          if (env.DB) {
            await env.DB.prepare('UPDATE posts SET content = ? WHERE id = ?').bind(content, postId).run();
          }
          return jsonResponse({ success: true, id: postId });
        }
      }

      // 16. Books & Library Endpoints (/api/books and /api/books/:id)
      if (url.pathname === '/api/books' || url.pathname === '/api/books/') {
        if (env.DB) {
          // Self-healing: make sure the book engagement tables exist. (The
          // giant ensureD1Tables batch can throw before later migrations run.)
          try {
            await env.DB.exec(`CREATE TABLE IF NOT EXISTS book_likes ( book_id TEXT NOT NULL, user_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (book_id, user_id))`);
            await env.DB.exec(`CREATE TABLE IF NOT EXISTS book_comments ( id TEXT PRIMARY KEY, book_id TEXT NOT NULL, user_id TEXT NOT NULL, author_name TEXT, author_avatar TEXT, content TEXT NOT NULL, created_at TEXT NOT NULL)`);
          } catch (e) { /* tables already exist */ }
        }
        if (request.method === 'GET') {
          const category = url.searchParams.get('category');
          const q = (url.searchParams.get('q') || '').trim();

          let books: any[] = [];
          if (env.DB) {
            const params: any[] = [];
            let where = 'WHERE 1=1';
            if (category && category !== 'all') {
              where += ' AND b.category = ?';
              params.push(category);
            }
            if (q) {
              where += ' AND (b.title_ar LIKE ? OR b.title_en LIKE ? OR b.author_ar LIKE ? OR b.author_en LIKE ?)';
              const pattern = `%${q}%`;
              params.push(pattern, pattern, pattern, pattern);
            }
            const order = ' ORDER BY datetime(b.created_at) DESC, b.created_at DESC';

            // Prefer the counts query; fall back to the plain query if the
            // engagement tables do not exist yet (never break the library).
            try {
              const query = `SELECT b.*,
                (SELECT COUNT(*) FROM reactions WHERE target_type = 'book' AND target_id = b.id) AS likes_count,
                (SELECT COUNT(*) FROM book_comments WHERE book_id = b.id) AS comments_count
                FROM books b ${where}${order}`;
              const { results } = await env.DB.prepare(query).bind(...params).all<any>();
              books = results || [];
            } catch (countsErr) {
              const plainWhere = where.replace(/b\./g, '');
              const plainOrder = order.replace(/b\./g, '');
              const query = `SELECT * FROM books ${plainWhere}${plainOrder}`;
              const { results } = await env.DB.prepare(query).bind(...params).all<any>();
              books = (results || []).map((b: any) => ({ ...b, likes_count: 0, comments_count: 0 }));
            }

            // Mark which books the current user reacted to (optional auth — endpoint stays public).
            try {
              const authBooks = await getAuthIdentity(request, env);
              if (authBooks.id && books.length) {
                const summaries = await getReactionSummaries(env.DB, 'book', books.map((b: any) => String(b.id)), authBooks.id);
                books = books.map((b: any) => {
                  const s = summaries.get(String(b.id)) || { counts: {}, total: 0, myEmoji: null };
                  return { ...b, liked_by_me: s.myEmoji === REACTION_HEART, my_emoji: s.myEmoji, reaction_counts: s.counts };
                });
              }
            } catch (e) { /* public read still works */ }
          }

          return jsonResponse(books);
        }

        if (request.method === 'POST') {
          const body: any = await request.json().catch(() => ({}));
          // Record which account added the book (for the "Added by" line).
          let addedByUserId: string | null = null;
          let addedByName: string | null = null;
          try {
            const bookAuth = await getAuthIdentity(request, env);
            if (bookAuth && bookAuth.id) {
              addedByUserId = bookAuth.id;
              const bp = await env.DB.prepare('SELECT full_name FROM profiles WHERE id = ?').bind(bookAuth.id).first<{ full_name: string | null }>();
              addedByName = (bp && bp.full_name) || bookAuth.email || null;
            }
          } catch (e) { /* anonymous add — leave blank */ }
          const id = body.id || `book-${Date.now()}`;
          const titleAr = (body.title_ar || '').trim();
          const titleEn = (body.title_en || '').trim() || null;
          const authorAr = (body.author_ar || '').trim();
          const authorEn = (body.author_en || '').trim() || null;
          const category = body.category || 'patristics';
          const coverImageUrl = body.cover_image_url || null;
          const fileUrl = (body.file_url || '').trim();
          const description = (body.description || '').trim() || null;
          const createdAt = new Date().toISOString();

          if (!titleAr || !authorAr || !fileUrl) {
            return jsonResponse({ success: false, error: 'Title (Arabic), Author (Arabic), and File/Link are required.' }, 400);
          }

          if (env.DB) {
            await env.DB.prepare(`
              INSERT INTO books (id, title_ar, title_en, author_ar, author_en, category, cover_image_url, file_url, description, created_at, added_by_user_id, added_by_name)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).bind(id, titleAr, titleEn, authorAr, authorEn, category, coverImageUrl, fileUrl, description, createdAt, addedByUserId, addedByName).run();
          }

          return jsonResponse({
            success: true,
            book: { id, title_ar: titleAr, title_en: titleEn, author_ar: authorAr, author_en: authorEn, category, cover_image_url: coverImageUrl, file_url: fileUrl, description, created_at: createdAt },
          }, 201);
        }
      }

      // 16a0. Radio — liturgy / hymns / songs station (YouTube playlist + live mode).
      // Import all videos from a YouTube channel as sermons (like V-Kid's
      // one-tap channel import). POST { channel_url, speaker?, topic? }.
      if ((url.pathname === '/api/sermons/import' || url.pathname === '/api/sermons/import/') && request.method === 'POST') {
        if (env.DB) { await ensureSermonsTable(env.DB); }
        const body: any = await request.json().catch(() => ({}));
        const channelUrl = (body.channel_url || '').trim();
        const speakerOverride = (body.speaker || '').trim();
        const topicDefault = (body.topic || '').trim();
        if (!channelUrl) return jsonResponse({ success: false, error: 'Channel URL is required.' }, 400);
        try {
          // 1. Resolve the channel URL to a channel ID + title.
          const pageRes = await fetch(channelUrl, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36', 'Accept-Language': 'en-US,en;q=0.9', Cookie: 'CONSENT=YES+1' },
            signal: AbortSignal.timeout(15000),
          });
          if (!pageRes.ok) throw new Error('Could not open channel page');
          const html = await pageRes.text();
          let channelId: string | null = null;
          const rssM = /href="(https:\/\/www\.youtube\.com\/feeds\/videos\.xml\?channel_id=([a-zA-Z0-9_-]+))"/.exec(html);
          if (rssM) channelId = rssM[2];
          if (!channelId) {
            const idM = /"channelId":"([a-zA-Z0-9_-]+)"/.exec(html);
            if (idM) channelId = idM[1];
          }
          if (!channelId) {
            const urlM = /youtube\.com\/(channel|@)\/([a-zA-Z0-9_.-]+)/.exec(channelUrl);
            if (urlM && urlM[1] === 'channel') channelId = urlM[2];
          }
          if (!channelId) throw new Error('Could not find channel ID');
          let channelTitle = '';
          const titleM = /<title>([^<]+)<\/title>/.exec(html);
          if (titleM) channelTitle = titleM[1].replace(/ - YouTube$/, '').trim();
          const speaker = speakerOverride || channelTitle;
          // 2. Fetch the channel's RSS feed (latest videos).
          const rssRes = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`, {
            headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15000),
          });
          if (!rssRes.ok) throw new Error('Could not read channel feed');
          const xml = await rssRes.text();
          const entries: Array<{ id: string; title: string; published: string }> = [];
          const entryRe = /<entry>([\s\S]*?)<\/entry>/g;
          let em: RegExpExecArray | null;
          while ((em = entryRe.exec(xml)) !== null) {
            const block = em[1];
            const idM2 = /<yt:videoId>([^<]+)<\/yt:videoId>/.exec(block);
            const tM = /<title>([^<]*)<\/title>/.exec(block);
            const pM = /<published>([^<]*)<\/published>/.exec(block);
            if (idM2) entries.push({ id: idM2[1], title: tM ? tM[1] : '', published: pM ? pM[1] : '' });
          }
          // 3. Insert new ones (skip videos already imported).
          let addedByUserId: string | null = null;
          let addedByName: string | null = null;
          try {
            const iAuth = await getAuthIdentity(request, env);
            if (iAuth && iAuth.id) {
              addedByUserId = iAuth.id;
              const ip = await env.DB.prepare('SELECT full_name FROM profiles WHERE id = ?').bind(iAuth.id).first<{ full_name: string | null }>();
              addedByName = (ip && ip.full_name) || iAuth.email || null;
            }
          } catch (e) {}
          let imported = 0; let skipped = 0;
          for (const e of entries) {
            const mediaUrl = `https://www.youtube.com/watch?v=${e.id}`;
            const existing = await env.DB.prepare(`SELECT id FROM sermons WHERE media_url = ? LIMIT 1`).bind(mediaUrl).first();
            if (existing) { skipped++; continue; }
            const sid = `sermon-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
            await env.DB.prepare(
              `INSERT INTO sermons (id, title, speaker, topic, description, media_url, media_type, thumbnail_url, duration, added_by_user_id, added_by_name, created_at) VALUES (?, ?, ?, ?, ?, ?, 'youtube', ?, '', ?, ?, ?)`
            ).bind(sid, e.title || 'Untitled', speaker, topicDefault, null, mediaUrl, `https://img.youtube.com/vi/${e.id}/hqdefault.jpg`, addedByUserId, addedByName, new Date().toISOString()).run();
            imported++;
          }
          return jsonResponse({ success: true, imported, skipped, speaker, channel_id: channelId });
        } catch (err: any) {
          return jsonResponse({ success: false, error: err?.message || 'Import failed' }, 400);
        }
      }
      // Delete sermons — ADMIN ONLY. DELETE /api/sermons/<id> removes one;
      // DELETE /api/sermons?speaker=<name> removes a whole channel/speaker.
      if (request.method === 'DELETE' && (url.pathname === '/api/sermons' || url.pathname === '/api/sermons/' || url.pathname.startsWith('/api/sermons/'))) {
        if (env.DB) { await ensureSermonsTable(env.DB); }
        const dAuth = await getAuthIdentity(request, env);
        if (!dAuth || !dAuth.isAdmin) {
          return jsonResponse({ success: false, error: 'Admin only.' }, 403);
        }
        const speakerParam = (url.searchParams.get('speaker') || '').trim();
        if (speakerParam && (url.pathname === '/api/sermons' || url.pathname === '/api/sermons/')) {
          const del = await env.DB.prepare(`DELETE FROM sermons WHERE speaker = ?`).bind(speakerParam).run();
          return jsonResponse({ success: true, deleted: del.meta?.changes || 0, speaker: speakerParam });
        }
        const parts = url.pathname.split('/').filter(Boolean);
        const sermonId = parts.length >= 3 ? decodeURIComponent(parts[2]) : '';
        if (!sermonId || sermonId === 'import') {
          return jsonResponse({ success: false, error: 'Sermon id or speaker is required.' }, 400);
        }
        await env.DB.prepare(`DELETE FROM sermons WHERE id = ?`).bind(sermonId).run();
        return jsonResponse({ success: true, id: sermonId });
      }
      // Sermons library — organized sermon archive (YouTube links + uploads),
      // browsable by speaker and topic. GET is public; POST records the adder.
      if (url.pathname === '/api/sermons' || url.pathname === '/api/sermons/') {
        if (env.DB) { await ensureSermonsTable(env.DB); }
        if (request.method === 'GET' && url.searchParams.get('facets') === '1') {
          const speakers = await env.DB.prepare(`SELECT DISTINCT speaker FROM sermons WHERE speaker != '' ORDER BY speaker`).all();
          const topics = await env.DB.prepare(`SELECT DISTINCT topic FROM sermons WHERE topic != '' ORDER BY topic`).all();
          return jsonResponse({
            speakers: ((speakers.results || []) as any[]).map((r: any) => r.speaker),
            topics: ((topics.results || []) as any[]).map((r: any) => r.topic),
          });
        }
        if (request.method === 'GET') {
          const speaker = (url.searchParams.get('speaker') || '').trim();
          const topic = (url.searchParams.get('topic') || '').trim();
          const q = (url.searchParams.get('q') || '').trim();
          let sql = `SELECT * FROM sermons`;
          const conds: string[] = [];
          const params: string[] = [];
          if (speaker) { conds.push(`speaker = ?`); params.push(speaker); }
          if (topic) { conds.push(`topic = ?`); params.push(topic); }
          if (q) { conds.push(`(title LIKE ? OR speaker LIKE ? OR topic LIKE ? OR description LIKE ?)`); const like = `%${q}%`; params.push(like, like, like, like); }
          if (conds.length) sql += ` WHERE ` + conds.join(' AND ');
          sql += ` ORDER BY created_at DESC LIMIT 500`;
          const { results } = await env.DB.prepare(sql).bind(...params).all();
          return jsonResponse(results || []);
        }
        if (request.method === 'POST') {
          const body: any = await request.json().catch(() => ({}));
          const id = body.id || `sermon-${Date.now()}`;
          const title = (body.title || '').trim();
          const speaker = (body.speaker || '').trim();
          const topic = (body.topic || '').trim();
          const description = (body.description || '').trim() || null;
          const mediaUrl = (body.media_url || '').trim();
          let mediaType = (body.media_type || 'youtube').trim();
          if (!['youtube', 'audio', 'video'].includes(mediaType)) mediaType = 'youtube';
          const thumbnailUrl = (body.thumbnail_url || '').trim() || null;
          const duration = (body.duration || '').trim() || null;
          if (!title || !mediaUrl) {
            return jsonResponse({ success: false, error: 'Title and media URL are required.' }, 400);
          }
          let addedByUserId: string | null = null;
          let addedByName: string | null = null;
          try {
            const sAuth = await getAuthIdentity(request, env);
            if (sAuth && sAuth.id) {
              addedByUserId = sAuth.id;
              const sp = await env.DB.prepare('SELECT full_name FROM profiles WHERE id = ?').bind(sAuth.id).first<{ full_name: string | null }>();
              addedByName = (sp && sp.full_name) || sAuth.email || null;
            }
          } catch (e) { /* anonymous add — leave blank */ }
          const createdAt = new Date().toISOString();
          await env.DB.prepare(
            `INSERT INTO sermons (id, title, speaker, topic, description, media_url, media_type, thumbnail_url, duration, added_by_user_id, added_by_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(id, title, speaker, topic, description, mediaUrl, mediaType, thumbnailUrl, duration, addedByUserId, addedByName, createdAt).run();
          return jsonResponse({ success: true, sermon: { id, title, speaker, topic, description, media_url: mediaUrl, media_type: mediaType, thumbnail_url: thumbnailUrl, duration, added_by_name: addedByName, created_at: createdAt } });
        }
      }
      // GET is public; POST/DELETE need an admin. Tables are created
      // self-healing right here (never depend on the giant ensureD1Tables batch).
      if (url.pathname === '/api/radio' || url.pathname === '/api/radio/') {
        if (env.DB) {
          try {
            await env.DB.exec(`CREATE TABLE IF NOT EXISTS radio_tracks ( id TEXT PRIMARY KEY, title TEXT NOT NULL, youtube_id TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'hymns', sort_order INTEGER NOT NULL DEFAULT 0, added_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')) )`);
            await env.DB.exec(`CREATE TABLE IF NOT EXISTS radio_state ( key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '' )`);
          } catch (e) { /* tables already exist */ }
        }

        if (request.method === 'GET') {
          let tracks: any[] = [];
          let live = { is_live: false, youtube_id: '', title: '' };
          if (env.DB) {
            try {
              const { results } = await env.DB.prepare(`SELECT id, title, youtube_id, category, sort_order, created_at FROM radio_tracks ORDER BY sort_order ASC, datetime(created_at) ASC`).all();
              tracks = results || [];
            } catch (e) { /* empty station */ }
            try {
              const { results } = await env.DB.prepare(`SELECT key, value FROM radio_state WHERE key IN ('is_live','live_youtube_id','live_title')`).all();
              const m: Record<string, string> = {};
              (results || []).forEach((r: any) => { m[r.key] = r.value; });
              live = { is_live: m['is_live'] === '1', youtube_id: m['live_youtube_id'] || '', title: m['live_title'] || '' };
            } catch (e) { /* no live state yet */ }
          }
          return jsonResponse({ success: true, tracks, live });
        }

        if (request.method === 'POST') {
          const auth = await getAuthIdentity(request, env);
          if (!auth.id) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          if (!auth.isAdmin) return jsonResponse({ success: false, error: 'Admin only.' }, 403);
          const body: any = await request.json().catch(() => ({}));
          const title = String(body.title || '').trim();
          const youtubeId = extractYouTubeId(body.youtube_url || body.youtube_id || '');
          const category = ['liturgy', 'hymns', 'songs'].includes(body.category) ? body.category : 'hymns';
          if (!title || !youtubeId) {
            const err = !title
              ? 'Please enter a title for the track.'
              : 'That doesn’t look like a YouTube video link. Open the video in the YouTube app, tap Share, copy the link, and paste it here.';
            return jsonResponse({ success: false, error: err }, 400);
          }
          const id = `radio-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
          let sortOrder = 0;
          if (env.DB) {
            try {
              const r = await env.DB.prepare(`SELECT COALESCE(MAX(sort_order), -1) AS m FROM radio_tracks`).first<any>();
              sortOrder = (r && typeof r.m === 'number' ? r.m : -1) + 1;
            } catch (e) { /* first track */ }
            await env.DB.prepare(`INSERT INTO radio_tracks (id, title, youtube_id, category, sort_order, added_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(id, title, youtubeId, category, sortOrder, auth.id, new Date().toISOString()).run();
          }
          return jsonResponse({ success: true, track: { id, title, youtube_id: youtubeId, category } }, 201);
        }
      }

      // 16a1. Radio track delete (/api/radio/tracks/:id) — admin only.
      if (url.pathname.match(/^\/api\/radio\/tracks\/[^/]+\/?$/) && env.DB) {
        if (request.method === 'DELETE') {
          const auth = await getAuthIdentity(request, env);
          if (!auth.id) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          if (!auth.isAdmin) return jsonResponse({ success: false, error: 'Admin only.' }, 403);
          try {
            await env.DB.exec(`CREATE TABLE IF NOT EXISTS radio_tracks ( id TEXT PRIMARY KEY, title TEXT NOT NULL, youtube_id TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'hymns', sort_order INTEGER NOT NULL DEFAULT 0, added_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')) )`);
          } catch (e) {}
          const trackId = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || '');
          await env.DB.prepare(`DELETE FROM radio_tracks WHERE id = ?`).bind(trackId).run();
          return jsonResponse({ success: true });
        }
      }

      // 16a2. Radio live mode (/api/radio/live) — admin only.
      // Body: { is_live: boolean, youtube_url?: string, title?: string }
      if ((url.pathname === '/api/radio/live' || url.pathname === '/api/radio/live/') && env.DB) {
        if (request.method === 'POST') {
          const auth = await getAuthIdentity(request, env);
          if (!auth.id) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          if (!auth.isAdmin) return jsonResponse({ success: false, error: 'Admin only.' }, 403);
          try {
            await env.DB.exec(`CREATE TABLE IF NOT EXISTS radio_state ( key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '' )`);
          } catch (e) {}
          const body: any = await request.json().catch(() => ({}));
          const isLive = body.is_live === true || body.is_live === '1' || body.is_live === 1;
          const youtubeId = extractYouTubeId(body.youtube_url || body.youtube_id || '') || '';
          const title = String(body.title || '').trim();
          await env.DB.prepare(`INSERT INTO radio_state (key, value) VALUES ('is_live', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(isLive ? '1' : '0').run();
          await env.DB.prepare(`INSERT INTO radio_state (key, value) VALUES ('live_youtube_id', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(youtubeId).run();
          await env.DB.prepare(`INSERT INTO radio_state (key, value) VALUES ('live_title', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(title).run();
          return jsonResponse({ success: true, live: { is_live: isLive, youtube_id: youtubeId, title } });
        }
      }

      // 15c. Coptic Cinema (/api/cinema) — film library for Coptic history & movies.
      if (url.pathname === '/api/cinema' || url.pathname === '/api/cinema/') {
        if (env.DB) {
          try { await env.DB.exec(`CREATE TABLE IF NOT EXISTS cinema_films ( id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', youtube_id TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'movie', sort_order INTEGER NOT NULL DEFAULT 0, added_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')) )`); } catch (e) { /* table exists */ }
        }
        if (request.method === 'GET') {
          let films: any[] = [];
          if (env.DB) {
            try {
              const { results } = await env.DB.prepare(`SELECT id, title, description, youtube_id, category, sort_order, created_at FROM cinema_films ORDER BY sort_order ASC, datetime(created_at) DESC`).all();
              films = results || [];
            } catch (e) { /* empty library */ }
          }
          return jsonResponse({ success: true, films });
        }
        if (request.method === 'POST') {
          const auth = await getAuthIdentity(request, env);
          if (!auth.id) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          if (!auth.isAdmin) return jsonResponse({ success: false, error: 'Admin only.' }, 403);
          const body: any = await request.json().catch(() => ({}));
          const title = String(body.title || '').trim();
          const description = String(body.description || '').trim();
          const rawUrl = String(body.youtube_url || body.youtube_id || '');
          let youtubeId = extractYouTubeId(rawUrl) || '';
          const lm = rawUrl.match(/[?&]list=([A-Za-z0-9_-]+)/);
          const category = body.category === 'history' ? 'history' : 'movie';
          if (!title || (!youtubeId && !lm)) return jsonResponse({ success: false, error: !title ? 'Please enter a title for the film.' : 'That YouTube link did not work. Open the video or playlist in the YouTube app, tap Share, copy the link, and paste it here.' }, 400);
          // Playlist: unpack every video into its own film.
          if (!youtubeId && lm) {
            const listId = lm[1];
            let vids: Array<{ id: string; title: string }> = [];
            try {
              const pr = await fetch(`https://www.youtube.com/playlist?list=${encodeURIComponent(listId)}`, { headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36', 'Accept-Language': 'en' } });
              let html = await pr.text();
              let prevHtml = '';
              while (prevHtml !== html) { prevHtml = html; html = html.replace(/\\\\x([0-9a-fA-F]{2})/g, (_s, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\x([0-9a-fA-F]{2})/g, (_s, h) => String.fromCharCode(parseInt(h, 16))); }
              const seen = new Set<string>();
              const re = /"videoId":"([A-Za-z0-9_-]{11})"/g;
              let m: RegExpExecArray | null;
              while ((m = re.exec(html)) && vids.length < 100) {
                if (seen.has(m[1])) continue;
                seen.add(m[1]);
                const seg = html.slice(m.index, m.index + 2500);
                let tm = seg.match(/"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*?)"/);
                if (!tm) tm = seg.match(/"title":\{"content":"((?:[^"\\]|\\.)*?)"/);
                let vt = tm ? tm[1].replace(/\\"/g, '"').replace(/\\n/g, ' ') : '';
                if (!vt) vt = `${title} (${vids.length + 1})`;
                vids.push({ id: m[1], title: vt });
              }
            } catch (e) { /* fall through to single playlist entry */ }
            if (vids.length > 0 && env.DB) {
              let sortOrder = 0;
              try { const r = await env.DB.prepare(`SELECT COALESCE(MAX(sort_order), -1) AS m FROM cinema_films`).first<any>(); sortOrder = (r && typeof r.m === 'number' ? r.m : -1) + 1; } catch (e) {}
              const now = new Date().toISOString();
              const films: any[] = [];
              for (let i = 0; i < vids.length; i++) {
                const id = `film-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
                const vt = vids[i].title;
                await env.DB.prepare(`INSERT INTO cinema_films (id, title, description, youtube_id, category, sort_order, added_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, vt, description, vids[i].id, category, sortOrder + i, auth.id, now).run();
                films.push({ id, title: vt, description, youtube_id: vids[i].id, category });
              }
              return jsonResponse({ success: true, films, count: films.length }, 201);
            }
            youtubeId = 'list:' + listId;
          }
          const id = `film-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
          let sortOrder = 0;
          if (env.DB) {
            try { const r = await env.DB.prepare(`SELECT COALESCE(MAX(sort_order), -1) AS m FROM cinema_films`).first<any>(); sortOrder = (r && typeof r.m === 'number' ? r.m : -1) + 1; } catch (e) {}
            await env.DB.prepare(`INSERT INTO cinema_films (id, title, description, youtube_id, category, sort_order, added_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, title, description, youtubeId, category, sortOrder, auth.id, new Date().toISOString()).run();
          }
          return jsonResponse({ success: true, film: { id, title, description, youtube_id: youtubeId, category } }, 201);
        }
      }

      // 15c-2. Cinema film delete (/api/cinema/:id) — admin only.
      if (url.pathname.match(/^\/api\/cinema\/[^/]+\/?$/) && env.DB) {
        if (request.method === 'DELETE') {
          const auth = await getAuthIdentity(request, env);
          if (!auth.id) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          if (!auth.isAdmin) return jsonResponse({ success: false, error: 'Admin only.' }, 403);
          try { await env.DB.exec(`CREATE TABLE IF NOT EXISTS cinema_films ( id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', youtube_id TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'movie', sort_order INTEGER NOT NULL DEFAULT 0, added_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')) )`); } catch (e) {}
          const filmId = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || '');
          await env.DB.prepare(`DELETE FROM cinema_films WHERE id = ?`).bind(filmId).run();
          return jsonResponse({ success: true });
        }
      }

      // 16a. Book like toggle (/api/books/:id/like)
      if (url.pathname.match(/^\/api\/books\/[^/]+\/like\/?$/) && env.DB) {
        const bookId = decodeURIComponent(url.pathname.replace('/api/books/', '').replace(/\/like\/?$/, ''));
        if (request.method === 'POST') {
          const auth = await getAuthIdentity(request, env);
          if (!auth.id) {
            return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          }
          const book = await env.DB.prepare('SELECT id FROM books WHERE id = ?').bind(bookId).first();
          if (!book) return jsonResponse({ success: false, error: 'Book not found' }, 404);
          const existing = await env.DB.prepare("SELECT emoji FROM reactions WHERE target_type = 'book' AND target_id = ? AND user_id = ?").bind(bookId, auth.id).first<any>();
          let liked: boolean;
          if (existing) {
            await env.DB.prepare("DELETE FROM reactions WHERE target_type = 'book' AND target_id = ? AND user_id = ?").bind(bookId, auth.id).run();
            liked = false;
          } else {
            await env.DB.prepare("INSERT OR REPLACE INTO reactions (target_type, target_id, user_id, emoji, created_at) VALUES ('book', ?, ?, ?, ?)").bind(bookId, auth.id, REACTION_HEART, new Date().toISOString()).run();
            liked = true;
          }
          const summary = await getReactionSummaries(env.DB, 'book', [bookId], auth.id);
          const s = summary.get(bookId) || { counts: {}, total: 0, myEmoji: null };
          return jsonResponse({ success: true, liked, likes_count: s.total, my_emoji: s.myEmoji, reaction_counts: s.counts });
        }
      }

      // 16b. Book comments list & create (/api/books/:id/comments)
      if (url.pathname.match(/^\/api\/books\/[^/]+\/comments\/?$/) && env.DB) {
        const bookId = decodeURIComponent(url.pathname.replace('/api/books/', '').replace(/\/comments\/?$/, ''));

        if (request.method === 'GET') {
          const { results } = await env.DB.prepare('SELECT * FROM book_comments WHERE book_id = ? ORDER BY created_at ASC').bind(bookId).all();
          const comments = results || [];
          return jsonResponse({ success: true, book_id: bookId, comments, count: comments.length });
        }

        if (request.method === 'POST') {
          const body: any = await request.json().catch(() => ({}));
          const auth = await getAuthIdentity(request, env);
          if (!auth.id) {
            return jsonResponse({ success: false, error: 'Authentication required to comment.' }, 401);
          }
          const content = (body.content || body.text || '').trim();
          if (!content) {
            return jsonResponse({ success: false, error: 'Comment content cannot be empty' }, 400);
          }
          const book = await env.DB.prepare('SELECT id FROM books WHERE id = ?').bind(bookId).first();
          if (!book) return jsonResponse({ success: false, error: 'Book not found' }, 404);
          const id = body.id || `bcomm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
          const authorName = body.author_name || auth.email || 'Orthodox Parishioner';
          const authorAvatar = body.author_avatar || 'https://orthodoxconnect.live/launchericon-512x512.png';
          const createdAt = new Date().toISOString();
          await env.DB.prepare(
            'INSERT INTO book_comments (id, book_id, user_id, author_name, author_avatar, content, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
          ).bind(id, bookId, auth.id, authorName, authorAvatar, content, createdAt).run();
          const cnt = await env.DB.prepare('SELECT COUNT(*) as c FROM book_comments WHERE book_id = ?').bind(bookId).first<{ c: number }>();
          return jsonResponse({
            success: true,
            comment: { id, book_id: bookId, user_id: auth.id, author_name: authorName, author_avatar: authorAvatar, content, created_at: createdAt },
            comments_count: cnt ? Number(cnt.c) : 1,
          }, 201);
        }
      }

      // 16c. Delete a book comment (/api/books/comments/:commentId) — author or admin.
      if (url.pathname.match(/^\/api\/books\/comments\/[^/]+\/?$/) && env.DB) {
        const commentId = decodeURIComponent(url.pathname.replace('/api/books/comments/', '').replace(/\/?$/, ''));
        if (request.method === 'DELETE') {
          const auth = await getAuthIdentity(request, env);
          if (!auth.id) {
            return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          }
          const comm = await env.DB.prepare('SELECT * FROM book_comments WHERE id = ?').bind(commentId).first<any>();
          if (!comm) return jsonResponse({ success: false, error: 'Comment not found' }, 404);
          if (comm.user_id !== auth.id && !auth.isAdmin) {
            return jsonResponse({ success: false, error: 'Forbidden.' }, 403);
          }
          await env.DB.prepare('DELETE FROM book_comments WHERE id = ?').bind(commentId).run();
          const cnt = await env.DB.prepare('SELECT COUNT(*) as c FROM book_comments WHERE book_id = ?').bind(comm.book_id).first<{ c: number }>();
          return jsonResponse({ success: true, comments_count: cnt ? Number(cnt.c) : 0 });
        }
      }

      // 16d. Book read/download counter (POST /api/books/:id/read) — public, no auth.
      if (url.pathname.match(/^\/api\/books\/[^/]+\/read\/?$/) && env.DB) {
        const bookId = decodeURIComponent(url.pathname.replace('/api/books/', '').replace(/\/read\/?$/, ''));
        if (request.method === 'POST') {
          const book = await env.DB.prepare('SELECT id FROM books WHERE id = ?').bind(bookId).first();
          if (!book) return jsonResponse({ success: false, error: 'Book not found' }, 404);
          try {
            await env.DB.prepare('UPDATE books SET reads_count = COALESCE(reads_count, 0) + 1 WHERE id = ?').bind(bookId).run();
          } catch (e) {
            // Self-healing: column missing if the startup migration has not run yet.
            try { await env.DB.exec(`ALTER TABLE books ADD COLUMN reads_count INTEGER NOT NULL DEFAULT 0`); } catch (e2) { /* duplicate column */ }
            await env.DB.prepare('UPDATE books SET reads_count = COALESCE(reads_count, 0) + 1 WHERE id = ?').bind(bookId).run();
          }
          const row = await env.DB.prepare('SELECT reads_count FROM books WHERE id = ?').bind(bookId).first<any>();
          return jsonResponse({ success: true, book_id: bookId, reads_count: row ? Number(row.reads_count) || 0 : 1 });
        }
      }

      if (url.pathname.startsWith('/api/books/')) {
        const bookId = decodeURIComponent(url.pathname.replace('/api/books/', '').trim());

        if (request.method === 'GET') {
          let book: D1BookRow | null = null;
          if (env.DB) {
            book = await env.DB.prepare('SELECT * FROM books WHERE id = ?').bind(bookId).first<D1BookRow>();
          }
          if (!book) return jsonResponse({ success: false, error: 'Book not found' }, 404);
          return jsonResponse({ success: true, book });
        }

        if (request.method === 'PUT' || request.method === 'PATCH') {
          const body: any = await request.json().catch(() => ({}));
          const titleAr = (body.title_ar || '').trim();
          const titleEn = (body.title_en || '').trim() || null;
          const authorAr = (body.author_ar || '').trim();
          const authorEn = (body.author_en || '').trim() || null;
          const category = body.category || 'patristics';
          const coverImageUrl = body.cover_image_url || null;
          const fileUrl = (body.file_url || '').trim();
          const description = (body.description || '').trim() || null;

          if (!titleAr || !authorAr || !fileUrl) {
            return jsonResponse({ success: false, error: 'Title, Author, and File/Link are required.' }, 400);
          }

          if (env.DB) {
            await env.DB.prepare(`
              UPDATE books SET
                title_ar = ?,
                title_en = ?,
                author_ar = ?,
                author_en = ?,
                category = ?,
                cover_image_url = ?,
                file_url = ?,
                description = ?
              WHERE id = ?
            `).bind(titleAr, titleEn, authorAr, authorEn, category, coverImageUrl, fileUrl, description, bookId).run();
          }

          return jsonResponse({ success: true, message: 'Book updated successfully.' });
        }

        if (request.method === 'DELETE') {
          const auth = await getAuthIdentity(request, env);
          if (!auth.isAdmin) {
            return jsonResponse({ success: false, error: 'Forbidden: Admin access required.' }, 403);
          }
          if (env.DB) {
            await env.DB.prepare('DELETE FROM books WHERE id = ?').bind(bookId).run();
            await env.DB.prepare('DELETE FROM book_likes WHERE book_id = ?').bind(bookId).run();
            await env.DB.prepare('DELETE FROM book_comments WHERE book_id = ?').bind(bookId).run();
          }
          return jsonResponse({ success: true, id: bookId, message: 'Book deleted successfully.' });
        }
      }

      // 16d. Synaxarium engagement — likes & comments per Coptic day.
      // Key format: "MM-DD" (zero-padded Coptic month/day), e.g. "01-04".
      // One key per day, shared across languages and years, so the whole
      // community likes and comments on the same day entry.
      if (url.pathname.startsWith('/api/synaxarium/') && env.DB) {
        // Self-healing: make sure the synaxarium engagement tables exist.
        try {
          await env.DB.exec(`CREATE TABLE IF NOT EXISTS synax_likes ( synax_key TEXT NOT NULL, user_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (synax_key, user_id) )`);
          await env.DB.exec(`CREATE TABLE IF NOT EXISTS synax_comments ( id TEXT PRIMARY KEY, synax_key TEXT NOT NULL, user_id TEXT NOT NULL, author_name TEXT, author_avatar TEXT, content TEXT NOT NULL, created_at TEXT NOT NULL )`);
        } catch (e) { /* tables already exist */ }

        const validSynaxKey = (k: string): boolean => {
          const m = /^(\d{2})-(\d{2})$/.exec(k || '');
          if (!m) return false;
          const mo = Number(m[1]), da = Number(m[2]);
          if (mo < 1 || mo > 13) return false;
          if (mo === 13) return da >= 1 && da <= 6;
          return da >= 1 && da <= 30;
        };

        // GET /api/synaxarium/engagement?key=MM-DD — counts + my like (public).
        if (url.pathname === '/api/synaxarium/engagement' || url.pathname === '/api/synaxarium/engagement/') {
          const key = (url.searchParams.get('key') || '').trim();
          if (!validSynaxKey(key)) return jsonResponse({ success: false, error: 'Invalid synaxarium key.' }, 400);
          let likesCount = 0, commentsCount = 0, likedByMe = false;
          try {
            const l = await env.DB.prepare('SELECT COUNT(*) as c FROM synax_likes WHERE synax_key = ?').bind(key).first<{ c: number }>();
            const c = await env.DB.prepare('SELECT COUNT(*) as c FROM synax_comments WHERE synax_key = ?').bind(key).first<{ c: number }>();
            likesCount = l ? Number(l.c) : 0;
            commentsCount = c ? Number(c.c) : 0;
          } catch (e) { /* tables missing — report zeros */ }
          try {
            const authEng = await getAuthIdentity(request, env);
            if (authEng.id) {
              const row = await env.DB.prepare('SELECT 1 FROM synax_likes WHERE synax_key = ? AND user_id = ?').bind(key, authEng.id).first();
              likedByMe = Boolean(row);
            }
          } catch (e) { /* public read still works */ }
          return jsonResponse({ success: true, synax_key: key, likes_count: likesCount, comments_count: commentsCount, liked_by_me: likedByMe });
        }

        // POST /api/synaxarium/like — toggle my like (auth required).
        if ((url.pathname === '/api/synaxarium/like' || url.pathname === '/api/synaxarium/like/') && request.method === 'POST') {
          const body: any = await request.json().catch(() => ({}));
          const key = String(body.key || '').trim();
          if (!validSynaxKey(key)) return jsonResponse({ success: false, error: 'Invalid synaxarium key.' }, 400);
          const authLike = await getAuthIdentity(request, env);
          if (!authLike.id) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          const existing = await env.DB.prepare('SELECT 1 FROM synax_likes WHERE synax_key = ? AND user_id = ?').bind(key, authLike.id).first();
          let liked: boolean;
          if (existing) {
            await env.DB.prepare('DELETE FROM synax_likes WHERE synax_key = ? AND user_id = ?').bind(key, authLike.id).run();
            liked = false;
          } else {
            await env.DB.prepare('INSERT INTO synax_likes (synax_key, user_id, created_at) VALUES (?, ?, ?)').bind(key, authLike.id, new Date().toISOString()).run();
            liked = true;
          }
          const cnt = await env.DB.prepare('SELECT COUNT(*) as c FROM synax_likes WHERE synax_key = ?').bind(key).first<{ c: number }>();
          return jsonResponse({ success: true, liked, likes_count: cnt ? Number(cnt.c) : 0 });
        }

        // GET/POST /api/synaxarium/comments — list & create (create needs auth).
        if (url.pathname === '/api/synaxarium/comments' || url.pathname === '/api/synaxarium/comments/') {
          if (request.method === 'GET') {
            const key = (url.searchParams.get('key') || '').trim();
            if (!validSynaxKey(key)) return jsonResponse({ success: false, error: 'Invalid synaxarium key.' }, 400);
            const { results } = await env.DB.prepare('SELECT * FROM synax_comments WHERE synax_key = ? ORDER BY created_at ASC').bind(key).all();
            const comments = results || [];
            return jsonResponse({ success: true, synax_key: key, comments, count: comments.length });
          }
          if (request.method === 'POST') {
            const body: any = await request.json().catch(() => ({}));
            const key = String(body.key || '').trim();
            if (!validSynaxKey(key)) return jsonResponse({ success: false, error: 'Invalid synaxarium key.' }, 400);
            const authComm = await getAuthIdentity(request, env);
            if (!authComm.id) return jsonResponse({ success: false, error: 'Authentication required to comment.' }, 401);
            const content = (body.content || body.text || '').trim();
            if (!content) return jsonResponse({ success: false, error: 'Comment content cannot be empty' }, 400);
            const id = body.id || `scomm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
            const authorName = body.author_name || (authComm as any).email || 'Orthodox Parishioner';
            const authorAvatar = body.author_avatar || 'https://orthodoxconnect.live/launchericon-512x512.png';
            const createdAt = new Date().toISOString();
            await env.DB.prepare('INSERT INTO synax_comments (id, synax_key, user_id, author_name, author_avatar, content, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(id, key, authComm.id, authorName, authorAvatar, content, createdAt).run();
            const cnt = await env.DB.prepare('SELECT COUNT(*) as c FROM synax_comments WHERE synax_key = ?').bind(key).first<{ c: number }>();
            return jsonResponse({ success: true, comment: { id, synax_key: key, user_id: authComm.id, author_name: authorName, author_avatar: authorAvatar, content, created_at: createdAt }, comments_count: cnt ? Number(cnt.c) : 1 }, 201);
          }
        }

        // DELETE /api/synaxarium/comments/:commentId — author or admin.
        if (url.pathname.match(/^\/api\/synaxarium\/comments\/[^/]+\/?$/) && request.method === 'DELETE') {
          const commentId = decodeURIComponent(url.pathname.replace('/api/synaxarium/comments/', '').replace(/\/?$/, ''));
          const authDel = await getAuthIdentity(request, env);
          if (!authDel.id) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          const comm = await env.DB.prepare('SELECT * FROM synax_comments WHERE id = ?').bind(commentId).first<any>();
          if (!comm) return jsonResponse({ success: false, error: 'Comment not found' }, 404);
          if (comm.user_id !== authDel.id && !authDel.isAdmin) return jsonResponse({ success: false, error: 'Forbidden.' }, 403);
          await env.DB.prepare('DELETE FROM synax_comments WHERE id = ?').bind(commentId).run();
          const cnt = await env.DB.prepare('SELECT COUNT(*) as c FROM synax_comments WHERE synax_key = ?').bind(comm.synax_key).first<{ c: number }>();
          return jsonResponse({ success: true, comments_count: cnt ? Number(cnt.c) : 0 });
        }
      }

      // 16d. Follows (/api/follows) — server-backed follow persistence.
      // GET returns my follow list. POST replaces my whole follow list
      // (full-list sync from the client; last writer wins).
      if ((url.pathname === '/api/follows' || url.pathname === '/api/follows/') && env.DB) {
        const authF = await getAuthIdentity(request, env);
        if (!authF.id) {
          return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
        }
        if (request.method === 'GET') {
          const { results } = await env.DB.prepare(
            'SELECT following_id, following_name, created_at FROM follows WHERE follower_id = ? ORDER BY created_at DESC'
          ).bind(authF.id).all<{ following_id: string; following_name: string; created_at: string }>();
          return jsonResponse({ success: true, follows: results || [] });
        }
        if (request.method === 'POST') {
          const body: any = await request.json().catch(() => ({}));
          const list = Array.isArray(body.follows) ? body.follows : [];
          await env.DB.prepare('DELETE FROM follows WHERE follower_id = ?').bind(authF.id).run();
          const now = new Date().toISOString();
          let count = 0;
          for (const f of list.slice(0, 5000)) {
            const fid = String(f.following_id || f.id || '').trim().slice(0, 160);
            if (!fid || fid === authF.id) continue;
            const fname = String(f.following_name || f.name || '').slice(0, 120);
            try {
              await env.DB.prepare(
                'INSERT OR REPLACE INTO follows (follower_id, following_id, following_name, created_at) VALUES (?, ?, ?, ?)'
              ).bind(authF.id, fid, fname, now).run();
              count++;
            } catch (e) { /* skip bad rows */ }
          }
          return jsonResponse({ success: true, count });
        }
        return jsonResponse({ success: false, error: 'Method not allowed' }, 405);
      }
      // Public follower / following counts for a profile.
      if (url.pathname === '/api/follows/counts' && env.DB) {
        const targetId = (url.searchParams.get('user_id') || '').trim().slice(0, 160);
        if (!targetId) return jsonResponse({ success: false, error: 'user_id required' }, 400);
        const fr = await env.DB.prepare('SELECT COUNT(*) as c FROM follows WHERE following_id = ?').bind(targetId).first<{ c: number }>();
        const fg = await env.DB.prepare('SELECT COUNT(*) as c FROM follows WHERE follower_id = ?').bind(targetId).first<{ c: number }>();
        return jsonResponse({ success: true, followers: fr ? Number(fr.c) : 0, following: fg ? Number(fg.c) : 0 });
      }

      // 17. Notifications (/api/notifications)
      if (url.pathname === '/api/notifications/mark-read' || url.pathname === '/api/notifications/mark-read/') {
        if (request.method !== 'POST') return jsonResponse({ success: false, error: 'Method not allowed' }, 405);
        const body: any = await request.json().catch(() => ({}));
        const authMr = await getAuthIdentity(request, env);
        if (!authMr.id) {
          return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
        }
        const id = body.id;
        const recipientId = authMr.id;
        const markAll = Boolean(body.all);
        const typeFilter = body.type || null;

        if (env.DB) {
          if (id) {
            await env.DB.prepare('UPDATE notifications SET is_read = 1 WHERE id = ?').bind(id).run();
          } else if (markAll || recipientId) {
            if (recipientId) {
              if (typeFilter) {
                await env.DB.prepare("UPDATE notifications SET is_read = 1 WHERE (recipient_id = ? OR recipient_id = 'all' OR recipient_id IS NULL) AND type = ?").bind(recipientId, typeFilter).run();
              } else {
                await env.DB.prepare("UPDATE notifications SET is_read = 1 WHERE recipient_id = ? OR recipient_id = 'all' OR recipient_id IS NULL").bind(recipientId).run();
              }
            } else {
              if (typeFilter) {
                await env.DB.prepare('UPDATE notifications SET is_read = 1 WHERE type = ?').bind(typeFilter).run();
              } else {
                await env.DB.prepare('UPDATE notifications SET is_read = 1').run();
              }
            }
          }
        }
        return jsonResponse({ success: true, message: 'Notifications marked as read' });
      }

      if (url.pathname === '/api/notifications' || url.pathname === '/api/notifications/') {
        if (request.method === 'GET') {
          const auth = await getAuthIdentity(request, env);
          if (!auth.id) {
            return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          }
          const requested = url.searchParams.get('recipient_id') || url.searchParams.get('user_id');
          if (requested && requested !== auth.id && !auth.isAdmin) {
            return jsonResponse({ success: false, error: 'Forbidden.' }, 403);
          }
          const recipientId = requested || auth.id;
          const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '50', 10), 1), 100);

          let notifications: D1NotificationRow[] = [];
          if (env.DB) {
            if (recipientId) {
              const stmt = env.DB.prepare("SELECT * FROM notifications WHERE recipient_id = ? OR recipient_id = 'all' OR recipient_id IS NULL ORDER BY created_at DESC LIMIT ?").bind(recipientId, limit);
              const { results } = await stmt.all<D1NotificationRow>();
              notifications = results || [];
            } else {
              const stmt = env.DB.prepare('SELECT * FROM notifications ORDER BY created_at DESC LIMIT ?').bind(limit);
              const { results } = await stmt.all<D1NotificationRow>();
              notifications = results || [];
            }
          }
          return jsonResponse({ success: true, notifications, count: notifications.length });
        }

        if (request.method === 'POST') {
          const body: any = await request.json().catch(() => ({}));
          const authNt = await getAuthIdentity(request, env);
          if (!authNt.id) {
            return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          }
          const id = body.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `notif-${Date.now()}`);
          const recipientId = body.recipient_id ?? body.userId ?? body.user_id ?? null;
          const actorId = authNt.id;
          const actorName = body.actor_name ?? body.actorName ?? body.senderName ?? 'Orthodox Parishioner';
          const actorAvatar = body.actor_avatar ?? body.actorAvatar ?? body.senderAvatar ?? null;
          const type = body.type || 'system';
          const title = body.title || 'Parish Notification';
          const notifBody = body.body || body.message || '';
          const postId = body.post_id || body.postId || null;
          const link = body.link || (postId ? 'feed' : null);
          const isRead = body.is_read || body.read ? 1 : 0;
          const createdAt = body.created_at || new Date().toISOString();

          if (env.DB) {
            await env.DB.prepare(
              'INSERT INTO notifications (id, recipient_id, actor_id, actor_name, actor_avatar, type, title, body, post_id, link, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            ).bind(id, recipientId, actorId, actorName, actorAvatar, type, title, notifBody, postId, link, isRead, createdAt).run();
          }

          // Phone-top Web Push to the recipient's devices (like Instagram/Facebook).
          // Fires for every notification type: messages, blessings, comments, etc.
          const pushInfo: any = { attempted: false, subscriptions: 0, sent: 0 };
          if (recipientId && recipientId !== 'all' && env.DB) {
            pushInfo.attempted = true;
            try {
              const { results } = await env.DB.prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?').bind(recipientId).all();
              const subs = results || [];
              pushInfo.subscriptions = subs.length;
              if (subs.length > 0) {
                const pushPayload = {
                  type,
                  title,
                  body: notifBody || title,
                  icon: actorAvatar || 'https://orthodoxconnect.live/launchericon-512x512.png',
                  data: { url: '/', notifType: type, link: link || undefined, notifId: id },
                };
                for (const s of subs as any[]) {
                  if (s && s.endpoint && s.p256dh && s.auth) {
                    await sendWebPush(env, { endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth }, pushPayload);
                    pushInfo.sent++;
                  }
                }
              }
            } catch (e) { pushInfo.error = (e as any)?.message || String(e); }
          }

          return jsonResponse({ success: true, notification: { id, recipient_id: recipientId, actor_name: actorName, title, body: notifBody, created_at: createdAt }, _push: pushInfo }, 201);
        }
      }

      if (url.pathname.startsWith('/api/notifications/')) {
        const notifId = decodeURIComponent(url.pathname.replace('/api/notifications/', '').trim());
        if (request.method === 'DELETE' && env.DB) {
          const authNd = await getAuthIdentity(request, env);
          if (!authNd.id) {
            return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          }
          const row: any = await env.DB.prepare('SELECT recipient_id FROM notifications WHERE id = ?').bind(notifId).first();
          if (!row) {
            return jsonResponse({ success: false, error: 'Not found.' }, 404);
          }
          const rec = row.recipient_id;
          if (rec !== authNd.id && rec !== 'all' && rec !== null && !authNd.isAdmin) {
            return jsonResponse({ success: false, error: 'Forbidden.' }, 403);
          }
          await env.DB.prepare('DELETE FROM notifications WHERE id = ?').bind(notifId).run();
          return jsonResponse({ success: true, id: notifId, message: 'Notification deleted' });
        }
      }

      // 17b. Call signaling relay + Web Push (cross-device calls, works even when app is closed)
      if (url.pathname === '/api/call-signals' || url.pathname === '/api/call-signals/') {
        // Standalone self-heal: tiny ALTERs that must not live inside the giant ensureD1Tables exec
        if (env.DB) {
          try { await env.DB.prepare('ALTER TABLE call_signals ADD COLUMN sdp TEXT').run(); } catch (e) {}
          try { await env.DB.prepare('ALTER TABLE call_signals ADD COLUMN candidate TEXT').run(); } catch (e) {}
          try { await env.DB.prepare('ALTER TABLE call_signals ADD COLUMN meta TEXT').run(); } catch (e) {}
          try { await env.DB.prepare('CREATE TABLE IF NOT EXISTS push_debug_log (id TEXT PRIMARY KEY, created_at TEXT, info TEXT)').run(); } catch (e) {}
          try { await env.DB.prepare('CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)').run(); } catch (e) {}
        }
        if (request.method === 'POST' && env.DB) {
          const sig: any = await request.json().catch(() => ({}));
          const id = (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `sig-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
          const nowMs = Date.now();
          const sigType = String(sig.type || sig.sig_type || 'OFFER_CALL');
          const callId = String(sig.callId || sig.call_id || '');
          const callerId = String(sig.callerId || sig.caller_id || '');
          const callerName = String(sig.callerName || sig.caller_name || 'Orthodox Parishioner');
          const callerAvatar = sig.callerAvatar || sig.caller_avatar || null;
          const targetUserId = String(sig.targetUserId || sig.target_user_id || '');
          const callType = String(sig.callType || sig.call_type || 'audio');
          const sdp = typeof sig.sdp === 'string' ? sig.sdp : null;
          const candidate = typeof sig.candidate === 'string' ? sig.candidate : null;
          const meta = typeof sig.meta === 'string' ? sig.meta : (sig.meta ? JSON.stringify(sig.meta) : null);
          try { await env.DB.prepare('DELETE FROM call_signals WHERE created_at < ?').bind(nowMs - 120000).run(); } catch (e) {}
          await env.DB.prepare(
            'INSERT INTO call_signals (id, call_id, sig_type, caller_id, caller_name, caller_avatar, target_user_id, call_type, sdp, candidate, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
          ).bind(id, callId, sigType, callerId, callerName, callerAvatar, targetUserId, callType, sdp, candidate, meta, nowMs).run();

          let pushDiag: any = null;
          if (sigType === 'OFFER_CALL' && targetUserId) {
            try {
              const notifId = (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `notif-${Date.now()}`);
              await env.DB.prepare(
                'INSERT INTO notifications (id, recipient_id, actor_id, actor_name, actor_avatar, type, title, body, post_id, link, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
              ).bind(notifId, targetUserId, callerId, callerName, callerAvatar, 'call',
                `Incoming ${callType === 'video' ? 'Video' : 'Voice'} Call`,
                `${callerName} is calling you.`, null, 'messages', 0, new Date().toISOString()).run();
            } catch (e) { console.warn('[call-signals] bell insert failed:', (e as any)?.message || e); }
            try {
              // Match subscriptions on both raw and auth--stripped user ID formats
              const strippedTarget = targetUserId.replace(/^auth-/, '');
              const { results } = await env.DB.prepare('SELECT endpoint, p256dh, auth, user_id FROM push_subscriptions WHERE user_id = ? OR user_id = ?').bind(targetUserId, strippedTarget).all();
              const subs = results || [];
              // Keep the encrypted payload far under FCM's 4096-byte limit: a
              // data-URL avatar as `icon` once made EVERY call push answer 400
              // ("binary data ... must be less than 4096 bytes"), so no call
              // ever rang on a closed app.
              const avatarStr = String(callerAvatar || '');
              const safeIcon = (avatarStr && !avatarStr.startsWith('data:') && avatarStr.length < 500)
                ? avatarStr
                : 'https://orthodoxconnect.live/launchericon-512x512.png';
              // pushId lets the service worker ping back receipt — "FCM accepted"
              // is not the same as "the phone showed it".
              const callPushId = 'cp-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
              try { await env.DB.prepare('INSERT INTO push_receipts (push_id, user_id) VALUES (?, ?)').bind(callPushId, targetUserId).run(); } catch (e) {}
              const pushPayload = {
                type: 'call',
                title: `📞 Incoming ${callType === 'video' ? 'Video' : 'Voice'} Call`.slice(0, 120),
                body: `${callerName} is calling you on OrthodoxConnect.`.slice(0, 160),
                icon: safeIcon,
                data: { url: '/?call=' + callId, callId, callerName: String(callerName).slice(0, 80), callType, pushId: callPushId, callerId, targetUserId },
              };
              let sent = 0;
              const seen = new Set<string>();
              const sendResults: any[] = [];
              for (const s of subs as any[]) {
                if (s && s.endpoint && s.p256dh && s.auth && !seen.has(s.endpoint)) {
                  seen.add(s.endpoint);
                  try {
                    (globalThis as any).__lastPushStatus = null;
                    const ok = await sendWebPush(env, { endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth }, pushPayload, { urgency: 'high' });
                    if (ok) sent++;
                    sendResults.push({ ok, status: (globalThis as any).__lastPushStatus, body: String((globalThis as any).__lastPushBody || '').slice(0, 200), endpointHost: String(s.endpoint).split('/')[2] || '' });
                  } catch (pe) { console.warn('[call-signals] push send failed:', (pe as any)?.message || pe); }
                }
              }
              pushDiag = { attempted: true, subscriptions: subs.length, sent, targetUserId, strippedTarget, sendResults };
              try {
                const logId = (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `log-${Date.now()}`);
                await env.DB.prepare('INSERT INTO push_debug_log (id, created_at, info) VALUES (?, ?, ?)').bind(
                  logId, new Date().toISOString(),
                  JSON.stringify({ ...pushDiag, subUserIds: (subs as any[]).map((x: any) => x.user_id), callId })
                ).run();
                // Keep only the last 20 entries
                try { await env.DB.prepare('DELETE FROM push_debug_log WHERE id NOT IN (SELECT id FROM push_debug_log ORDER BY created_at DESC LIMIT 20)').run(); } catch (e) {}
              } catch (e) {}
            } catch (e) { console.warn('[call-signals] push failed:', (e as any)?.message || e); }
          }
          return jsonResponse({ success: true, id, _push: pushDiag }, 201);
        }
        if (request.method === 'GET' && env.DB) {
          const userId = url.searchParams.get('user_id') || '';
          const since = parseInt(url.searchParams.get('since') || '0', 10) || 0;
          let signals: any[] = [];
          if (userId) {
            const { results } = await env.DB.prepare(
              'SELECT id, call_id, sig_type, caller_id, caller_name, caller_avatar, target_user_id, call_type, sdp, candidate, meta, created_at FROM call_signals WHERE target_user_id = ? AND created_at > ? ORDER BY created_at ASC LIMIT 50'
            ).bind(userId, since).all();
            signals = results || [];
          }
          return jsonResponse({ success: true, signals });
        }
      }

      if (url.pathname.startsWith('/api/call-signals/')) {
        const sigId = decodeURIComponent(url.pathname.replace('/api/call-signals/', '').trim());
        if (request.method === 'DELETE' && env.DB && sigId) {
          await env.DB.prepare('DELETE FROM call_signals WHERE id = ?').bind(sigId).run();
          return jsonResponse({ success: true, id: sigId });
        }
      }

      // 17b. Group calls — announce / discover / end live group video calls
      if (url.pathname === '/api/group-calls' && env.DB) {
        if (request.method === 'POST') {
          const body: any = await request.json().catch(() => ({}));
          const roomId = String(body.room_id || body.roomId || '');
          if (!roomId) return jsonResponse({ success: false, error: 'room_id required' }, 400);
          const id = (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `gc-${Date.now()}`);
          const now = new Date().toISOString();
          await env.DB.prepare(
            'INSERT INTO group_calls (id, room_id, room_name, host_id, host_name, started_at) VALUES (?, ?, ?, ?, ?, ?)'
          ).bind(
            id,
            roomId,
            String(body.room_name || body.roomName || 'Group Call'),
            String(body.host_id || body.hostId || ''),
            String(body.host_name || body.hostName || 'Host'),
            now,
          ).run();
          return jsonResponse({ success: true, id, room_id: roomId, started_at: now });
        }
        if (request.method === 'GET') {
          const roomId = String(url.searchParams.get('room_id') || url.searchParams.get('roomId') || '');
          // Active = heartbeat within the last 2 minutes (stale ones are pruned on read)
          const cutoff = new Date(Date.now() - 2 * 60 * 1000).toISOString();
          try { await env.DB.prepare('DELETE FROM group_calls WHERE started_at < ?').bind(cutoff).run(); } catch (e) {}
          let rows: any[] = [];
          if (roomId) {
            const { results } = await env.DB.prepare(
              'SELECT id, room_id, room_name, host_id, host_name, started_at FROM group_calls WHERE room_id = ? ORDER BY started_at DESC LIMIT 5'
            ).bind(roomId).all();
            rows = results || [];
          }
          return jsonResponse({ success: true, calls: rows });
        }
      }
      if (url.pathname.startsWith('/api/group-calls/') && env.DB) {
        const rest = decodeURIComponent(url.pathname.replace('/api/group-calls/', '').trim());
        if (request.method === 'DELETE' && rest && !rest.includes('/')) {
          await env.DB.prepare('DELETE FROM group_calls WHERE id = ?').bind(rest).run();
          return jsonResponse({ success: true, id: rest });
        }
        if (request.method === 'POST' && rest.endsWith('/heartbeat')) {
          const callId = rest.replace('/heartbeat', '');
          await env.DB.prepare('UPDATE group_calls SET started_at = ? WHERE id = ?').bind(new Date().toISOString(), callId).run();
          return jsonResponse({ success: true, id: callId });
        }
      }

      // 17b1. Store VAPID keys in D1 (admin; survives redeploys)
      if (url.pathname === '/api/admin/vapid-keys' && request.method === 'POST' && env.DB) {
        try { await env.DB.prepare('CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)').run(); } catch (e) {}
        const body: any = await request.json().catch(() => ({}));
        const pub = String(body.public_key || '');
        const priv = String(body.private_key || '');
        if (!pub || !priv) return jsonResponse({ success: false, error: 'public_key and private_key required' }, 400);
        const now = new Date().toISOString();
        await env.DB.prepare('INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)').bind('vapid_public', pub, now).run();
        await env.DB.prepare('INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)').bind('vapid_private', priv, now).run();
        return jsonResponse({ success: true });
      }

      // 17b1. Admin: read group messages (moderation oversight) — ADMIN ONLY.
      // The receiver must be a real custom_groups id, so 1:1 private chats
      // can never be pulled through this endpoint.
      if (url.pathname === '/api/admin/group-messages' && request.method === 'GET' && env.DB) {
        const gmAuth = await getAuthIdentity(request, env);
        if (!gmAuth.isAdmin && !gmAuth.isSuperAdmin) {
          return jsonResponse({ success: false, error: 'Forbidden. Admin only.' }, 403);
        }
        const groupId = String(url.searchParams.get('group_id') || '').trim();
        const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '50', 10) || 50, 1), 100);
        const before = String(url.searchParams.get('before') || '').trim();
        const grp: any = groupId
          ? await env.DB.prepare('SELECT id, name FROM custom_groups WHERE id = ?').bind(groupId).first()
          : null;
        if (!grp) {
          return jsonResponse({ success: false, error: 'Group not found.' }, 404);
        }
        let gmQ = 'SELECT id, sender_id, sender_name, content, image_url, video_url, audio_url, created_at FROM messages WHERE receiver_id = ?';
        const gmVals: any[] = [groupId];
        if (before) { gmQ += ' AND created_at < ?'; gmVals.push(before); }
        gmQ += ' ORDER BY created_at DESC LIMIT ?';
        gmVals.push(limit);
        const gmRes: any = await env.DB.prepare(gmQ).bind(...gmVals).all();
        const gmMsgs = ((gmRes && gmRes.results) || []).reverse();
        return jsonResponse({ success: true, group: { id: grp.id, name: grp.name }, messages: gmMsgs });
      }

      // 17b2. Admin broadcast message — SUPER ADMIN ONLY (orthodoxconnect.live@gmail.com exact match)
      if (url.pathname === '/api/admin/broadcast' && request.method === 'POST' && env.DB) {
        const bAuth = await getAuthIdentity(request, env);
        if (bAuth.email !== 'orthodoxconnect.live@gmail.com') {
          return jsonResponse({ success: false, error: 'Forbidden. Super admin only.' }, 403);
        }
        const bBody: any = await request.json().catch(() => ({}));
        const bMsg = String(bBody.body || '').trim();
        if (!bMsg) {
          return jsonResponse({ success: false, error: 'Message body is required.' }, 400);
        }
        const bTitle = String(bBody.title || '').trim() || bMsg.slice(0, 50) || 'Announcement';
        const bMediaUrl = String(bBody.media_url || bBody.mediaUrl || '').trim();
        const bMediaTypeRaw = String(bBody.media_type || bBody.mediaType || '').trim().toLowerCase();
        const bMediaType = bMediaUrl ? (bMediaTypeRaw === 'video' ? 'video' : 'photo') : '';
        // Bulletproof: ensure media columns exist even if the startup migration hasn't run yet.
        try { await env.DB.exec('ALTER TABLE notifications ADD COLUMN media_url TEXT'); } catch (e) {}
        try { await env.DB.exec('ALTER TABLE notifications ADD COLUMN media_type TEXT'); } catch (e) {}
        const usersRes: any = await env.DB.prepare('SELECT id FROM profiles').all();
        const userIds: string[] = (((usersRes && usersRes.results) || []) as any[]).map((u: any) => u.id).filter(Boolean);
        const nowIso = new Date().toISOString();
        const broadcastId = `broadcast_${Date.now()}`;
        let sent = 0;
        for (let i = 0; i < userIds.length; i += 50) {
          const batch = userIds.slice(i, i + 50);
          const stmts = batch.map((uid: string) =>
            env.DB.prepare('INSERT INTO notifications (id, recipient_id, actor_id, actor_name, actor_avatar, type, title, body, post_id, link, is_read, created_at, media_url, media_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(`${broadcastId}_${uid}`, uid, bAuth.id, 'OrthodoxConnect', '', 'broadcast', bTitle, bMsg, null, 'feed', 0, nowIso, bMediaUrl || null, bMediaType || null)
          );
          try {
            await env.DB.batch(stmts);
            sent += batch.length;
          } catch (e) {
            console.warn('[broadcast] batch failed:', (e as any)?.message || e);
          }
        }
        return jsonResponse({ success: true, sent });
      }

      // 17b1b. Admin broadcast history — SUPER ADMIN ONLY (same rule as broadcast).
      // Derived from the per-recipient notification rows (type='broadcast'),
      // so past broadcasts appear too — no separate log table needed.
      if (url.pathname === '/api/admin/broadcast-log' && request.method === 'GET' && env.DB) {
        const blAuth = await getAuthIdentity(request, env);
        if (blAuth.email !== 'orthodoxconnect.live@gmail.com') {
          return jsonResponse({ success: false, error: 'Forbidden. Super admin only.' }, 403);
        }
        let entries: any[] = [];
        try {
          const blRes: any = await env.DB.prepare(
            "SELECT title, body, MIN(created_at) AS sent_at, COUNT(*) AS recipients FROM notifications WHERE type = 'broadcast' GROUP BY title, body, created_at ORDER BY sent_at DESC LIMIT 20"
          ).all();
          entries = blRes?.results || [];
        } catch (e) {
          entries = [];
        }
        return jsonResponse({ success: true, broadcasts: entries });
      }

      // 17b2. Push debug log (temporary diagnostic)
      if (url.pathname === '/api/debug/push-log' && env.DB) {
        try {
          const { results } = await env.DB.prepare('SELECT created_at, info FROM push_debug_log ORDER BY created_at DESC LIMIT 10').all();
          return jsonResponse({ success: true, entries: results || [] });
        } catch (e) {
          return jsonResponse({ success: true, entries: [] });
        }
      }

      // 17c. Push subscriptions (Web Push for calls when app is closed)
      // Test push endpoint: send a test notification to all of a user's devices
      if (url.pathname === '/api/push-subscriptions/test' && request.method === 'POST' && env.DB) {
        const body: any = await request.json().catch(() => ({}));
        const authPs = await getAuthIdentity(request, env);
        if (!authPs.id) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
        const userId = String(body.user_id || body.userId || authPs.id);
        if (userId !== authPs.id && !authPs.isAdmin) return jsonResponse({ success: false, error: 'Forbidden.' }, 403);
        const { results } = await env.DB.prepare(
          'SELECT endpoint, p256dh, auth, created_at FROM push_subscriptions WHERE user_id = ?'
        ).bind(userId).all();
        let sent = 0;
        const details: Array<{ endpoint_tail: string; endpoint_host: string; created_at: string; accepted: boolean }> = [];
        for (const s of (results || []) as any[]) {
          (globalThis as any).__lastPushStatus = null;
          (globalThis as any).__lastPushBody = '';
          // Unique id per send so the device can ping back receipt ("it arrived").
          const pushId = 'tp-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
          try { await env.DB.prepare('INSERT INTO push_receipts (push_id, user_id) VALUES (?, ?)').bind(pushId, userId).run(); } catch (e) {}
          const ok = await sendWebPush(env, { endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth }, {
            title: 'OrthodoxConnect ✓',
            body: 'Push notifications are working on this device!',
            icon: 'https://orthodoxconnect.live/launchericon-512x512.png',
            badge: 'https://orthodoxconnect.live/launchericon-512x512.png',
            data: { url: '/', pushId },
          });
          if (ok) sent++;
          details.push({ endpoint_tail: String(s.endpoint || '').slice(-16), endpoint_host: String(s.endpoint || '').split('/')[2] || '', created_at: String(s.created_at || ''), accepted: ok, fcm_status: (globalThis as any).__lastPushStatus ?? null, fcm_body: (globalThis as any).__lastPushBody || '' });
        }
        const lastPushId = details.length ? (await env.DB.prepare('SELECT push_id FROM push_receipts WHERE user_id = ? ORDER BY sent_at DESC LIMIT 1').bind(userId).first() as any)?.push_id || null : null;
        return jsonResponse({ success: true, subscriptions: (results || []).length, sent, details, push_id: lastPushId });
      }
      // Device pingback: the service worker calls this when a push actually arrives
      // on the phone. No auth — the push_id is unguessable and write-only receipt.
      if (url.pathname === '/api/push-received' && env.DB) {
        if (request.method === 'POST') {
          const b: any = await request.json().catch(() => ({}));
          const pid = String(b.push_id || b.pushId || '');
          if (pid) {
            try { await env.DB.prepare("UPDATE push_receipts SET received_at = datetime('now') WHERE push_id = ?").bind(pid).run(); } catch (e) {}
          }
          return jsonResponse({ success: true });
        }
        if (request.method === 'GET') {
          const pid = String(url.searchParams.get('push_id') || '');
          const row: any = pid ? await env.DB.prepare('SELECT push_id, sent_at, received_at FROM push_receipts WHERE push_id = ?').bind(pid).first().catch(() => null) : null;
          return jsonResponse({ success: true, receipt: row || null });
        }
      }
      if (url.pathname === '/api/push-subscriptions' || url.pathname === '/api/push-subscriptions/') {
        if (request.method === 'POST' && env.DB) {
          const body: any = await request.json().catch(() => ({}));
          const authPu = await getAuthIdentity(request, env);
          if (!authPu.id) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          const userId = String(body.user_id || body.userId || authPu.id);
          if (userId !== authPu.id && !authPu.isAdmin) return jsonResponse({ success: false, error: 'Forbidden.' }, 403);
          const sub = body.subscription || {};
          const endpoint = String(sub.endpoint || '');
          const p256dh = String((sub.keys && sub.keys.p256dh) || '');
          const auth = String((sub.keys && sub.keys.auth) || '');
          if (!userId || !endpoint || !p256dh || !auth) {
            return jsonResponse({ success: false, error: 'user_id, endpoint, p256dh and auth are required' }, 400);
          }
          await env.DB.prepare(
            'INSERT OR REPLACE INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)'
          ).bind(userId, endpoint, p256dh, auth, new Date().toISOString()).run();
          return jsonResponse({ success: true }, 201);
        }
        if (request.method === 'DELETE' && env.DB) {
          const body: any = await request.json().catch(() => ({}));
          const authPd = await getAuthIdentity(request, env);
          if (!authPd.id) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
          const userId = String(body.user_id || body.userId || authPd.id);
          if (userId !== authPd.id && !authPd.isAdmin) return jsonResponse({ success: false, error: 'Forbidden.' }, 403);
          const endpoint = String(body.endpoint || '');
          const clearAll = body.clear_all === true;
          if (clearAll && userId) {
            await env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').bind(userId).run();
          } else if (userId && endpoint) {
            await env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').bind(userId, endpoint).run();
          } else if (endpoint) {
            await env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(endpoint).run();
          }
          return jsonResponse({ success: true });
        }
      }

      // 18. User Administration Delete endpoint (/api/users/:id)
      if (url.pathname.startsWith('/api/users/')) {
        const targetUserId = decodeURIComponent(url.pathname.replace('/api/users/', '').trim());
        if (request.method === 'DELETE') {
          const auth = await getAuthIdentity(request, env);
          if (!auth.isAdmin) {
            return jsonResponse({ success: false, error: 'Forbidden: Admin access required to delete users.' }, 403);
          }

          let targetProfile: any = null;
          if (env.DB) {
            targetProfile = await env.DB.prepare('SELECT * FROM profiles WHERE id = ?').bind(targetUserId).first();
          }

          const targetEmail = (targetProfile?.email || '').toLowerCase();
          const targetRole = (targetProfile?.role || 'user').toLowerCase();

          if (targetEmail === SUPER_ADMIN_EMAIL || targetRole === 'super_admin') {
            return jsonResponse({ success: false, error: 'Forbidden: The Super Admin account cannot be deleted.' }, 403);
          }

          const isTargetAdmin = targetRole === 'admin' || targetRole === 'owner';
          if (isTargetAdmin && auth.email !== SUPER_ADMIN_EMAIL) {
            return jsonResponse({ success: false, error: 'Forbidden: Only the Super Admin (orthodoxconnect.live@gmail.com) can delete Admin accounts.' }, 403);
          }

          if (env.DB) {
            await env.DB.prepare('DELETE FROM profiles WHERE id = ?').bind(targetUserId).run();
            await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetUserId).run();
            await env.DB.prepare('DELETE FROM posts WHERE author_id = ?').bind(targetUserId).run();
          }

          return jsonResponse({ success: true, id: targetUserId, message: 'User deleted successfully.' });
        }
      }

      // Public post image: /post-image/:id — decodes the inline base64 data-URI
      // photos stored on posts so link-preview scrapers (Facebook/WhatsApp)
      // can fetch a real og:image. No login required.
      if ((request.method === 'GET' || request.method === 'HEAD') && env.DB &&
          url.pathname.startsWith('/post-image/')) {
        const imgParts = url.pathname.replace('/post-image/', '').split('/');
        const imgId = decodeURIComponent((imgParts[0] || '').trim());
        const imgIdx = imgParts.length > 1 ? parseInt(imgParts[1], 10) : -1;
        if (imgId) {
          try {
            let row: any = null;
            try { row = await env.DB.prepare('SELECT image_url, images FROM posts WHERE id = ?').bind(imgId).first<any>(); }
            catch (e) { row = await env.DB.prepare('SELECT image_url FROM posts WHERE id = ?').bind(imgId).first<any>(); }
            let imgSrc = String(row?.image_url || '');
            if (imgIdx >= 0 && row?.images) {
              try {
                const arr = JSON.parse(String(row.images));
                if (Array.isArray(arr) && arr[imgIdx]) imgSrc = String(arr[imgIdx]);
              } catch (e) {}
            }
            const m = /^data:(image\/[a-zA-Z0-9+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(imgSrc);
            if (m) {
              const bin = atob(m[2].replace(/\s+/g, ''));
              const bytes = new Uint8Array(bin.length);
              for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
              const imgHeaders: Record<string, string> = {
                'Content-Type': m[1],
                'Cache-Control': 'public, max-age=31536000, immutable',
                'Content-Length': String(bytes.length),
              };
              return new Response(request.method === 'HEAD' ? null : bytes, { status: 200, headers: imgHeaders });
            }
          } catch (e) {}
        }
        return new Response('Not found', { status: 404 });
      }

      // Public marketplace listing image: /marketplace-image/:id — decodes the
      // inline base64 data-URI cover photo stored on the listing so link-preview
      // scrapers (Facebook/WhatsApp) can fetch a real og:image. No login required.
      if ((request.method === 'GET' || request.method === 'HEAD') && env.DB &&
          url.pathname.startsWith('/marketplace-image/')) {
        const imgId = decodeURIComponent(url.pathname.replace('/marketplace-image/', '').split('/')[0].trim());
        if (imgId) {
          try {
            const row = await env.DB.prepare('SELECT images FROM marketplace_listings WHERE id = ?').bind(imgId).first<any>();
            let first = '';
            try {
              const imgs = JSON.parse(String(row?.images || '[]'));
              if (Array.isArray(imgs) && imgs.length) first = String(imgs[0] || '');
            } catch (e) {}
            const m = /^data:(image\/[a-zA-Z0-9+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(first);
            if (m) {
              const bin = atob(m[2].replace(/\s+/g, ''));
              const bytes = new Uint8Array(bin.length);
              for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
              const imgHeaders: Record<string, string> = {
                'Content-Type': m[1],
                'Cache-Control': 'public, max-age=31536000, immutable',
                'Content-Length': String(bytes.length),
              };
              return new Response(request.method === 'HEAD' ? null : bytes, { status: 200, headers: imgHeaders });
            }
          } catch (e) {}
        }
        return new Response('Not found', { status: 404 });
      }

      // Public post avatar: /post-avatar/:id — decodes the inline base64 data-URI
      // avatars stored on posts so list responses can stay tiny. No login required.
      if ((request.method === 'GET' || request.method === 'HEAD') && env.DB &&
          url.pathname.startsWith('/post-avatar/')) {
        const avId = decodeURIComponent(url.pathname.replace('/post-avatar/', '').split('/')[0].trim());
        if (avId) {
          try {
            const row = await env.DB.prepare('SELECT author_avatar FROM posts WHERE id = ?').bind(avId).first<any>();
            const m = /^data:(image\/[a-zA-Z0-9+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(row?.author_avatar || ''));
            if (m) {
              const bin = atob(m[2].replace(/\s+/g, ''));
              const bytes = new Uint8Array(bin.length);
              for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
              const avHeaders: Record<string, string> = {
                'Content-Type': m[1],
                'Cache-Control': 'public, max-age=31536000, immutable',
                'Content-Length': String(bytes.length),
              };
              return new Response(request.method === 'HEAD' ? null : bytes, { status: 200, headers: avHeaders });
            }
          } catch (e) {}
        }
        return new Response('Not found', { status: 404 });
      }

      // Public profile avatar: /profile-avatar/:id — decodes the inline base64
      // data-URI avatars stored on profiles so list responses stay tiny while the
      // real photo still shows everywhere (contacts, chat, likers). No login required.
      if ((request.method === 'GET' || request.method === 'HEAD') && env.DB &&
          url.pathname.startsWith('/profile-avatar/')) {
        const avId = decodeURIComponent(url.pathname.replace('/profile-avatar/', '').split('/')[0].trim());
        if (avId) {
          try {
            const row = await env.DB.prepare('SELECT avatar_url FROM profiles WHERE id = ?').bind(avId).first<any>();
            const m = /^data:(image\/[a-zA-Z0-9+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(row?.avatar_url || ''));
            if (m) {
              const bin = atob(m[2].replace(/\s+/g, ''));
              const bytes = new Uint8Array(bin.length);
              for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
              const avHeaders: Record<string, string> = {
                'Content-Type': m[1],
                'Cache-Control': 'public, max-age=86400',
                'Content-Length': String(bytes.length),
              };
              return new Response(request.method === 'HEAD' ? null : bytes, { status: 200, headers: avHeaders });
            }
          } catch (e) {}
        }
        return new Response('Not found', { status: 404 });
      }

      // Public story image: /story-image/:id — decodes the inline base64 data-URI
      // media stored on stories so the stories list response stays tiny.
      // No login required.
      if ((request.method === 'GET' || request.method === 'HEAD') && env.DB &&
          url.pathname.startsWith('/story-image/')) {
        const imgId = decodeURIComponent(url.pathname.replace('/story-image/', '').split('/')[0].trim());
        if (imgId) {
          try {
            const row = await env.DB.prepare('SELECT image_url, media_url FROM stories WHERE id = ?').bind(imgId).first<any>();
            const m = /^data:(image\/[a-zA-Z0-9+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(row?.image_url || row?.media_url || ''));
            if (m) {
              const bin = atob(m[2].replace(/\s+/g, ''));
              const bytes = new Uint8Array(bin.length);
              for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
              const imgHeaders: Record<string, string> = {
                'Content-Type': m[1],
                'Cache-Control': 'public, max-age=31536000, immutable',
                'Content-Length': String(bytes.length),
              };
              return new Response(request.method === 'HEAD' ? null : bytes, { status: 200, headers: imgHeaders });
            }
          } catch (e) {}
        }
        return new Response('Not found', { status: 404 });
      }

      // Public story avatar: /story-avatar/:id — decodes the inline base64 data-URI
      // avatars stored on stories so the stories list response stays tiny.
      // No login required.
      if ((request.method === 'GET' || request.method === 'HEAD') && env.DB &&
          url.pathname.startsWith('/story-avatar/')) {
        const avId = decodeURIComponent(url.pathname.replace('/story-avatar/', '').split('/')[0].trim());
        if (avId) {
          try {
            const row = await env.DB.prepare('SELECT author_avatar FROM stories WHERE id = ?').bind(avId).first<any>();
            const m = /^data:(image\/[a-zA-Z0-9+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(row?.author_avatar || ''));
            if (m) {
              const bin = atob(m[2].replace(/\s+/g, ''));
              const bytes = new Uint8Array(bin.length);
              for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
              const avHeaders: Record<string, string> = {
                'Content-Type': m[1],
                'Cache-Control': 'public, max-age=31536000, immutable',
                'Content-Length': String(bytes.length),
              };
              return new Response(request.method === 'HEAD' ? null : bytes, { status: 200, headers: avHeaders });
            }
          } catch (e) {}
        }
        return new Response('Not found', { status: 404 });
      }

      // Short invite links: /join/ABC123 -> 302 to /invite?ref=<userId>.
      // (Old /invite?ref=<uuid> links keep working via App.tsx.)
      if (request.method === 'GET' && url.pathname.startsWith('/join/') && env.DB) {
        const code = decodeURIComponent(url.pathname.replace('/join/', '').split('/')[0] || '').toUpperCase().trim();
        if (code) {
          const row = await env.DB.prepare('SELECT user_id FROM referral_codes WHERE code = ?').bind(code).first<{ user_id: string }>();
          if (row && row.user_id) {
            return Response.redirect(`${url.origin}/invite?ref=${encodeURIComponent(row.user_id)}`, 302);
          }
        }
        return Response.redirect(`${url.origin}/invite`, 302);
      }

      // Public share pages: /post/:id, /live/:id, /book/:id, /synax/:MM-DD,
      // /radio/live, /radio/track/:id, /event/:id, /marketplace/:id
      // (OG tags + preview + app CTA).
      // HEAD is served too: several link-preview scrapers probe headers first.
      // NOTE: /synax/ is matched only for MM-DD keys so it can never swallow
      // the static /synaxarium/*.json data files.
      if ((request.method === 'GET' || request.method === 'HEAD') && env.DB &&
          (url.pathname.startsWith('/post/') || url.pathname.startsWith('/live/') || url.pathname.startsWith('/book/') ||
           url.pathname.startsWith('/radio/') || url.pathname.startsWith('/event/') || url.pathname.startsWith('/marketplace/') ||
           /^\/synax\/\d{1,2}-\d{1,2}\/?$/.test(url.pathname))) {
        let kind: string;
        let prefix: string;
        if (url.pathname.startsWith('/live/')) { kind = 'live'; prefix = '/live/'; }
        else if (url.pathname.startsWith('/book/')) { kind = 'book'; prefix = '/book/'; }
        else if (url.pathname.startsWith('/radio/')) { kind = 'radio'; prefix = '/radio/'; }
        else if (url.pathname.startsWith('/event/')) { kind = 'event'; prefix = '/event/'; }
        else if (url.pathname.startsWith('/marketplace/')) { kind = 'marketplace'; prefix = '/marketplace/'; }
        else if (url.pathname.startsWith('/synax/')) { kind = 'synax'; prefix = '/synax/'; }
        else { kind = 'post'; prefix = '/post/'; }
        const shareId = decodeURIComponent(url.pathname.replace(prefix, '').split('/')[0].trim());
        if (shareId) {
          return await renderSharePage(env.DB, kind, shareId);
        }
      }

      return jsonResponse({ success: false, error: 'Endpoint Not Found' }, 404);
    } catch (err: any) {
      console.error('[Cloudflare Worker Error]:', err);
      return jsonResponse({ success: false, error: err?.message || 'Internal Server Error' }, 500);
    }
  },

  // Daily community bots: verse, saint, and calendar posts.
  async scheduled(event: ScheduledEvent, env: Env): Promise<void> {
    activeCtx = null;
    try {
      if (!env.DB) return;
      await ensureD1TablesOnce(env.DB);
      if (event.cron === '*/3 * * * *') {
        // Frequent check: flip YouTube live streams to "ended" once YouTube says the broadcast is over.
        await checkYouTubeLiveStatus(env.DB);
        // Expire old live-stream feed cards (2h after broadcast end).
        await cleanOldLiveFeedPosts(env.DB);
      } else {
        await runCommunityBots(env.DB, new Date(event.scheduledTime || Date.now()));
      }
    } catch (err) {
      console.error('[scheduled] run failed:', err);
    }
  },
};

