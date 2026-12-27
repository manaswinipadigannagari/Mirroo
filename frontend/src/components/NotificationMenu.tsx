import { useState } from "react";
import { useComments } from "../context/CommentsContext";

function timeAgo(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Just now";
  const minutes = Math.max(0, Math.floor((Date.now() - date.getTime()) / 60000));
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function NotificationMenu() {
  const [open, setOpen] = useState(false);
  const {
    notifications,
    unreadCount,
    markNotificationRead,
    markAllNotificationsRead,
    openComments,
    error,
  } = useComments();

  return (
    <div className="notification-menu">
      <button
        aria-expanded={open}
        aria-label={unreadCount ? `Notifications, ${unreadCount} unread` : "Notifications"}
        className="notification-trigger"
        onClick={() => setOpen((value) => !value)}
        type="button"
      >
        <svg aria-hidden="true" height="16" viewBox="0 0 20 20" width="16">
          <path
            d="M15.5 7.5a5.5 5.5 0 0 0-11 0c0 6-2 6-2 7.5h15c0-1.5-2-1.5-2-7.5ZM8 17h4"
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="1.6"
          />
        </svg>
        <span className="notification-trigger-label">Notifications</span>
        {unreadCount > 0 && <span className="notification-count">{unreadCount > 99 ? "99+" : unreadCount}</span>}
      </button>
      {open && (
        <section aria-label="Notifications" className="notification-popover">
          <header className="notification-header">
            <div>
              <strong>Notifications</strong>
              <small>{unreadCount ? `${unreadCount} unread` : "You're all caught up"}</small>
            </div>
            {unreadCount > 0 && (
              <button onClick={() => void markAllNotificationsRead()} type="button">Mark all read</button>
            )}
          </header>
          {error && <p className="notification-error" role="alert">{error}</p>}
          {notifications.length === 0 ? (
            <p className="notification-empty">Mentions and replies will appear here.</p>
          ) : (
            <div className="notification-list">
              {notifications.map((notification) => (
                <button
                  className={`notification-item${notification.readAt ? "" : " unread"}`}
                  key={notification.id}
                  onClick={() => {
                    if (!notification.readAt) void markNotificationRead(notification.id);
                    openComments(null, notification.commentId);
                    setOpen(false);
                  }}
                  type="button"
                >
                  <span className="notification-icon" aria-hidden="true">
                    {notification.type === "mention" ? "@" : "↩"}
                  </span>
                  <span className="notification-content">
                    <strong>
                      {notification.actorName} {notification.type === "mention" ? "mentioned you" : "replied"}
                    </strong>
                    <span>{notification.preview}</span>
                    <small>{timeAgo(notification.createdAt)}</small>
                  </span>
                  {!notification.readAt && <span className="notification-unread-dot" />}
                </button>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
