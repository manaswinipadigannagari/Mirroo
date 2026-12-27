const mentionPattern = /@\[[^\]\r\n]{1,80}\]\(([a-fA-F0-9]{24})\)/g;

export function extractMentionIds(text: string): string[] {
  const ids = new Set<string>();
  for (const match of text.matchAll(mentionPattern)) {
    if (match[1]) ids.add(match[1].toLowerCase());
  }
  return Array.from(ids);
}

export function makeNotificationPreview(text: string): string {
  return text
    .replace(/@\[([^\]\r\n]{1,80})\]\([a-fA-F0-9]{24}\)/g, "@$1")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}
