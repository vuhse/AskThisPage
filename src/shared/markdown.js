/**
 * Small, dependency-free Markdown renderer for assistant answers.
 *
 * Security model: every piece of model output is HTML-escaped before any
 * formatting is applied. Raw HTML is never passed through, and links are
 * restricted to http(s) and mailto URLs.
 */

const HTML_ESCAPES = Object.freeze({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
});

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);
}

/** Only absolute http(s) and mailto links are allowed in rendered answers. */
export function isSafeLinkUrl(url) {
  const value = String(url ?? '').trim();
  if (!value) return false;
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  return /^(https?:\/\/|mailto:)/i.test(value);
}

function formatText(raw) {
  const tokens = [];
  const stash = (html) => {
    const index = tokens.push(html) - 1;
    return `\u0000T${index}\u0000`;
  };

  let text = escapeHtml(raw);

  // Markdown links: [label](https://example.com)
  text = text.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (match, label, escapedUrl) => {
    const decodedUrl = escapedUrl.replace(/&amp;/g, '&');
    if (!isSafeLinkUrl(decodedUrl)) return label;
    const href = escapeHtml(decodedUrl);
    return stash(`<a href="${href}" target="_blank" rel="noopener noreferrer nofollow">${label}</a>`);
  });

  // Bold and strikethrough.
  text = text.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/__([^_\n]+?)__/g, '<strong>$1</strong>');
  text = text.replace(/~~([^~\n]+?)~~/g, '<del>$1</del>');

  // Italic: single asterisks, and underscores only on word boundaries so
  // identifiers like snake_case_name remain untouched.
  text = text.replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');
  text = text.replace(/(^|[\s(])_([^_\n]+?)_(?=$|[\s).,!?;:])/g, '$1<em>$2</em>');

  // Restore stashed links. Token placeholders contain no Markdown characters.
  for (let pass = 0; pass < 2; pass += 1) {
    text = text.replace(/\u0000T(\d+)\u0000/g, (match, index) => tokens[Number(index)] ?? '');
  }
  return text;
}

function renderInline(raw) {
  const codeSpans = [];
  const parts = [];
  let lastIndex = 0;
  const codeRe = /`([^`\n]+)`/g;
  let match;
  while ((match = codeRe.exec(raw)) !== null) {
    if (match.index > lastIndex) parts.push(formatText(raw.slice(lastIndex, match.index)));
    const index = codeSpans.push(`<code>${escapeHtml(match[1])}</code>`) - 1;
    parts.push(`\u0000C${index}\u0000`);
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < raw.length) parts.push(formatText(raw.slice(lastIndex)));
  let html = parts.join('');
  html = html.replace(/\u0000C(\d+)\u0000/g, (token, index) => codeSpans[Number(index)] ?? '');
  return html;
}

const PLACEHOLDER_LINE_RE = /^\u0000ATPCODE(\d+)\u0000$/;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const HR_RE = /^\s*(?:-\s*){3,}$|^\s*(?:\*\s*){3,}$|^\s*(?:_\s*){3,}$/;
const UL_RE = /^\s*[-*+]\s+(.+)$/;
const OL_RE = /^\s*\d+[.)]\s+(.+)$/;
const QUOTE_RE = /^\s*>\s?(.*)$/;

function isBlockStart(line) {
  return (
    PLACEHOLDER_LINE_RE.test(line) ||
    HEADING_RE.test(line) ||
    HR_RE.test(line) ||
    UL_RE.test(line) ||
    OL_RE.test(line) ||
    QUOTE_RE.test(line)
  );
}

function renderList(lines, start, ordered) {
  const pattern = ordered ? OL_RE : UL_RE;
  const tag = ordered ? 'ol' : 'ul';
  const items = [];
  let index = start;
  while (index < lines.length) {
    const match = lines[index].match(pattern);
    if (!match) break;
    items.push(`<li>${renderInline(match[1].trim())}</li>`);
    index += 1;
  }
  return { html: `<${tag}>${items.join('')}</${tag}>`, next: index };
}

function extractCodeBlocks(markdown) {
  const blocks = [];
  const text = markdown.replace(/^```([^\n`]*)\n([\s\S]*?)^```[ \t]*$/gm, (match, info, code) => {
    const language = String(info).trim().split(/\s+/)[0].replace(/[^\w+#.-]/g, '');
    const className = language ? ` class="language-${language}"` : '';
    const index = blocks.push(`<pre class="md-code"><code${className}>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`) - 1;
    return `\n\n\u0000ATPCODE${index}\u0000\n\n`;
  });
  return { text, blocks };
}

/**
 * Render Markdown to safe HTML.
 * Supports headings, paragraphs, line breaks, lists, blockquotes, fenced and
 * inline code, bold, italic, strikethrough, horizontal rules and safe links.
 */
export function renderMarkdown(markdown) {
  const source = String(markdown ?? '').replace(/\r\n?/g, '\n');
  if (!source.trim()) return '';

  const { text, blocks } = extractCodeBlocks(source);
  const lines = text.split('\n');
  const out = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];

    if (!line.trim()) {
      index += 1;
      continue;
    }

    const placeholder = line.trim().match(PLACEHOLDER_LINE_RE);
    if (placeholder) {
      out.push(blocks[Number(placeholder[1])] ?? '');
      index += 1;
      continue;
    }

    const heading = line.match(HEADING_RE);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
      index += 1;
      continue;
    }

    if (HR_RE.test(line)) {
      out.push('<hr>');
      index += 1;
      continue;
    }

    if (QUOTE_RE.test(line)) {
      const quoteLines = [];
      while (index < lines.length && QUOTE_RE.test(lines[index])) {
        quoteLines.push(lines[index].match(QUOTE_RE)[1]);
        index += 1;
      }
      out.push(`<blockquote><p>${quoteLines.map(renderInline).join('<br>')}</p></blockquote>`);
      continue;
    }

    if (UL_RE.test(line) || OL_RE.test(line)) {
      const ordered = OL_RE.test(line) && !UL_RE.test(line);
      const list = renderList(lines, index, ordered);
      out.push(list.html);
      index = list.next;
      continue;
    }

    // Paragraph: consume lines until a blank line or another block starts.
    const paragraph = [];
    while (index < lines.length && lines[index].trim() && !isBlockStart(lines[index])) {
      paragraph.push(lines[index].trim());
      index += 1;
    }
    if (paragraph.length) {
      out.push(`<p>${paragraph.map(renderInline).join('<br>')}</p>`);
    } else {
      // Safety valve for unexpected input: never loop forever on a line.
      out.push(`<p>${renderInline(line.trim())}</p>`);
      index += 1;
    }
  }

  return out.join('\n');
}
