import React from 'react';

// Render chat message text with URLs as tappable links.
// Only http://, https:// and bare www. domains become links; everything else
// stays plain text (rendered as React text nodes — never innerHTML).
// Matches the link pattern already used in PostCard / MarketplaceView:
// <a target="_blank" rel="noopener noreferrer"> with underline + accent color,
// which opens the link in the system browser without navigating the app away.
const URL_SPLIT = /((?:https?:\/\/|www\.)[^\s]+)/g;
const URL_TEST = /^(?:https?:\/\/|www\.)/;
const DEFAULT_LINK_CLASS = 'text-amber-700 dark:text-amber-300 underline break-all';

// Sentence punctuation stuck to the end of a pasted URL ("watch this https://x.")
// is not part of the link — hand it back to the plain-text run.
function splitTrailing(part: string): [string, string] {
  let url = part;
  let trailing = '';
  const punct = url.match(/[.,!?;:'"]+$/);
  if (punct) {
    trailing = punct[0] + trailing;
    url = url.slice(0, -punct[0].length);
  }
  while (url.endsWith(')') && !url.includes('(')) {
    trailing = ')' + trailing;
    url = url.slice(0, -1);
  }
  return [url, trailing];
}

export function renderLinkedMessageText(text: string, linkClassName?: string): React.ReactNode {
  if (!text) return text;
  const parts = text.split(URL_SPLIT);
  if (parts.length === 1) return text;
  return parts.map((part, i) => {
    if (!URL_TEST.test(part)) return <span key={i}>{part}</span>;
    const [url, trailing] = splitTrailing(part);
    if (!URL_TEST.test(url) || url.replace(/^https?:\/\//, '').replace(/^www\./, '').length === 0) {
      return <span key={i}>{part}</span>;
    }
    const href = url.startsWith('www.') ? `https://${url}` : url;
    return (
      <span key={i}>
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          data-linkify="orthodox-chat-link"
          className={linkClassName || DEFAULT_LINK_CLASS}
        >
          {url}
        </a>
        {trailing}
      </span>
    );
  });
}
