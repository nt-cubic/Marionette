import type { zh } from "./fe-sessionnav.zh";

/** English mirror of the fe-sessionnav fragment. */
export const en = {
  // Session row ⋯ menu
  "shelf.mute": "Mute",
  "shelf.unmute": "Unmute",
  "shelf.muteHint": "No chime or taskbar flash when it finishes; the unread dot still shows",
  "shelf.muteFailed": "Mute could not be saved",
  "shelf.markUnread": "Mark unread",
  "shelf.markRead": "Mark read",
  "shelf.openInBackground": "Open in background",
  "shelf.openInBackgroundHint": "Adds a tab without switching to it",
  "shelf.alreadyOpen": "This conversation is already in the tab strip",
  "shelf.copyId": "Copy session ID",
  "shelf.copyIdDone": "Session ID copied",
  "shelf.copyIdFailed": "Copy failed",

  // Tab strip
  "tabs.newConversation": "New conversation",
  "tabs.newConversationHint": "Click for a new conversation; right-click for closed tabs",
  "tabs.closedTabs": "Closed tabs",
  "tabs.closedTabsEmpty": "No closed tabs",
  "tabs.closedTabsFilter": "Filter closed tabs",
  "tabs.chatProject": "Chat",

  // Conversation navigation and message jumps
  "nav.nextNeedsYou": "Next conversation that needs you",
  "nav.prevNeedsYou": "Previous conversation that needs you",
  "nav.noNeedsYou": "Nothing needs you",
  "nav.nextPrompt": "Next prompt",
  "nav.prevPrompt": "Previous prompt",
  "nav.jumpToMessage": "Go to a message",
  "nav.jumpTitle": "Go to message",
  "nav.jumpPlaceholder": "Filter by text or time",
  "nav.jumpEmptyList": "This conversation has no prompts yet",
  "nav.jumpEmpty": "No matching message",
  "nav.jumpAria": "Messages",
  "nav.jumpHint": "↑ ↓ choose · Enter jump · Esc close",
  "prefs.keysNavigate": "Conversation navigation",
} satisfies Record<keyof typeof zh, string>;
