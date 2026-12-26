import type { SqlDb } from "./engine";

/**
 * Notifications inbox (local-first): the device inbox is the source of
 * truth the user sees — unread count, dedupe, preferences. Push is a
 * delivery channel on top (server send + device registration), WhatsApp
 * reminders are ready-to-tap links; both are gated by these preferences.
 *
 * Dedupe: UNIQUE(owner_id, dedupe_key) — re-running overdue checks or
 * replaying a sync result can never duplicate an entry.
 * Preferences: per category x channel, default enabled; a disabled inbox
 * preference means the entry is not stored at all (declared behavior).
 */

export type NotificationCategory =
  | "invoice"
  | "payment"
  | "reminder"
  | "sync"
  | "system";
export type NotificationChannel = "inbox" | "push" | "whatsapp";

export const NOTIFICATION_CATEGORIES: readonly NotificationCategory[] = [
  "invoice",
  "payment",
  "reminder",
  "sync",
  "system",
];
export const NOTIFICATION_CHANNELS: readonly NotificationChannel[] = [
  "inbox",
  "push",
  "whatsapp",
];

export interface LocalNotification {
  id: string;
  category: NotificationCategory;
  title: string;
  body: string;
  readAt: number | null;
  createdAt: number;
}

export interface NotificationPref {
  category: NotificationCategory;
  channel: NotificationChannel;
  enabled: boolean;
}

interface NotificationRow {
  id: string;
  category: NotificationCategory;
  title: string;
  body: string;
  read_at: number | null;
  created_at: number;
}

export function createInboxLocal(db: SqlDb, owner: () => string) {
  function prefEnabled(
    category: NotificationCategory,
    channel: NotificationChannel,
  ): boolean {
    const row = db.get<{ enabled: number }>(
      "SELECT enabled FROM notification_prefs WHERE owner_id = ? AND category = ? AND channel = ?",
      [owner(), category, channel],
    );
    return row ? row.enabled === 1 : true; // default: enabled
  }

  return {
    isNotificationEnabled: prefEnabled,

    /**
     * Store one inbox entry unless the same dedupeKey already landed or
     * the user disabled this category in the inbox. Returns true when a
     * new entry was stored. Safe inside a caller's transaction.
     */
    notify(input: {
      id: string;
      dedupeKey: string;
      category: NotificationCategory;
      title: string;
      body: string;
      now: number;
    }): boolean {
      if (!prefEnabled(input.category, "inbox")) return false;
      const res = db.run(
        `INSERT INTO notifications
           (id, owner_id, dedupe_key, category, title, body, read_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?)
         ON CONFLICT(owner_id, dedupe_key) DO NOTHING`,
        [
          input.id,
          owner(),
          input.dedupeKey,
          input.category,
          input.title,
          input.body,
          input.now,
        ],
      );
      return res.changes === 1;
    },

    listNotifications(limit = 100): LocalNotification[] {
      return db
        .all<NotificationRow>(
          `SELECT id, category, title, body, read_at, created_at
           FROM notifications WHERE owner_id = ?
           ORDER BY created_at DESC LIMIT ?`,
          [owner(), limit],
        )
        .map((r) => ({
          id: r.id,
          category: r.category,
          title: r.title,
          body: r.body,
          readAt: r.read_at,
          createdAt: r.created_at,
        }));
    },

    unreadNotificationCount(): number {
      const row = db.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM notifications WHERE owner_id = ? AND read_at IS NULL",
        [owner()],
      );
      return row?.n ?? 0;
    },

    /** Conditional: only the first mark-read flips the row. */
    markNotificationRead(id: string, now: number): boolean {
      const res = db.run(
        `UPDATE notifications SET read_at = ?
         WHERE id = ? AND owner_id = ? AND read_at IS NULL`,
        [now, id, owner()],
      );
      return res.changes === 1;
    },

    markAllNotificationsRead(now: number): number {
      const res = db.run(
        "UPDATE notifications SET read_at = ? WHERE owner_id = ? AND read_at IS NULL",
        [now, owner()],
      );
      return res.changes;
    },

    listNotificationPrefs(): NotificationPref[] {
      const rows = db.all<{
        category: NotificationCategory;
        channel: NotificationChannel;
        enabled: number;
      }>(
        "SELECT category, channel, enabled FROM notification_prefs WHERE owner_id = ?",
        [owner()],
      );
      const stored = new Map(
        rows.map((r) => [`${r.category}:${r.channel}`, r.enabled === 1]),
      );
      const prefs: NotificationPref[] = [];
      for (const category of NOTIFICATION_CATEGORIES) {
        for (const channel of NOTIFICATION_CHANNELS) {
          prefs.push({
            category,
            channel,
            enabled: stored.get(`${category}:${channel}`) ?? true,
          });
        }
      }
      return prefs;
    },

    setNotificationPref(
      category: NotificationCategory,
      channel: NotificationChannel,
      enabled: boolean,
    ): void {
      db.run(
        `INSERT INTO notification_prefs (owner_id, category, channel, enabled)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(owner_id, category, channel)
         DO UPDATE SET enabled = excluded.enabled`,
        [owner(), category, channel, enabled ? 1 : 0],
      );
    },
  };
}

export type InboxLocal = ReturnType<typeof createInboxLocal>;
